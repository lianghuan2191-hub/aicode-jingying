'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const vm = require('node:vm');
const {Readable} = require('node:stream');

const source = path.resolve(__dirname, '../src/jingju.cjs');
const plain = value => JSON.parse(JSON.stringify(value));
const json = value => new Response(JSON.stringify(value), {headers: {'content-type': 'application/json'}});
const wav = Buffer.from('RIFF0000WAVEfmt ');

function fixture(t, fetcher) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'videohub-audio-'));
  const data = path.join(directory, 'data');
  const workspace = path.join(directory, 'workspace');
  fs.mkdirSync(data);
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  const secrets = new Map();
  const files = new Map();
  const calls = [];
  const requests = [];
  let failWrite = false;
  const hostCall = async (method, args) => {
    calls.push({method, args});
    if (method === 'host.secrets.get') return {value: secrets.get(args.key) || ''};
    if (method === 'host.secrets.set') { secrets.set(args.key, args.value); return {}; }
    if (method === 'host.secrets.delete') { secrets.delete(args.key); return {}; }
    assert.ok(args.path.startsWith(workspace + '/'), 'host file access escaped workspace');
    if (method === 'host.fs.mkdir') return {};
    if (method === 'host.fs.writeBinary') {
      if (failWrite) { failWrite = false; throw new Error('offline disk failure'); }
      files.set(args.path, Buffer.from(args.base64, 'base64'));
      return {};
    }
    throw new Error('unexpected host method: ' + method);
  };
  const localFs = Object.fromEntries(['readFile', 'writeFile', 'mkdir', 'rename', 'readdir', 'unlink'].map(method => [method, async (...args) => {
    for (const file of args.slice(0, method === 'rename' ? 2 : 1)) assert.ok(path.resolve(file).startsWith(directory + '/'), 'local fs escaped fixture');
    return fsp[method](...args);
  }]));
  const exported = {exports: {}};
  const sandbox = {
    module: exported, exports: exported.exports, __dirname: path.dirname(source),
    process: {env: {AICODE_DATA_DIR: data, AICODE_WORKSPACE: workspace}},
    Buffer, URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout,
    fetch: async (url, options) => {
      const request = {url: String(url), options};
      requests.push(request);
      if (!fetcher) throw new Error('unexpected offline network request');
      return fetcher(request, requests.length);
    },
    require(name) {
      if (name === 'node:fs/promises') return localFs;
      if (name === 'node:dns') return {promises:{lookup:async () => [{address:'8.8.8.8',family:4}]}};
      if (['node:http', 'node:https'].includes(name)) return {request:(url,options,callback)=>{
        const request={url:String(url),options,callback,handlers:{},setTimeout(){},end(){
          const contentType=String(url).endsWith('.mp3')?'audio/mpeg':'audio/wav';
          const payload=contentType==='audio/mpeg'?Buffer.from('ID3offline'):wav;
          const response=new Readable({read(){this.push(payload);this.push(null);}});
          response.statusCode=200; response.headers={'content-type':contentType};
          callback(response);
        },on(name,handler){this.handlers[name]=handler;return this;},destroy(error){this.handlers.error?.(error);}};
        return request;
      }};
      if (['node:path', 'node:os', 'node:crypto', 'node:readline', 'node:net'].includes(name)) return require(name);
      throw new Error('unexpected module: ' + name);
    },
  };
  sandbox.require.main = null;
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), sandbox, {filename: source});
  return {directory, data, workspace, secrets, files, calls, requests, api: exported.exports, handlers: exported.exports.createHandlers(hostCall), failNextWrite() { failWrite = true; }};
}

const audioProfile = overrides => ({id: 'speech', name: 'Audio API', endpoint: 'https://audio.invalid/v1/audio/generations', model: 'audio-model', ...overrides});
const saveAudio = (f, overrides = {}) => f.handlers['ui.saveConfig']({audio: {activeId: 'speech', profiles: [audioProfile(overrides)]}});
const generate = (f, args = {}) => f.handlers['tools.generateAudio']({prompt: '离线对白', prompt_approved: true, ...args});

