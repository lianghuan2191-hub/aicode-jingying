'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const fsp = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const vm = require('node:vm');
const {spawn} = require('node:child_process');
const readline = require('node:readline');

const root = path.resolve(__dirname, '..');
const source = path.join(root, 'src/jingju.cjs');
const plain = value => JSON.parse(JSON.stringify(value));
const workflow = {'1': {class_type: 'CLIPTextEncode', inputs: {text: '离线分镜'}}};
const resourceFiles = {
  guide: 'skills/jingju/SKILL.md',
  contracts: 'src/jingju-assets/references/stage-output-contracts.md',
  'project-state': 'src/jingju-assets/templates/project-state.json',
  'character-card': 'src/jingju-assets/templates/character-card.json',
  'shot-card': 'src/jingju-assets/templates/shot-card.json',
  'comfy-params': 'src/jingju-assets/templates/comfy-params.json',
};

function temporaryEnvironment(t) {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'videohub-jingju-integration-'));
  const data = path.join(directory, 'data');
  const workspace = path.join(directory, 'workspace');
  fs.mkdirSync(data);
  fs.mkdirSync(workspace);
  t.after(() => fs.rmSync(directory, {recursive: true, force: true}));
  return {directory, data, workspace};
}

function fakeHost(workspace) {
  const secrets = new Map();
  const files = new Map();
  let failSecretSet = false;
  const directories = new Set();
  const calls = [];
  const call = async (method, args) => {
    calls.push({method, args: plain(args)});
    if (method === 'host.secrets.get') return {value: secrets.get(args.key) || ''};
    if (method === 'host.secrets.set') {
      if (failSecretSet) { failSecretSet = false; throw new Error('offline secret write failure'); }
      secrets.set(args.key, args.value); return {};
    }
    if (method === 'host.secrets.delete') { secrets.delete(args.key); return {}; }
    assert.ok(method.startsWith('host.fs.'), 'unexpected host method: ' + method);
    const file = path.resolve(args.path);
    assert.ok(file === workspace || file.startsWith(workspace + path.sep), 'host fs escaped temporary workspace');
    if (method === 'host.fs.stat') return files.has(file) ? {exists: true, isDir: false, size: Buffer.from(files.get(file), 'base64').length} : {exists: false, isDir: false, size: 0};
    if (method === 'host.fs.readBinary') {
      if (!files.has(file)) throw Object.assign(new Error('offline file missing'), {code: 'ENOENT'});
      return {base64: files.get(file)};
    }
    if (method === 'host.fs.read') {
      if (!files.has(file)) throw Object.assign(new Error('offline file missing'), {code: 'ENOENT'});
      return {content: files.get(file)};
    }
    if (method === 'host.fs.mkdir') { directories.add(file); return {}; }
    if (method === 'host.fs.write') { files.set(file, args.content); return {}; }
    throw new Error('unexpected host fs method: ' + method);
  };
  return {call, calls, secrets, files, directories, failNextSecretSet() { failSecretSet = true; }};
}

