'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const dns = require('node:dns').promises;
const https = require('node:https');
const http = require('node:http');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');

const previousDataDir = process.env.AICODE_DATA_DIR;
const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'videohub-recovery-'));
process.env.AICODE_DATA_DIR = dataRoot;
const api = require('../src/main.js');
const settingsPath = path.join(dataRoot, 'videohub', 'settings.json');
const tasksPath = path.join(dataRoot, 'videohub', 'tasks.json');
const vaultKey = 'videohub.credentials.v1';

function refuseNetwork() {
  throw new Error('Recovery tests must not access the network');
}

test.beforeEach(t => {
  api.resetCredentialCache();
  fs.mkdirSync(path.dirname(settingsPath), {recursive:true});
  fs.writeFileSync(settingsPath, JSON.stringify({serverNode:'cn',viduRegion:'cn'}));
  fs.writeFileSync(tasksPath, '{}');
  t.mock.method(globalThis, 'fetch', refuseNetwork);
  t.mock.method(dns, 'lookup', refuseNetwork);
  for (const transport of [http, https]) {
    t.mock.method(transport, 'request', refuseNetwork);
    t.mock.method(transport, 'get', refuseNetwork);
  }
});

test.after(() => {
  api.resetCredentialCache();
  if (previousDataDir === undefined) delete process.env.AICODE_DATA_DIR;
  else process.env.AICODE_DATA_DIR = previousDataDir;
  fs.rmSync(dataRoot, {recursive:true,force:true});
});

async function loadVault(vault) {
  const stored = JSON.stringify(vault);
  return await api.ensureCredentialVault(async (method, args) => {
    assert.equal(method, 'host.secrets.get');
    assert.equal(args.key, vaultKey);
    return {value:stored};
  });
}

const invalidVaults = [
  ['null', null],
  ['array', []],
  ['string', 'offline-invalid-vault'],
  ['number', 42],
  ['boolean', false],
  ['keys array', {keys:[],sessions:{}}],
  ['sessions array', {keys:{},sessions:[]}],
  ['keys primitive', {keys:'offline-invalid-keys',sessions:{}}],
  ['sessions primitive', {keys:{},sessions:7}],
  ['null key value', {keys:{zhipu:null},sessions:{}}],
  ['numeric key value', {keys:{zhipu:123},sessions:{}}],
  ['object key value', {keys:{zhipu:{token:'offline-value'}},sessions:{}}],
  ['boolean session value', {keys:{},sessions:{libtv:true}}],
  ['array session value', {keys:{},sessions:{libtv:['offline-cookie']}}],
  ['object session value', {keys:{},sessions:{libtv:{cookie:'offline-cookie'}}}],
];

for (const [label, value] of invalidVaults) {
  test(`invalid encrypted vault (${label}) preserves both host secret and legacy settings`, async () => {
    const legacy = JSON.stringify({
      keys:{zhipu:'offline-legacy-key'},
      sessions:{libtv:'usertoken=offline-legacy-token'},
      serverNode:'global',lastPlatform:'libtv',
    }, null, 2) + '\n';
    fs.writeFileSync(settingsPath, legacy);
    let stored = JSON.stringify(value);
    const original = stored;
    const calls = [];
    const host = async (method, args) => {
      assert.equal(args.key, vaultKey);
      calls.push(method);
      if (method === 'host.secrets.get') return {value:stored};
      if (method === 'host.secrets.set') { stored = args.value; return {}; }
      throw new Error('Unexpected fake host call: ' + method);
    };
    await assert.rejects(api.ensureCredentialVault(host), /加密凭据|凭据.*(?:格式|结构)/);
    assert.deepEqual(calls, ['host.secrets.get']);
    assert.equal(stored, original);
    assert.equal(fs.readFileSync(settingsPath, 'utf8'), legacy);
  });
}