test('audio defaults, model discovery and encrypted profile keys round-trip independently', async t => {
  const f = fixture(t, async ({options}) => options.method === 'OPTIONS' ? new Response(null, {status: 204}) : json({data: [{id: 'voice-b'}, {id: 'voice-a'}, {id: 'image-only'}]}));
  const initial = await f.handlers['ui.getConfig']();
  assert.equal(initial.audio.activeId, 'p1');
  assert.equal(initial.audio.hasKey, false);
  assert.equal(initial.audio.profiles[0].requestTemplate.voice, '{{voice}}');
  const key = 'offline-audio-secret';
  const saved = await saveAudio(f, {keys: [key, key], modelFilter: 'voice'});
  assert.equal(saved.audio.hasKey, true);
  assert.equal(saved.audio.profiles[0].keysCount, 1);
  assert.deepEqual(JSON.parse(f.secrets.get('jingju.keys')), {'audio:speech': [key]});
  const disk = fs.readFileSync(path.join(f.data, 'videohub/jingju/config.json'), 'utf8');
  const exported = await f.handlers['ui.exportConfig']();
  assert.equal(JSON.stringify([saved, disk, exported]).includes(key), false);
  const imported = await f.handlers['ui.importConfig']({json: exported.json});
  assert.equal(imported.config.audio.profiles[0].keysCount, 1);
  const models = await f.handlers['ui.listModels']({kind: 'audio', profileId: 'speech'});
  assert.deepEqual(plain(models.models).map(item => item.id), ['voice-a', 'voice-b']);
  assert.equal(models.modelsEndpoint, 'https://audio.invalid/v1/models');
  assert.equal(f.requests[0].options.headers.Authorization, 'Bearer ' + key);
  const probe = await f.handlers['ui.testConnection']({kind: 'audio', profileId: 'speech'});
  assert.equal(probe.ok, true);
  assert.equal(probe.status, 204);
  assert.equal(f.requests[1].options.method, 'OPTIONS');
  await assert.rejects(f.handlers['ui.listModels']({kind: 'audio', profileId: 'speech', profile: {endpoint: 'https://other.invalid/v1/audio/generations'}}), /服务地址已更改/);
  await f.handlers['ui.saveConfig']({audio: plain(saved.audio)});
  assert.equal((await f.handlers['ui.getConfig']()).audio.profiles[0].keysCount, 1);
  assert.equal(f.api.modelsAddress(audioProfile({endpoint: 'https://audio.invalid/v1/audio/speech'})), 'https://audio.invalid/v1/models');
  const agnes = audioProfile({endpoint: 'https://api.agnes-ai.cn/v1'});
  assert.equal(f.api.adaptProfile('audio', agnes).endpoint, agnes.endpoint);
  await f.handlers['ui.clearKey']({kind: 'audio', profileId: 'speech'});
  assert.equal((await f.handlers['ui.getConfig']()).audio.hasKey, false);
  assert.deepEqual(JSON.parse(f.secrets.get('jingju.keys')), {});
});

test('connection probe allows anonymous endpoints and distinguishes unsupported OPTIONS from missing routes', async t => {
  const unsupported = fixture(t, async ({options}) => new Response(null, {status: options.method === 'OPTIONS' ? 405 : 204}));
  await saveAudio(unsupported);
  const unverified = await unsupported.handlers['ui.testConnection']({kind:'audio',profileId:'speech'});
  assert.equal(unverified.ok, null);
  assert.equal(unverified.status, 405);
  assert.equal(unverified.keysCount, 0);
  assert.match(unverified.message,/未完成认证/);
  const missing = fixture(t, async () => new Response('missing', {status:404}));
  await saveAudio(missing);
  const failed = await missing.handlers['ui.testConnection']({kind:'audio',profileId:'speech'});
  assert.equal(failed.ok,false);
  assert.equal(failed.status,404);
  assert.match(failed.message,/HTTP 404/);
});

test('audio approval and argument validation reject before any external side effects', async t => {
  const f = fixture(t);
  for (const prompt_approved of [undefined, false, 'true', 1]) await assert.rejects(generate(f, {prompt_approved}), /提示词.*确认/);
  for (const seconds of [0, -1, 121, '5', NaN]) await assert.rejects(generate(f, {seconds}), /时长/);
  for (const args of [{voice: {}}, {format: '../wav\n'}, {model: 'x'.repeat(513)}, {size: 123}]) await assert.rejects(generate(f, args), /文本/);
  assert.deepEqual(f.calls, []);
  assert.deepEqual(f.requests, []);
  assert.deepEqual(fs.readdirSync(f.data), []);
});