function fixture(t, options = {}) {
  const env = temporaryEnvironment(t);
  const host = fakeHost(env.workspace);
  const network = [];
  const block = name => () => {
    network.push(name);
    throw new Error('offline integration network blocked: ' + name);
  };
  const networkModules = Object.fromEntries(['dns', 'http', 'https', 'net', 'tls'].map(name => [name, new Proxy({}, {
    get: (_, field) => field === 'promises'
      ? new Proxy({}, {get: (_, method) => block(name + '.promises.' + String(method))})
      : block(name + '.' + String(field)),
  })]));
  const assetFiles = new Set(Object.values(resourceFiles).map(file => path.join(root, file)));
  const localFs = {};
  for (const method of ['readFile', 'writeFile', 'mkdir', 'rename', 'readdir', 'unlink']) {
    localFs[method] = async (...args) => {
      for (const file of method === 'rename' ? args.slice(0, 2) : args.slice(0, 1)) {
        const resolved = path.resolve(file);
        const inTemporary = resolved === env.directory || resolved.startsWith(env.directory + path.sep);
        assert.ok(inTemporary || (method === 'readFile' && assetFiles.has(resolved)), 'local fs escaped fixture: ' + resolved);
      }
      return fsp[method](...args);
    };
  }
  const exported = {exports: {}};
  const sandbox = {
    module: exported,
    exports: exported.exports,
    __dirname: path.dirname(source),
    __filename: source,
    process: {env: {AICODE_DATA_DIR: env.data, AICODE_WORKSPACE: env.workspace}},
    Buffer, URL, URLSearchParams, AbortSignal, setTimeout, clearTimeout,
    fetch: options.fetch || block('fetch'),
    require(name) {
      const builtin = name.replace(/^node:/, '');
      if (builtin === 'fs/promises') return localFs;
      if (Object.hasOwn(networkModules, builtin)) return networkModules[builtin];
      if (['path', 'os', 'crypto', 'readline'].includes(builtin)) return require('node:' + builtin);
      throw new Error('unexpected module in Jingju fixture: ' + name);
    },
  };
  sandbox.require.main = null;
  vm.runInNewContext(fs.readFileSync(source, 'utf8'), sandbox, {filename: source});
  t.after(() => assert.deepEqual(network, [], 'offline cases must not attempt a network call'));
  return {...env, host, handlers: exported.exports.createHandlers(host.call), network};
}

test('Jingju status returns unconfigured defaults without persisting credentials or data', async t => {
  const f = fixture(t);
  const status = plain(await f.handlers['tools.status']());
  assert.deepEqual(status.history, []);
  assert.equal(status.config.outputDir, 'jingju-media');
  assert.deepEqual(status.config.comfy, {baseUrl: 'http://127.0.0.1:8188', hasKey: false});
  for (const kind of ['image', 'video']) {
    const group = status.config[kind];
    assert.equal(group.activeId, 'p1');
    assert.equal(group.failover, false);
    assert.equal(group.hasKey, false);
    assert.equal(group.profiles.length, 1);
    const profile = group.profiles[0];
    assert.equal(profile.id, 'p1');
    assert.equal(profile.endpoint, '');
    assert.equal(profile.model, '');
    assert.equal(profile.keysCount, 0);
    assert.equal(profile.authHeader, 'Authorization');
    assert.equal(profile.authPrefix, 'Bearer ');
    assert.equal(profile.requestTemplate.prompt, '{{prompt}}');
  }
  assert.equal(f.host.calls.every(call => call.method === 'host.secrets.get'), true);
  assert.deepEqual(fs.readdirSync(f.data), []);
  assert.deepEqual(fs.readdirSync(f.workspace), []);
});

test('Jingju serves all six bundled resources including the guide', async t => {
  const f = fixture(t);
  for (const [name, relative] of Object.entries(resourceFiles)) {
    await t.test(name, async () => {
      const result = await f.handlers['ui.resources']({name});
      let expected = fs.readFileSync(path.join(root, relative), 'utf8');
      if (name === 'contracts') expected = expected.replaceAll('image2', '图片生成');
      assert.equal(result.name, name);
      assert.ok(result.content.trim().length > 0);
      assert.equal(result.content, expected);
      if (relative.endsWith('.json')) assert.equal(typeof JSON.parse(result.content), 'object');
    });
  }
  for (const name of ['../config.json', 'constructor', '__proto__', 'missing']) {
    await assert.rejects(f.handlers['ui.resources']({name}), /未知资源名称/);
  }
  assert.deepEqual(f.host.calls, []);
});