for (const failure of ['read error', 'stale verification']) {
  test(`failed credential save (${failure}) reloads the persisted new value instead of the old cache`, async () => {
    assert.equal(typeof api.saveCredentialVault, 'function');
    const original = {keys:{zhipu:'offline-old-key'},sessions:{libtv:'offline-old-cookie'}};
    const next = {keys:{zhipu:'offline-new-key',vidu:'offline-new-vidu-key'},sessions:{}};
    let stored = JSON.stringify(original);
    let failVerification = false;
    const writes = [];
    const host = async (method, args) => {
      assert.equal(args.key, vaultKey);
      if (method === 'host.secrets.set') {
        stored = args.value;
        writes.push(args.value);
        failVerification = true;
        return {};
      }
      assert.equal(method, 'host.secrets.get');
      if (failVerification) {
        failVerification = false;
        if (failure === 'read error') throw new Error('offline verification read failed');
        return {value:JSON.stringify(original)};
      }
      return {value:stored};
    };
    assert.deepEqual(await api.ensureCredentialVault(host), original);
    await assert.rejects(api.saveCredentialVault(next, host), /offline verification read failed|写入校验失败/);
    assert.deepEqual(JSON.parse(stored), next);
    const [reloaded, simultaneous] = await Promise.all([
      api.ensureCredentialVault(host), api.ensureCredentialVault(host),
    ]);
    assert.deepEqual(reloaded, next);
    assert.deepEqual(simultaneous, next);
    assert.equal(reloaded.sessions.libtv, undefined);
    assert.equal(writes.length, 1);
    assert.deepEqual(JSON.parse(writes[0]), next);
    assert.deepEqual(JSON.parse(stored), next);
  });
}

function taskRecord(taskId, status, createdAt) {
  return {platform:'zhipu',taskId,status,createdAt};
}

test('finishing one of 201 active tasks retains the updated task and every other active task', () => {
  const records = {};
  for (let i = 0; i < 201; i++) {
    records[`zhipu:active-${i}`] = taskRecord(`active-${i}`, 'PROCESSING', i + 1);
  }
  fs.writeFileSync(tasksPath, JSON.stringify(records));
  api.saveTask('active-0', {...records['zhipu:active-0'],status:'SUCCESS',path:'/offline/finished.mp4'});
  const remaining = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
  assert.equal(Object.keys(remaining).length, 201);
  assert.equal(remaining['zhipu:active-0'].status, 'SUCCESS');
  assert.equal(remaining['zhipu:active-0'].path, '/offline/finished.mp4');
  assert.ok(remaining['zhipu:active-0'].updatedAt > 0);
  for (let i = 1; i < 201; i++) {
    assert.deepEqual(remaining[`zhipu:active-${i}`], records[`zhipu:active-${i}`]);
  }
});

test('task pruning removes oldest other terminal tasks while preserving the current completion', () => {
  const records = {'zhipu:current':taskRecord('current', 'PROCESSING', 1)};
  for (let i = 0; i < 198; i++) {
    records[`zhipu:active-${i}`] = taskRecord(`active-${i}`, 'PROCESSING', i + 10);
  }
  for (let i = 0; i < 3; i++) {
    records[`zhipu:done-${i}`] = taskRecord(`done-${i}`, i === 1 ? 'FAIL' : 'SUCCESS', i + 2);
  }
  fs.writeFileSync(tasksPath, JSON.stringify(records));
  api.saveTask('current', {...records['zhipu:current'],status:'SUCCESS'});
  const remaining = JSON.parse(fs.readFileSync(tasksPath, 'utf8'));
  assert.equal(Object.keys(remaining).length, 200);
  assert.equal(remaining['zhipu:current'].status, 'SUCCESS');
  assert.equal(Object.hasOwn(remaining, 'zhipu:done-0'), false);
  assert.equal(Object.hasOwn(remaining, 'zhipu:done-1'), false);
  assert.deepEqual(remaining['zhipu:done-2'], records['zhipu:done-2']);
  assert.equal(Object.values(remaining).filter(item => item.status === 'PROCESSING').length, 198);
});

test('a created upstream task survives local record write failure as an explicit RECORD_ERROR result', async t => {
  await loadVault({keys:{zhipu:'offline-generation-key'},sessions:{}});
  const before = fs.readFileSync(tasksPath, 'utf8');
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response(JSON.stringify({id:'offline-created-task'}), {status:200}));
  const originalRename = fs.renameSync;
  let taskWriteFailures = 0;
  t.mock.method(fs, 'renameSync', (source, destination) => {
    if (destination === tasksPath && source.startsWith(tasksPath + '.') && source.endsWith('.tmp')) {
      taskWriteFailures++;
      throw Object.assign(new Error('offline task rename failed'), {code:'EIO'});
    }
    return originalRename(source, destination);
  });
  const result = await api.handlers['tools.generate']({platform:'zhipu',prompt:'offline moving clouds'});
  assert.equal(result.ok, false);
  assert.equal(result.status, 'RECORD_ERROR');
  assert.equal(result.taskId, 'offline-created-task');
  assert.equal(result.platform, 'zhipu');
  assert.match(result.message, /任务已创建/);
  assert.match(result.message, /不要.*(?:重复|重新).*提交/);
  assert.equal(result.message.includes('offline-generation-key'), false);
  assert.equal(fetch.mock.callCount(), 1);
  const [url, options] = fetch.mock.calls[0].arguments;
  assert.equal(url, 'https://open.bigmodel.cn/api/paas/v4/videos/generations');
  assert.equal(options.method, 'POST');
  assert.equal(taskWriteFailures, 1);
  assert.equal(fs.readFileSync(tasksPath, 'utf8'), before);
});