test('audio generation templates map text and overrides, save URL audio and persist history', async t => {
  const f = fixture(t, async ({url}) => url.endsWith('/clip') ? new Response(wav, {headers: {'content-type': 'audio/wav; charset=binary'}}) : json({data: [{url: 'https://cdn.example/clip'}]}));
  await saveAudio(f, {keys: ['offline-audio-key'], requestTemplate: {model: '{{model}}', input: '{{text}}', prompt: '{{prompt}}', duration: '{{seconds}}', voice: '{{voice}}', response_format: '{{format}}', size: '{{size}}'}});
  const result = await generate(f, {profile_id: 'speech', model: 'override-model', seconds: 12, voice: 'narrator', format: 'wav', size: '48kHz', episode_id: 'E1', scene_id: 'S2', shot_id: 'SH3'});
  assert.deepEqual(JSON.parse(f.requests[0].options.body), {model: 'override-model', input: '离线对白', prompt: '离线对白', duration: 12, voice: 'narrator', response_format: 'wav', size: '48kHz'});
  assert.equal(result.kind, 'audio');
  assert.equal(result.mode, 'text-to-audio');
  assert.equal(result.status, 'completed');
  assert.equal(result.media_complete, true);
  assert.deepEqual(plain(result.warnings), []);
  assert.deepEqual(plain(result.urls), ['https://cdn.example/clip']);
  assert.equal(result.files.length, 1);
  assert.ok(result.files[0].endsWith('.wav'));
  assert.deepEqual(f.files.get(result.files[0]), wav);
  assert.equal(f.requests.length, 1, 'media downloads bypass fetch so DNS resolution and the connected IP stay pinned');
  const history = (await f.handlers['tools.status']()).history;
  assert.equal(history[0].id, result.id);
  assert.equal(history[0].shot_id, 'SH3');
  assert.equal(history[0].voice, 'narrator');
  assert.equal(history[0].format, 'wav');
  assert.equal(history[0].seconds, 12);
  assert.equal(history[0].prompt, undefined);
});

test('custom media downloads reject private and non-HTTPS cross-origin URLs', async t => {
  const f = fixture(t, async () => json({data:[{url:'http://127.0.0.1/private.wav'}]}));
  await saveAudio(f);
  const result = await generate(f);
  assert.equal(result.status,'completed');
  assert.equal(result.files.length,0);
  assert.equal(result.warnings.length,1);
  assert.match(result.warnings[0],/只允许同源地址或公开 HTTPS/);
  assert.equal(f.requests.length,1,'the private media URL must not be fetched');
});

test('public media downloads pin the resolved address before connecting', async t => {
  const f = fixture(t,async()=>json({data:[{url:'https://cdn.example/result.wav'}]}));
  await saveAudio(f);
  const result = await generate(f);
  assert.equal(result.media_complete,true,JSON.stringify(result.warnings));
  assert.equal(result.files.length,1);
  assert.deepEqual(f.files.get(result.files[0]),wav);
  assert.equal(f.requests.length,1);
});

test('result-unavailable tasks can be queried again after response mappings are corrected', async t => {
  let requests = 0;
  const f = fixture(t, async ({options}) => {
    requests++;
    if (options.method === 'POST') return json({id:'recover-task',status:'completed'});
    return json({id:'recover-task',status:'completed',data:[{url:'https://audio.invalid/recovered.wav'}]});
  });
  await saveAudio(f,{statusEndpoint:'https://audio.invalid/v1/tasks/{id}'});
  const created = await generate(f,{save:false});
  assert.equal(created.status,'result_unavailable');
  const recovered = await f.handlers['tools.taskStatus']({id:created.id});
  assert.equal(recovered.status,'completed');
  assert.deepEqual(plain(recovered.urls),['https://audio.invalid/recovered.wav']);
  assert.equal(requests,2);
});

test('audio pending tasks poll only same-origin status endpoints and download once', async t => {
  const f = fixture(t, async ({url}) => {
    if (url.endsWith('/v1/audio/generations')) return json({id: 'task/1', status: 'processing'});
    if (url.includes('/tasks/')) return json({id: 'task/1', status: 'success', data: [{url: 'https://cdn.example/poll.mp3'}]});
    return new Response(Buffer.from('ID3offline'), {headers: {'content-type': 'audio/mpeg'}});
  });
  await saveAudio(f, {keys: ['offline-poll-secret'], statusEndpoint: 'https://other.invalid/tasks/{id}'});
  const pending = await generate(f);
  assert.equal(pending.status, 'pending');
  assert.equal(pending.task_id, 'task/1');
  await assert.rejects(f.handlers['tools.taskStatus']({id: pending.id}), /同源/);
  assert.equal(f.requests.length, 1);
  await saveAudio(f, {statusEndpoint: 'https://audio.invalid/tasks/{id}'});
  const result = await f.handlers['tools.taskStatus']({id: pending.id});
  assert.equal(result.status, 'completed');
  assert.ok(result.files[0].endsWith('.mp3'));
  assert.equal(f.requests[1].url, 'https://audio.invalid/tasks/task%2F1');
  assert.equal(f.requests[1].options.headers.Authorization, 'Bearer offline-poll-secret');
  assert.equal((await f.handlers['tools.taskStatus']({id: pending.id})).id, pending.id);
  assert.equal(f.requests.length, 2, 'media download uses the pinned HTTPS transport and is not counted as an unpinned fetch');
});