test('Jingju project state uses host fs, preserves unknown fields and reports malformed JSON', async t => {
  const f = fixture(t);
  const file = path.join(f.workspace, 'jingju/project-state.json');
  const initial = plain(await f.handlers['tools.projectGet']());
  assert.equal(initial.path, file);
  assert.equal(initial.exists, false);
  assert.deepEqual(initial.state, JSON.parse(fs.readFileSync(path.join(root, resourceFiles['project-state']), 'utf8')));
  const state = {...initial.state, project: {...initial.state.project, title: '离线项目'}, extension: {keep: ['未知字段']}};
  const saved = plain(await f.handlers['tools.projectSet']({state}));
  assert.equal(saved.saved, true);
  assert.equal(saved.path, file);
  assert.equal(saved.size, JSON.stringify(state, null, 2).length);
  assert.equal(f.host.directories.has(path.dirname(file)), true);
  assert.deepEqual(plain(await f.handlers['tools.projectGet']()), {path: file, exists: true, state});
  const writesBefore = f.host.calls.filter(call => call.method === 'host.fs.write').length;
  for (const invalid of [null, [], 'state']) await assert.rejects(f.handlers['tools.projectSet']({state: invalid}), /JSON 对象/);
  await assert.rejects(f.handlers['tools.projectSet']({state: {large: 'x'.repeat(512 * 1024)}}), /512 KB/);
  assert.equal(f.host.calls.filter(call => call.method === 'host.fs.write').length, writesBefore);
  f.host.files.set(file, '{broken');
  await assert.rejects(f.handlers['tools.projectGet'](), /不是合法 JSON/);
  assert.deepEqual(fs.readdirSync(f.workspace), []);
});

test('Jingju project list and named projects isolate state safely', async t => {
  const f = fixture(t);
  const initial = plain(await f.handlers['tools.projectList']());
  assert.deepEqual(initial.projects, [{id:'default',title:'默认项目'}]);
  const projectId = 'comic-01';
  const state = {project:{title:'鲸影独立项目'},canvas:{nodes:[],edges:[]}};
  await f.handlers['tools.projectSet']({projectId,state});
  assert.deepEqual(plain(await f.handlers['tools.projectGet']({projectId})).state, state);
  assert.equal(plain(await f.handlers['tools.projectGet']()).state.project.title, '');
  assert.equal(plain(await f.handlers['tools.projectList']()).projects.find(item=>item.id===projectId).title,'鲸影独立项目');
  await f.handlers['tools.projectSet']({state:{project:{title:'默认改名'}}});
  assert.equal(plain(await f.handlers['tools.projectList']()).projects[0].title,'默认改名');
  for (const invalid of ['../escape','bad/id']) await assert.rejects(f.handlers['tools.projectGet']({projectId:invalid}), /项目 ID/);
  assert.equal([...f.host.files.keys()].some(file=>file.endsWith(path.join('jingju','projects','comic-01.json'))),true);
});

test('Jingju workflow save/list/get persists approved API workflows across handler instances', async t => {
  const f = fixture(t);
  assert.deepEqual(plain(await f.handlers['tools.workflowList']()), {workflows: []});
  await assert.rejects(f.handlers['tools.workflowSave']({name: 'unapproved', workflow}), /确认工作流/);
  for (const invalid of [{}, {nodes: []}, {'1': {class_type: 'Test'}}]) {
    await assert.rejects(f.handlers['tools.workflowSave']({name: 'invalid', workflow: invalid, prompt_approved: true}), /工作流|节点/);
  }
  for (const name of ['../escape', '/absolute', 'a/b', 'x'.repeat(65)]) {
    await assert.rejects(f.handlers['tools.workflowSave']({name, workflow, prompt_approved: true}), /工作流名称/);
    await assert.rejects(f.handlers['tools.workflowGet']({name}), /工作流名称/);
  }
  for (const name of ['z-shot', 'A_scene']) {
    assert.deepEqual(plain(await f.handlers['tools.workflowSave']({name, workflow, prompt_approved: true})), {name, saved: true});
  }
  const directory = path.join(f.data, 'videohub/jingju/workflows');
  fs.writeFileSync(path.join(directory, 'ignored.txt'), 'not a workflow');
  assert.deepEqual(plain(await f.handlers['tools.workflowList']()), {workflows: ['A_scene', 'z-shot']});
  assert.deepEqual(plain(await f.handlers['tools.workflowGet']({name: 'z-shot'})), {name: 'z-shot', workflow});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(directory, 'z-shot.json'), 'utf8')), workflow);
  await assert.rejects(f.handlers['tools.workflowGet']({name: 'missing'}), /未找到工作流/);
  fs.writeFileSync(path.join(directory, 'broken.json'), '{');
  await assert.rejects(f.handlers['tools.workflowGet']({name: 'broken'}), /工作流读取失败/);
  assert.deepEqual(f.host.calls, []);
});