function mockSessionResponse(t, text) {
  const lookup = t.mock.method(dns, 'lookup', async () => [{address:'8.8.8.8',family:4}]);
  const pinned = [];
  const request = t.mock.method(https, 'request', (url, options, callback) => {
    const req = new EventEmitter();
    req.destroy = error => { if (error) req.emit('error', error); };
    req.end = () => process.nextTick(() => {
      options.lookup(url.hostname, {}, (error, address, family) => {
        if (error) { req.emit('error', error); return; }
        pinned.push({address,family});
        const response = Readable.from([Buffer.from(text)]);
        response.statusCode = 200;
        response.headers = {};
        callback(response);
      });
    });
    return req;
  });
  return {lookup,request,pinned};
}

for (const format of ['JSON', 'text']) {
  test(`session ${format} response redacts literal values of saved headers`, async t => {
    const secret = 'offline-secret-header';
    await loadVault({keys:{},sessions:{libtv:JSON.stringify({headers:{'X-Api-Key':secret}})}});
    const text = format === 'JSON'
      ? JSON.stringify({message:`echo ${secret}`,items:[{description:`prefix ${secret} suffix`}],visible:'keep me'})
      : `response echoed ${secret}; keep me`;
    const network = mockSessionResponse(t, text);
    const result = await api.handlers['tools.request']({platform:'libtv',url:'https://www.liblib.tv/api/offline-check'});
    assert.equal(result.ok, true);
    assert.equal(result.status, 200);
    assert.equal(JSON.stringify(result).includes(secret), false);
    if (format === 'JSON') {
      assert.deepEqual(result.json, {message:'echo [redacted]',items:[{description:'prefix [redacted] suffix'}],visible:'keep me'});
    } else {
      assert.equal(result.text, 'response echoed [redacted]; keep me');
    }
    assert.equal(network.lookup.mock.callCount(), 1);
    assert.equal(network.request.mock.callCount(), 1);
    const [url, options] = network.request.mock.calls[0].arguments;
    assert.equal(url.hostname, 'www.liblib.tv');
    assert.equal(options.headers['X-Api-Key'], secret);
    assert.equal(options.method, 'GET');
    assert.deepEqual(network.pinned, [{address:'8.8.8.8',family:4}]);
  });
}

const tokenlessSessions = [
  ['raw cookie', 'usertoken=offline-cookie-token; theme=dark'],
  ['JSON cookie', JSON.stringify({cookie:'usertoken=offline-cookie-token; theme=dark'})],
  ['JSON headers', JSON.stringify({headers:{'X-Api-Key':'offline-secret-header'}})],
];

for (const authMode of ['bearer', 'token']) {
  for (const [label, session] of tokenlessSessions) {
    test(`${authMode} mode rejects ${label} without an independent token before DNS or HTTP`, async t => {
      await loadVault({keys:{},sessions:{libtv:session}});
      const network = mockSessionResponse(t, '{"ok":true}');
      await assert.rejects(api.handlers['tools.request']({
        platform:'libtv',url:'https://www.liblib.tv/api/offline-check',authMode,
      }), /token|令牌/i);
      assert.equal(network.lookup.mock.callCount(), 0);
      assert.equal(network.request.mock.callCount(), 0);
    });
  }

  test(`${authMode} mode uses only an independent saved token when a cookie is also present`, async t => {
    const token = 'offline-independent-token';
    await loadVault({keys:{},sessions:{libtv:JSON.stringify({token,cookie:'usertoken=offline-cookie-token; theme=dark'})}});
    const network = mockSessionResponse(t, JSON.stringify({message:`echo ${token}`}));
    const result = await api.handlers['tools.request']({
      platform:'libtv',url:'https://www.liblib.tv/api/offline-check',authMode,
    });
    assert.equal(result.ok, true);
    assert.deepEqual(result.json, {message:'echo [redacted]'});
    assert.equal(network.request.mock.callCount(), 1);
    const headers = network.request.mock.calls[0].arguments[1].headers;
    assert.equal(headers.Authorization, `${authMode === 'bearer' ? 'Bearer' : 'Token'} ${token}`);
    assert.equal(Object.keys(headers).some(name => name.toLowerCase() === 'cookie'), false);
  });
}