test('audio base64 downloads recover from cached results with warnings and correct extensions', async t => {
  const f = fixture(t, async () => json({data: [{b64_json: wav.toString('base64')}, {b64_json: 'data:audio/flac;base64,' + Buffer.from('fLaCoffline').toString('base64')}]}));
  await saveAudio(f);
  f.failNextWrite();
  const partial = await generate(f);
  assert.equal(partial.status, 'completed');
  assert.equal(partial.media_complete, false);
  assert.equal(partial.warnings.length, 1);
  assert.match(partial.warnings[0], /offline disk failure/);
  assert.ok(partial.files[0].endsWith('.flac'));
  const result = await f.handlers['tools.taskStatus']({id: partial.id});
  assert.equal(result.media_complete, true);
  assert.deepEqual(plain(result.warnings), []);
  assert.ok(result.files[0].endsWith('.wav'));
  assert.ok(result.files[1].endsWith('.flac'));
  assert.equal(f.requests.length, 1);
  assert.equal(fs.existsSync(path.join(f.data, 'videohub/jingju', result.id + '.media.json')), false);
});

test('audio URL-only requests and explicit profiles preserve existing image and video modes', async t => {
  const f = fixture(t, async () => json({data: [{url: 'https://cdn.example/result'}]}));
  await f.handlers['ui.saveConfig']({
    audio: {activeId: 'speech', profiles: [audioProfile(), audioProfile({id: 'other', endpoint: 'https://second.invalid/generate'})]},
    image: {profiles: [{id: 'img', endpoint: 'https://image.invalid/generate'}]},
    video: {profiles: [{id: 'vid', endpoint: 'https://video.invalid/generate'}]},
  });
  const audio = await generate(f, {profile_id: 'other', save: false});
  assert.equal(audio.profile_id, 'other');
  assert.equal(f.requests[0].url, 'https://second.invalid/generate');
  assert.deepEqual(plain(audio.files), []);
  assert.equal(f.files.size, 0);
  assert.deepEqual(JSON.parse(f.requests[0].options.body), {model: 'audio-model', prompt: '离线对白', seconds: 5, voice: '', format: 'mp3'});
  const image = await f.handlers['tools.generateImage']({prompt: 'image', prompt_approved: true, save: false});
  const video = await f.handlers['tools.generateVideo']({prompt: 'video', prompt_approved: true, source_selected: true, source_image: 'https://image.invalid/source', save: false});
  assert.equal(image.mode, 'text-to-image');
  assert.equal(video.mode, 'image-to-video');
  assert.deepEqual(JSON.parse(f.requests[1].options.body), {model: '', prompt: 'image', size: '1024x1024', n: 1});
  assert.deepEqual(JSON.parse(f.requests[2].options.body), {model: '', prompt: 'video', seconds: 5, size: '720P', first_frame: 'https://image.invalid/source'});
});

test('audio key rotation and opt-in failover reuse confirmed-not-submitted handling', async t => {
  const f = fixture(t, async ({url, options}) => {
    if (url.startsWith('https://audio.invalid/')) return new Response(null, {status: options.headers.Authorization.endsWith('first-key') ? 401 : 429});
    return json({data: [{url: 'https://cdn.invalid/fallback.opus'}]});
  });
  await f.handlers['ui.saveConfig']({audio: {activeId: 'speech', failover: true, profiles: [audioProfile({keys: ['offline-first-key', 'offline-second-key']}), audioProfile({id: 'fallback', name: 'Fallback API', endpoint: 'https://fallback.invalid/generate', keys: ['offline-fallback-key']})]}});
  const result = await generate(f, {save: false});
  assert.equal(f.requests.length, 3);
  assert.equal(f.requests[0].options.headers.Authorization, 'Bearer offline-first-key');
  assert.equal(f.requests[1].options.headers.Authorization, 'Bearer offline-second-key');
  assert.equal(f.requests[2].options.headers.Authorization, 'Bearer offline-fallback-key');
  assert.equal(result.status, 'completed');
  assert.equal(result.profile_id, 'fallback');
  assert.equal(result.failover_from, 'speech');
  assert.equal(result.failover.to, 'Fallback API');
  assert.deepEqual(plain(result.urls), ['https://cdn.invalid/fallback.opus']);
});

test('audio schema requires approved text and describes only supported public fields', () => {
  const schema = JSON.parse(fs.readFileSync(path.resolve(__dirname, '../schemas/jingju/audio.json'), 'utf8'));
  assert.deepEqual(schema.required, ['prompt', 'prompt_approved']);
  assert.equal(schema.properties.prompt_approved.const, true);
  assert.equal(schema.properties.format.default, 'mp3');
  assert.equal(schema.additionalProperties, false);
  for (const field of ['model', 'size', 'seconds', 'voice', 'format', 'profile_id', 'output_dir', 'save']) assert.ok(schema.properties[field]);
});