test('Jingju configuration stores keys only in host secrets and retains them across public round trips', async t => {
  const f = fixture(t);
  const keys = ['offline-image-key-one', 'offline-image-key-two', 'offline-video-key', 'offline-comfy-key'];
  const saved = await f.handlers['ui.saveConfig']({
    image: {activeId: 'img', failover: true, profiles: [{id: 'img', name: '图片', endpoint: 'https://image.invalid/v1/images/generations', model: 'image-offline', keys: [keys[0], keys[1], keys[0]]}]},
    video: {activeId: 'vid', profiles: [{id: 'vid', endpoint: 'https://video.invalid/v1/videos', keys: keys[2]}]},
    comfy: {baseUrl: 'http://127.0.0.1:8188/', apiKey: keys[3]},
    outputDir: 'offline-media',
  });
  assert.equal(saved.image.profiles[0].keysCount, 2);
  assert.equal(saved.video.profiles[0].keysCount, 1);
  assert.equal(saved.image.hasKey, true);
  assert.equal(saved.video.hasKey, true);
  assert.equal(saved.comfy.hasKey, true);
  assert.equal(saved.comfy.baseUrl, 'http://127.0.0.1:8188');
  assert.deepEqual(JSON.parse(f.host.secrets.get('jingju.keys')), {'image:img': keys.slice(0, 2), 'video:vid': [keys[2]]});
  assert.equal(f.host.secrets.get('comfy.apiKey'), keys[3]);
  const publicAgain = await f.handlers['ui.getConfig']();
  const exported = await f.handlers['ui.exportConfig']();
  const status = await f.handlers['tools.status']();
  const disk = fs.readFileSync(path.join(f.data, 'videohub/jingju/config.json'), 'utf8');
  for (const output of [saved, publicAgain, exported, status, disk]) {
    for (const key of keys) assert.equal(JSON.stringify(output).includes(key), false, 'key leaked from public or disk configuration');
  }
  for (const kind of ['image', 'video']) {
    assert.equal(Object.hasOwn(publicAgain[kind].profiles[0], 'keys'), false);
    assert.equal(Object.hasOwn(publicAgain[kind].profiles[0], 'apiKey'), false);
  }
  const persisted = JSON.parse(disk);
  assert.equal(persisted.outputDir, 'offline-media');
  assert.equal(persisted.image.activeId, 'img');
  await f.handlers['ui.saveConfig']({image: plain(publicAgain.image)});
  assert.equal((await f.handlers['ui.getConfig']()).image.profiles[0].keysCount, 2);
  await f.handlers['ui.clearKey']({kind: 'image', profileId: 'img'});
  const cleared = await f.handlers['ui.getConfig']();
  assert.equal(cleared.image.hasKey, false);
  assert.equal(cleared.video.hasKey, true);
  assert.equal(cleared.comfy.hasKey, true);
});

test('legacy Jingju API keys survive encrypted-storage failure and migrate on retry', async t => {
  const f = fixture(t);
  const legacy = path.join(f.directory, 'local.jingju-studio');
  fs.mkdirSync(legacy);
  fs.writeFileSync(path.join(legacy, 'config.json'), JSON.stringify({
    image: {endpoint: 'https://image.invalid/v1/images/generations', model: 'legacy-image'},
    video: {endpoint: 'https://video.invalid/v1/videos', model: 'legacy-video'},
  }));
  f.host.secrets.set('image.apiKey', 'legacy-image-key');
  f.host.secrets.set('video.apiKey', 'legacy-video-key');
  f.host.failNextSecretSet();

  await assert.rejects(f.handlers['tools.status'](), /offline secret write failure/);
  assert.equal(f.host.secrets.get('image.apiKey'), 'legacy-image-key');
  assert.equal(f.host.secrets.get('video.apiKey'), 'legacy-video-key');
  assert.equal(f.host.secrets.has('jingju.keys'), false);

  const status = plain(await f.handlers['tools.status']());
  assert.equal(status.config.image.profiles[0].keysCount, 1);
  assert.equal(status.config.video.profiles[0].keysCount, 1);
  assert.equal(f.host.secrets.has('image.apiKey'), false);
  assert.equal(f.host.secrets.has('video.apiKey'), false);
  assert.deepEqual(JSON.parse(f.host.secrets.get('jingju.keys')), {
    'image:p1': ['legacy-image-key'],
    'video:p1': ['legacy-video-key'],
  });
  assert.equal(JSON.stringify(status).includes('legacy-image-key'), false);
  assert.equal(JSON.stringify(status).includes('legacy-video-key'), false);
});

test('selected reference and source images cannot be silently omitted by request templates', async t => {
  const f = fixture(t);
  const imageFile = path.join(f.workspace, 'selected.png');
  const png = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10, 0, 0, 0, 0]);
  f.host.files.set(imageFile, png.toString('base64'));
  const config = {
    image: {activeId: 'img', profiles: [{id: 'img', name: 'Image API', endpoint: 'https://image.invalid/v1/images/generations', requestTemplate: {model: '{{model}}', prompt: '{{prompt}}'}}]},
    video: {activeId: 'vid', profiles: [{id: 'vid', name: 'Video API', endpoint: 'https://video.invalid/v1/videos', requestTemplate: {model: '{{model}}', prompt: '{{prompt}}'}}]},
  };
  await f.handlers['ui.saveConfig'](config);
  const callsBefore = f.host.calls.length;
  await assert.rejects(f.handlers['tools.generateImage']({prompt: '角色立绘', prompt_approved: true, image_urls: ['data:image/png;base64,iVBORw0KGgo=']}), /未包含 \{\{image_urls\}\}/);
  await assert.rejects(f.handlers['tools.generateVideo']({prompt: '角色走动', prompt_approved: true, source_selected: true, source_image: imageFile}), /未包含 \{\{source_image\}\}/);
  assert.equal(f.host.calls.some(call => call.method === 'host.fs.write'), false);
  assert.ok(f.host.calls.some(call => call.method === 'host.fs.stat'));
  assert.ok(f.host.calls.some(call => call.method === 'host.fs.readBinary'));
  assert.equal(fs.existsSync(path.join(f.data, 'videohub/jingju/history.json')), false);
  assert.equal(callsBefore < f.host.calls.length, true);
});

test('custom video text mode omits an empty source image field', async t => {
  let requestBody;
  const f = fixture(t, {fetch: async (_url, options = {}) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({id: 'video-text-task', status: 'processing'}), {status: 200, headers: {'content-type': 'application/json'}});
  }});
  await f.handlers['ui.saveConfig']({video: {activeId: 'vid', profiles: [{id: 'vid', name: 'Video API', endpoint: 'https://video.invalid/v1/videos', model: 'video-model', requestTemplate: {model: '{{model}}', prompt: '{{prompt}}', first_frame: '{{source_image}}', seconds: '{{seconds}}'}}]}});
  const result = plain(await f.handlers['tools.generateVideo']({profile_id: 'vid', prompt: '灯塔沿海面推进', prompt_approved: true, save: false}));
  assert.equal(result.status, 'pending');
  assert.deepEqual(requestBody, {model: 'video-model', prompt: '灯塔沿海面推进', seconds: 5});
});

test('production context is saved with Jingju task history and rejects invalid values before submission', async t => {
  const f = fixture(t, {fetch: async () => new Response(JSON.stringify({id: 'offline-task', status: 'processing'}), {status: 200, headers: {'content-type': 'application/json'}})});
  const config = {
    image: {activeId: 'img', profiles: [{id: 'img', name: 'Image API', endpoint: 'https://image.invalid/v1/images/generations', model: 'image-model', requestTemplate: {model: '{{model}}', prompt: '{{prompt}}'}}]},
  };
  await f.handlers['ui.saveConfig'](config);
  await assert.rejects(f.handlers['tools.generateImage']({prompt: '立绘', prompt_approved: true, shot_id: 'x'.repeat(81)}), /最多 80 个字符/);
  assert.equal(f.host.calls.some(call => call.method === 'host.fs.write'), false);

  const result = plain(await f.handlers['tools.generateImage']({prompt: '立绘创作提示', prompt_approved: true, episode_id: 'E01', scene_id: 'S02', shot_id: 'SH03', save: false}));
  assert.equal(result.episode_id, 'E01');
  assert.equal(result.scene_id, 'S02');
  assert.equal(result.shot_id, 'SH03');
  assert.equal(result.prompt_preview, '立绘创作提示');
  assert.equal(result.mode, 'text-to-image');
  const status = plain(await f.handlers['tools.status']());
  assert.equal(status.history[0].shot_id, 'SH03');
  assert.equal(status.history[0].episode_id, 'E01');
  assert.equal(status.history[0].scene_id, 'S02');
  assert.equal(status.history[0].prompt_preview, '立绘创作提示');
  assert.equal(Object.hasOwn(status.history[0], 'prompt'), false);
});

test('Jingju batch inherits episode and scene labels while preserving per-shot identifiers', async t => {
  let sequence = 0;
  const f = fixture(t, {fetch: async () => new Response(JSON.stringify({id: 'batch-task-' + (++sequence), status: 'processing'}), {status: 200, headers: {'content-type': 'application/json'}})});
  await f.handlers['ui.saveConfig']({image: {activeId: 'img', profiles: [{id: 'img', name: 'Image API', endpoint: 'https://image.invalid/v1/images/generations', model: 'image-model', requestTemplate: {model: '{{model}}', prompt: '{{prompt}}'}}]}});
  const result = plain(await f.handlers['tools.generateBatch']({
    kind: 'image', prompt_approved: true, episode_id: 'E02', scene_id: 'S01', save: false,
    items: [{prompt: 'wide shot', shot_id: 'SH01'}, {prompt: 'close-up', shot_id: 'SH02', scene_id: 'S02'}],
  }));
  assert.equal(result.submitted, 2);
  assert.deepEqual(result.results.map(item => [item.episode_id, item.scene_id, item.shot_id]), [['E02', 'S01', 'SH01'], ['E02', 'S02', 'SH02']]);
  const status = plain(await f.handlers['tools.status']());
  assert.deepEqual(status.history.map(item => [item.episode_id, item.scene_id, item.shot_id]).sort((a, b) => a[2].localeCompare(b[2])), [['E02', 'S01', 'SH01'], ['E02', 'S02', 'SH02']]);
});

test('ComfyUI task records retain production labels without forwarding them to the workflow request', async t => {
  let requestBody;
  const f = fixture(t, {fetch: async (_url, options = {}) => {
    requestBody = JSON.parse(options.body);
    return new Response(JSON.stringify({prompt_id: 'comfy-offline-task'}), {status: 200, headers: {'content-type': 'application/json'}});
  }});
  const result = plain(await f.handlers['tools.comfySubmit']({workflow, prompt_approved: true, episode_id: 'E03', scene_id: 'S01', shot_id: 'SH04'}));
  assert.equal(result.episode_id, 'E03');
  assert.equal(result.scene_id, 'S01');
  assert.equal(result.shot_id, 'SH04');
  assert.equal(requestBody.prompt['1'].inputs.text, '离线分镜');
  assert.equal(JSON.stringify(requestBody).includes('shot_id'), false);
  const status = plain(await f.handlers['tools.status']());
  assert.equal(status.history[0].shot_id, 'SH04');
  assert.equal(status.history[0].kind, 'comfy');
});

test('Jingju approval gates reject before touching secrets, workspace, task history or network', async t => {
  const f = fixture(t);
  for (const approval of [undefined, false, 'true', 1]) {
    for (const name of ['tools.generateImage', 'tools.generateVideo']) {
      await assert.rejects(f.handlers[name]({prompt: '离线镜头', prompt_approved: approval, source_selected: true, source_image: 'https://image.invalid/source.png'}), /提示词.*确认/);
    }
    await assert.rejects(f.handlers['tools.generateBatch']({kind: 'image', items: [{prompt: '离线镜头'}], prompt_approved: approval}), /这一批提示词.*确认/);
    await assert.rejects(f.handlers['tools.comfySubmit']({workflow, prompt_approved: approval}), /确认工作流和提示词/);
  }
  for (const args of [{source_image: 'https://image.invalid/source.png'}, {source_selected: 'true', source_image: 'https://image.invalid/source.png'}]) {
    await assert.rejects(f.handlers['tools.generateVideo']({prompt: '离线镜头', prompt_approved: true, ...args}), /明确声明/);
  }
  assert.deepEqual(f.host.calls, []);
  assert.deepEqual(fs.readdirSync(f.data), []);
  assert.deepEqual(fs.readdirSync(f.workspace), []);
});

function installNetworkBlock() {
  const blocked = () => {
    process.stderr.write('JINGJU_OFFLINE_NETWORK_ATTEMPT\n');
    throw new Error('offline integration network blocked');
  };
  globalThis.fetch = blocked;
  for (const name of ['http', 'https']) {
    const transport = require('node:' + name);
    transport.request = blocked;
    transport.get = blocked;
  }
  const dns = require('node:dns');
  for (const target of [dns, dns.promises]) {
    for (const key of Object.keys(target)) if (/^(lookup|resolve|reverse)/.test(key) && typeof target[key] === 'function') target[key] = blocked;
  }
  const net = require('node:net');
  net.connect = blocked;
  net.createConnection = blocked;
  net.Socket.prototype.connect = blocked;
  require('node:tls').connect = blocked;
}

async function runtime(t) {
  const env = temporaryEnvironment(t);
  const host = fakeHost(env.workspace);
  const preload = path.join(env.directory, 'offline-preload.cjs');
  fs.writeFileSync(preload, '(' + installNetworkBlock.toString() + ')();\n');
  const child = spawn(process.execPath, ['--require', preload, path.join(root, 'src/main.js')], {
    cwd: env.workspace,
    env: {...process.env, NODE_OPTIONS: '', HOME: env.directory, AICODE_DATA_DIR: env.data, AICODE_WORKSPACE: env.workspace},
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const pending = new Map();
  let sequence = 0;
  let stderr = '';
  let protocolError;
  const closed = new Promise(resolve => child.once('close', (code, signal) => resolve({code, signal})));
  const rejectPending = error => {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(error); }
    pending.clear();
  };
  child.on('error', error => { protocolError = error; rejectPending(error); });
  child.on('exit', code => rejectPending(new Error('NDJSON runtime exited: ' + code + '\n' + stderr)));
  child.stdin.on('error', error => { protocolError = error; rejectPending(error); });
  child.stderr.on('data', chunk => { stderr += chunk; });
  const send = message => child.stdin.write(JSON.stringify(message) + '\n');
  const lines = readline.createInterface({input: child.stdout});
  lines.on('line', line => {
    try {
      const message = JSON.parse(line);
      if (message.method) {
        host.call(message.method, message.params || {}).then(
          result => send({jsonrpc: '2.0', id: message.id, result}),
          error => send({jsonrpc: '2.0', id: message.id, error: {code: 'OFFLINE_HOST_ERROR', message: error.message}}),
        );
        return;
      }
      const item = pending.get(message.id);
      assert.ok(item, 'unexpected NDJSON response id: ' + message.id);
      clearTimeout(item.timer);
      pending.delete(message.id);
      item.resolve(message);
    } catch (error) { protocolError = error; rejectPending(error); }
  });
  t.after(async () => {
    rejectPending(new Error('NDJSON fixture closing'));
    if (child.exitCode === null && child.signalCode === null) child.kill('SIGTERM');
    await closed;
    lines.close();
    assert.ifError(protocolError);
    assert.equal(stderr.includes('JINGJU_OFFLINE_NETWORK_ATTEMPT'), false, stderr);
  });
  const call = (method, handler, args = {}) => new Promise((resolve, reject) => {
    if (protocolError) return reject(protocolError);
    const id = 'test-' + (++sequence);
    const timer = setTimeout(() => {
      pending.delete(id);
      reject(new Error('NDJSON response timeout: ' + handler + '\n' + stderr));
    }, 10000);
    pending.set(id, {resolve, reject, timer});
    send({jsonrpc: '2.0', id, method, params: {handler, args}});
  });
  return {...env, host, call};
}

test('main.js NDJSON routes Jingju resources and tools while rejecting tool access to UI writes', {timeout: 20000}, async t => {
  const f = await runtime(t);
  const resource = await f.call('ui.invoke', 'jingju.ui.resources', {name: 'guide'});
  assert.equal(resource.jsonrpc, '2.0');
  assert.equal(resource.error, undefined);
  assert.equal(resource.result.name, 'guide');
  assert.equal(resource.result.content, fs.readFileSync(path.join(root, resourceFiles.guide), 'utf8'));
  const empty = await f.call('tool.invoke', 'jingju.tools.workflowList');
  assert.deepEqual(empty.result, {workflows: []});
  const saved = await f.call('tool.invoke', 'jingju.tools.workflowSave', {name: 'protocol-shot', workflow, prompt_approved: true});
  assert.deepEqual(saved.result, {name: 'protocol-shot', saved: true});
  assert.deepEqual((await f.call('tool.invoke', 'jingju.tools.workflowList')).result, {workflows: ['protocol-shot']});
  const state = {project: {title: 'NDJSON 离线'}, preserved: {revision: 3}};
  assert.equal((await f.call('tool.invoke', 'jingju.tools.projectSet', {state})).result.saved, true);
  assert.deepEqual((await f.call('tool.invoke', 'jingju.tools.projectGet')).result.state, state);
  assert.ok(f.host.calls.some(call => call.method === 'host.fs.write'));
  assert.ok(f.host.calls.some(call => call.method === 'host.fs.read'));
  const status = await f.call('tool.invoke', 'jingju.tools.status');
  assert.equal(status.error, undefined);
  assert.equal(status.result.config.image.hasKey, false);
  assert.ok(f.host.calls.some(call => call.method === 'host.secrets.get'));
  const callsBefore = f.host.calls.length;
  for (const [handler, args] of [
    ['jingju.ui.saveConfig', {outputDir: 'forbidden-write'}],
    ['jingju.ui.clearKey', {kind: 'image'}],
    ['jingju.ui.importConfig', {json: '{}'}],
    ['jingju.ui.listModels', {kind: 'image'}],
    ['jingju.ui.testConnection', {kind: 'comfy'}],
  ]) {
    const denied = await f.call('tool.invoke', handler, args);
    assert.equal(denied.result, undefined);
    assert.equal(denied.error.code, 'HANDLER_NOT_FOUND');
    assert.equal(denied.error.message, handler);
  }
  assert.equal(f.host.calls.length, callsBefore, 'rejected UI calls must never reach the host');
  assert.equal(fs.existsSync(path.join(f.data, 'videohub/jingju/config.json')), false);
  assert.equal((await f.call('tool.invoke', 'jingju.tools.status')).result.config.outputDir, 'jingju-media');
});
