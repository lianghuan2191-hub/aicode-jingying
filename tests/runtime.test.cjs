'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { Readable } = require('node:stream');
const { EventEmitter } = require('node:events');

const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'videohub-test-data-'));
process.env.AICODE_DATA_DIR = dataRoot;
const root = path.resolve(__dirname, '..');
const api = require('../src/main.js');
const tempRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'videohub-test-'));

test.beforeEach(t => {
  const blocked = () => { throw new Error('Runtime tests must not access the network'); };
  t.mock.method(globalThis, 'fetch', blocked);
  t.mock.method(require('node:dns').promises, 'lookup', blocked);
  t.mock.method(require('node:https'), 'request', blocked);
  t.mock.method(require('node:https'), 'get', blocked);
});

test('manifest resources exist and platform catalogue separates official and gateway adapters', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  assert.equal(manifest.id, 'lianghuan2191-hub.whale-shadow');
  assert.equal(manifest.version, require('../package.json').version);
  assert.equal(manifest.contributes.uiEntries.length, 1);
  const [entry] = manifest.contributes.uiEntries;
  assert.equal(entry.slot, 'drawer.footer');
  assert.equal(entry.page, manifest.contributes.configPage);
  assert.equal(entry.title['zh-CN'], manifest.name['zh-CN']);
  assert.equal(manifest.publisher, 'lianghuan2191-hub');
  assert.equal(manifest.icon, 'dist/icons/icon.png');
  assert.ok(fs.statSync(path.join(root, manifest.icon)).size > 100);
  assert.ok(manifest.contributes.skills.some(item => item.id === 'videohub'));
  assert.equal(manifest.contributes.tools.length, 18);
  for (const item of manifest.contributes.skills) assert.ok(fs.statSync(path.join(root, item.file)).size > 100);
  for (const item of manifest.contributes.tools) assert.equal(JSON.parse(fs.readFileSync(path.join(root, item.inputSchema), 'utf8')).type, 'object');
  assert.equal(api.PLATFORMS.length, 15);
  assert.ok(api.PLATFORMS.some(item => item.id === 'libtv' && item.api === 'libtv'));
  assert.ok(api.PLATFORMS.some(item => item.id === 'jimeng' && item.api === null));
  assert.ok(api.PLATFORMS.some(item => item.id === 'doubao' && item.api === 'doubao'));
  assert.ok(api.PLATFORMS.some(item => item.id === 'wanx' && item.api === 'wanx'));
  for (const platform of api.PLATFORMS.filter(item => ['doubao','wanx'].includes(item.id))) assert.equal(api.SESSION_HOSTS[platform.id], undefined);
});

test('legacy Jingju config, history, media and workflows copy without overwrite or source deletion', () => {
  const legacy = fs.mkdtempSync(path.join(os.tmpdir(), 'jingju-legacy-'));
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'jingju-merged-'));
  fs.writeFileSync(path.join(legacy,'config.json'),JSON.stringify({image:{activeId:'legacy'},outputDir:'old'}));
  fs.writeFileSync(path.join(legacy,'history.json'),JSON.stringify([{id:'record-1',kind:'image'}]));
  fs.writeFileSync(path.join(legacy,'record-1.media.json'),JSON.stringify({urls:['https://media.example/image.png'],base64:[]}));
  fs.mkdirSync(path.join(legacy,'workflows'));
  fs.writeFileSync(path.join(legacy,'workflows','film.json'),JSON.stringify({node:{class_type:'Test',inputs:{}}}));
  fs.writeFileSync(path.join(destination,'config.json'),JSON.stringify({kept:true}));
  const first = api.copyLegacyJingjuData(legacy,destination);
  assert.equal(first.copied,3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'config.json'),'utf8')),{kept:true});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'history.json'),'utf8')),[{id:'record-1',kind:'image'}]);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'record-1.media.json'),'utf8')),{urls:['https://media.example/image.png'],base64:[]});
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(destination,'workflows','film.json'),'utf8')),{node:{class_type:'Test',inputs:{}}});
  assert.equal(fs.existsSync(path.join(legacy,'config.json')),true);
  assert.equal(fs.existsSync(path.join(legacy,'history.json')),true);
  assert.equal(api.copyLegacyJingjuData(legacy,destination).copied,0);
  fs.rmSync(legacy,{recursive:true,force:true});
  fs.rmSync(destination,{recursive:true,force:true});
});

test('Whale Shadow declares namespaced Jingju tools and guarded runtime dispatch', () => {
  const manifest = JSON.parse(fs.readFileSync(path.join(root, 'plugin.json'), 'utf8'));
  const tools = manifest.contributes.tools;
  assert.ok(tools.some(item => item.id === 'jingju_status' && item.handler === 'jingju.tools.status'));
  assert.ok(tools.some(item => item.id === 'jingju_generate_image' && item.handler === 'jingju.tools.generateImage'));
  assert.ok(tools.every(item => item.inputSchema.startsWith('schemas/')));
  const source = fs.readFileSync(path.join(root, 'src/main.js'), 'utf8');
  assert.match(source, /key\.startsWith\('jingju\.tools\.'\)/);
  assert.match(source, /method === 'ui\.invoke'/);
});

test('MiniMax builds documented V2 text and first/last-frame requests', () => {
  const text = api.buildMinimaxRequest({prompt: 'a short film', duration: 5, aspect: '16:9', region: 'cn'});
  assert.deepEqual(text.body, {
    model: 'MiniMax-H3', content: [{type: 'text', text: 'a short film'}],
    duration: 5, resolution: '768P', ratio: '16:9', generate_audio: true
  });
  const frames = api.buildMinimaxRequest({
    prompt: 'animate the scene', duration: 8, imageUrl: 'https://images.example/first.jpg',
    lastFrameUrl: 'https://images.example/last.jpg', region: 'global'
  });
  assert.equal(frames.region, 'global');
  assert.deepEqual(frames.body.content.slice(1).map(item => item.role), ['first_frame', 'last_frame']);
  assert.equal(frames.body.ratio, 'adaptive');
  assert.throws(() => api.buildMinimaxRequest({prompt: 'bad', duration: 3}), /时长/);
  assert.throws(() => api.buildMinimaxRequest({prompt: 'bad', duration: 5, model: 'MiniMax-H3-Highspeed', region: 'cn'}), /不支持/);
  assert.throws(() => api.buildMinimaxRequest({prompt: 'bad', duration: 5, model: 'MiniMax-H3-Max', size: '1920x1080'}), /不支持 2K/);
  assert.throws(() => api.buildMinimaxRequest({prompt: 'bad', duration: 4, model: 'MiniMax-H3-Max-Turbo', region:'global'}), /时长/);
  assert.throws(() => api.buildMinimaxRequest({prompt: 'x'.repeat(7001), duration: 5}), /512|7000/);
  assert.deepEqual(api.buildZhipuRequest({prompt:'move',imageUrl:'https://img.example/a.png',size:'1920x1080'}), {model:'cogvideox-flash',prompt:'move',with_audio:false,size:'1920x1080',image_url:'https://img.example/a.png'});
  assert.throws(() => api.buildZhipuRequest({prompt:'x'.repeat(513)}), /512/);
  assert.throws(() => api.buildZhipuRequest({prompt:'move',size:'999x999'}), /尺寸/);
});

test('豆包 Seedance maps text, first/last frames and model-specific limits', () => {
  const text = api.buildDoubaoRequest({prompt:'慢速推镜', duration:8, aspect:'16:9'});
  assert.equal(text.model,'doubao-seedance-2-5-260628');
  assert.deepEqual(text.body.content,[{type:'text',text:'慢速推镜'}]);
  assert.equal(text.body.duration,8);
  assert.equal(text.body.ratio,'16:9');
  const frames = api.buildDoubaoRequest({prompt:'人物转身',duration:8,imageUrl:'https://images.example/first.png',lastFrameUrl:'https://images.example/last.png',model:'doubao-seedance-2-5-flash-261115',size:'720p'});
  assert.equal(frames.mode,'first-last-frame');
  assert.deepEqual(frames.body.content.slice(1).map(item=>item.role),['first_frame','last_frame']);
  assert.equal(frames.body.ratio,'adaptive');
  assert.throws(()=>api.buildDoubaoRequest({prompt:'x',duration:16,model:'doubao-seedance-2-0-260128'}),/4–15/);
  assert.throws(()=>api.buildDoubaoRequest({prompt:'x',duration:5,size:'1080p',model:'doubao-seedance-2-5-flash-261115'}),/不支持/);
  assert.throws(()=>api.buildDoubaoRequest({prompt:'x',duration:5,model:'unknown'}),/不受支持/);
});

test('通义万相 Wan 3.0 builds regional request bodies and validates business space', () => {
  const text = api.buildWanxRequest({prompt:'城市夜景',duration:7,aspect:'16:9',model:'wan3.0-video'});
  assert.equal(text.body.input.prompt,'城市夜景');
  assert.deepEqual(text.body.parameters,{resolution:'720P',ratio:'16:9',duration:7,prompt_extend:true});
  const frames = api.buildWanxRequest({prompt:'由晨光变日落',duration:9,imageUrl:'https://images.example/a.png',lastFrameUrl:'https://images.example/b.png',withAudio:false,size:'480P',model:'wan3.0-video-prime'});
  assert.deepEqual(frames.body.input.media,[{type:'first_frame',url:'https://images.example/a.png'},{type:'last_frame',url:'https://images.example/b.png'}]);
  assert.equal(frames.body.parameters.audio,false);
  assert.equal(frames.mode,'first-last-frame');
  assert.throws(()=>api.wanxWorkspaceId(''),/业务空间 ID/);
  assert.throws(()=>api.wanxWorkspaceId('bad/id'),/业务空间 ID/);
  assert.throws(()=>api.buildWanxRequest({prompt:'x',duration:31}),/2–30/);
});

test('Doubao and Wanx create and poll retain the official task IDs and provider routes', async t => {
  await prepareTaskTests();
  const bodies = [];
  let responseBody;
  const fetch = t.mock.method(globalThis,'fetch',async (url, options={}) => {
    bodies.push({url:String(url), options});
    return new Response(JSON.stringify(responseBody), {status:200, headers:{'content-type':'application/json'}});
  });
  responseBody = {id:'cgt_2026-01.2'};
  const doubao = await api.handlers['tools.generate']({platform:'doubao',prompt:'camera push',duration:5,model:'doubao-seedance-2-5-260628',episode_id:'E01',scene_id:'S02',shot_id:'SH03'});
  assert.equal(doubao.taskId,'cgt_2026-01.2');
  assert.deepEqual([doubao.episode_id,doubao.scene_id,doubao.shot_id],['E01','S02','SH03']);
  const doubaoTask=JSON.parse(fs.readFileSync(path.join(dataRoot,'videohub','tasks.json'),'utf8'))['doubao:cgt_2026-01.2'];
  assert.equal(doubaoTask.episode_id,'E01');
  assert.equal(doubaoTask.scene_id,'S02');
  assert.equal(doubaoTask.shot_id,'SH03');
  assert.equal(doubaoTask.prompt,'camera push');
  assert.equal(doubaoTask.mode,'text-to-video');
  assert.equal(bodies[0].url,'https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks');
  assert.equal(JSON.parse(bodies[0].options.body).model,'doubao-seedance-2-5-260628');
  assert.equal(JSON.stringify(JSON.parse(bodies[0].options.body)).includes('episode_id'),false);
  assert.equal(JSON.stringify(JSON.parse(bodies[0].options.body)).includes('SH03'),false);
  responseBody = {id:'cgt_2026-01.2',status:'running'};
  api.saveTask(doubao.taskId,{platform:'doubao',taskId:doubao.taskId,status:'PROCESSING',createdAt:Date.now(),model:doubao.model});
  assert.equal((await api.handlers['tools.poll']({platform:'doubao',taskId:doubao.taskId,waitSeconds:0})).status,'PROCESSING');
  assert.match(bodies[1].url,/\/contents\/generations\/tasks\/cgt_2026-01\.2$/);

  responseBody = {output:{task_id:'wan-task-1'}};
  const wanx = await api.handlers['tools.generate']({platform:'wanx',prompt:'slow pan',duration:6,region:'cn-beijing',workspaceId:'fakeworkspace',model:'wan3.0-video'});
  assert.equal(wanx.taskId,'wan-task-1');
  assert.equal(bodies[2].url,'https://fakeworkspace.cn-beijing.maas.aliyuncs.com/api/v1/services/aigc/video-generation/video-synthesis');
  assert.equal(bodies[2].options.headers['X-DashScope-Async'],'enable');
  responseBody = {output:{task_id:'wan-task-1',task_status:'RUNNING'}};
  assert.equal((await api.handlers['tools.poll']({platform:'wanx',taskId:'wan-task-1',waitSeconds:0})).status,'PROCESSING');
  assert.equal(bodies[3].url,'https://fakeworkspace.cn-beijing.maas.aliyuncs.com/api/v1/tasks/wan-task-1');
  assert.equal(fetch.mock.callCount(),4);
});

test('Vidu routes text, image and start/end requests to their matching API endpoint', () => {
  const text = api.buildViduRequest({prompt: 'a city at dawn', duration: 5, aspect: '16:9'});
  assert.equal(text.endpoint, 'text2video');
  assert.equal(text.body.aspect_ratio, '16:9');
  assert.equal(text.body.model, 'viduq3-turbo');
  const image = api.buildViduRequest({prompt: 'animate', imageUrl: 'https://images.example/start.png', region:'global'});
  assert.equal(image.endpoint, 'img2video');
  assert.equal(image.region, 'global');
  assert.deepEqual(image.body.images, ['https://images.example/start.png']);
  const frames = api.buildViduRequest({prompt: 'transition', imageUrl: 'https://images.example/a.jpg', lastFrameUrl: 'https://images.example/b.jpg', duration: 8, model: 'viduq3-pro'});
  assert.equal(frames.endpoint, 'start-end2video');
  assert.deepEqual(frames.body.images, ['https://images.example/a.jpg', 'https://images.example/b.jpg']);
  assert.throws(() => api.buildViduRequest({prompt: 'bad', duration: 17}), /时长/);
  assert.throws(() => api.buildViduRequest({prompt: 'bad', model: 'unknown'}), /模型/);
});

test('RunningHub maps text and first/last frames to distinct Seedance endpoints', () => {
  const text = api.buildRunninghubRequest({prompt: 'move slowly', duration: 5, aspect: '16:9'}, 'runninghub-cn');
  assert.equal(text.endpoint, 'bytedance/seedance-2.0-global/text-to-video');
  assert.equal(text.body.duration, '5');
  const frames = api.buildRunninghubRequest({prompt: 'move slowly', duration: 5, imageUrl: 'https://images.example/first.png', lastFrameUrl: 'https://images.example/last.png'}, 'runninghub-ai');
  assert.equal(frames.endpoint, 'bytedance/seedance-2.0-global/image-to-video');
  assert.equal(frames.body.firstFrameUrl, 'https://images.example/first.png');
  assert.equal(frames.body.lastFrameUrl, 'https://images.example/last.png');
  assert.equal(frames.body.ratio, 'adaptive');
  assert.throws(() => api.buildRunninghubRequest({prompt: 'bad', duration: 3}, 'runninghub-cn'), /时长/);
});

test('session credentials are restricted to exact registered HTTPS hosts', () => {
  const cases = [
    ['https://www.liblib.tv/api/task', 'libtv', true],
    ['https://api2.liblib.art/api/task', 'libtv', true],
    ['https://www.liblib.tv.attacker.example/api', 'libtv', false],
    ['https://evil.example/api', 'libtv', false],
    ['http://www.liblib.tv/api', 'libtv', false],
    ['https://www.liblib.tv:8443/api', 'libtv', false],
    ['https://user@www.liblib.tv/api', 'libtv', false],
    ['https://127.0.0.1/api', 'libtv', false],
    ['https://open.bigmodel.cn/api', 'zhipu', true],
    ['https://open.bigmodel.cn.evil.test/api', 'zhipu', false],
    ['https://platform.vidu.cn/account', 'vidu', true],
    ['https://platform.vidu.cn.evil.test/account', 'vidu', false],
    ['not a url', 'libtv', false]
  ];
  for (const [url, platform, expected] of cases) assert.equal(api.isAllowedSessionUrl(url, platform), expected, url);
});

test('session HTTP pins public DNS results and never follows redirects with credentials', async () => {
  const originalLookup = require('node:dns').promises.lookup;
  const dns = require('node:dns').promises;
  const seen = [];
  let dnsAddress = '8.8.8.8';
  dns.lookup = async hostname => {
    seen.push({type:'dns',hostname});
    return [{address:dnsAddress,family:4}];
  };
  const requests = [];
  function requestImpl(url, options, callback) {
    const req = new EventEmitter();
    req.write = body => { req.body = body; };
    req.end = () => {
      requests.push({url:String(url),options,body:req.body});
      options.lookup(url.hostname, {}, (error, address) => {
        if (error) { req.emit('error',error); return; }
        const response = Readable.from([Buffer.from('{"ok":false}')]);
        response.statusCode = 302;
        response.headers = {location:'https://evil.example/steal'};
        callback(response);
      });
    };
    req.destroy = error => { if (error) req.emit('error',error); };
    return req;
  }
  try {
    const result = await api.sessionHttpRequest('https://www.liblib.tv/api/task', 'libtv', {
      method:'POST', headers:{Cookie:'fake-cookie'}, body:{task:'example'}, timeout:1000
    }, requestImpl);
    assert.equal(result.status,302);
    assert.equal(requests.length,1);
    assert.equal(requests[0].options.headers.Cookie,'fake-cookie');
    assert.equal(seen[0].hostname,'www.liblib.tv');
    await assert.rejects(api.sessionHttpRequest('https://evil.example/steal','libtv',{method:'GET',headers:{Cookie:'fake-cookie'},timeout:1000},requestImpl),/登记的精确 HTTPS 主机/);
    assert.equal(requests.length,1);
    dnsAddress = '127.0.0.1';
    await assert.rejects(api.sessionHttpRequest('https://www.liblib.tv/api/task','libtv',{method:'POST',headers:{Cookie:'fake-cookie'},body:{task:'example'},timeout:1000},requestImpl),/非公网地址/);
    assert.equal(requests.length,1);
    const headers = {};
    api.setHeader(headers,'X-Test','one');
    api.setHeader(headers,'x-test','two');
    assert.deepEqual(headers,{'x-test':'two'});
    const injectedValue = 'bad' + String.fromCharCode(13, 10) + 'Injected: yes';
    assert.throws(() => api.setHeader(headers,'X-Test',injectedValue),/请求头无效/);
  } finally { dns.lookup = originalLookup; }
});

test('session replay results redact secret fields and literal credentials', () => {
  assert.deepEqual(api.sanitizeProviderResponse({name:'me',token:'very-secret-token',profile:{cookie:'session-cookie',title:'hello very-secret-token'}},0,['very-secret-token','raw-cookie']), {
    name:'me',token:'[redacted]',profile:{cookie:'[redacted]',title:'hello [redacted]'}
  });
  assert.equal(api.redactCredentialText('response: bearer very-secret-token',['very-secret-token']),'response: bearer [redacted]');
});

test('public address policy rejects local and reserved address ranges', () => {
  for (const address of ['0.0.0.0', '10.2.3.4', '100.64.0.1', '127.0.0.1', '169.254.169.254', '172.16.0.1', '192.168.1.1', '198.18.0.1', '::1', '::ffff:127.0.0.1', 'fc00::1', 'fd12::1', 'fe80::1', 'ff02::1', '2001:db8::1']) {
    assert.equal(api.isPublicAddress(address), false, address);
  }
  for (const address of ['8.8.8.8', '1.1.1.1', '2606:4700:4700::1111', '::ffff:8.8.8.8', '::ffff:0808:0808']) assert.equal(api.isPublicAddress(address), true, address);
  assert.throws(() => api.validateTaskId('../etc/passwd'), /任务 ID/);
  assert.equal(api.validateTaskId('task-123_A'), 'task-123_A');
});

test('download processor bounds size, checks MP4/WebM signatures and removes failed partial files', async () => {
  const mp4 = Buffer.alloc(16);
  mp4.write('ftyp', 4, 'ascii');
  const response = Readable.from([mp4]);
  response.statusCode = 200;
  response.headers = {'content-type': 'video/mp4', 'content-length': String(mp4.length)};
  const saved = await api.saveVideoResponse(response, path.join(tempRoot, 'clip'));
  assert.equal(saved.path, path.join(tempRoot, 'clip.mp4'));
  assert.equal(fs.readFileSync(saved.path).length, mp4.length);
  assert.equal(fs.statSync(saved.path).mode & 0o777, 0o600);

  const webm = Readable.from([Buffer.from([0x1a, 0x45, 0xdf, 0xa3, 0x93, 0x42])]);
  webm.statusCode = 200;
  webm.headers = {'content-type': 'video/webm'};
  assert.equal((await api.saveVideoResponse(webm, path.join(tempRoot, 'clip-webm'))).path, path.join(tempRoot, 'clip-webm.webm'));

  const invalid = Readable.from([Buffer.from('<html>not a video</html>')]);
  invalid.statusCode = 200;
  invalid.headers = {'content-type': 'video/mp4'};
  await assert.rejects(api.saveVideoResponse(invalid, path.join(tempRoot, 'bad')), /有效的 MP4\/WebM/);

  const tooLarge = Readable.from([mp4]);
  tooLarge.statusCode = 200;
  tooLarge.headers = {'content-type': 'video/mp4', 'content-length': String(mp4.length)};
  await assert.rejects(api.saveVideoResponse(tooLarge, path.join(tempRoot, 'large'), 8), /超过/);
  assert.deepEqual(fs.readdirSync(tempRoot).sort(), ['clip-webm.webm', 'clip.mp4']);
});

test('credential migration verifies encrypted secret round-trip before removing plaintext', async () => {
  api.resetCredentialCache();
  const settingsPath = path.join(dataRoot, 'videohub', 'settings.json');
  fs.mkdirSync(path.dirname(settingsPath), {recursive: true});
  fs.writeFileSync(settingsPath, JSON.stringify({
    keys: { test: 'fake-api-key-for-unit-test' },
    sessions: { libtv: JSON.stringify({cookie: 'fake-cookie-for-unit-test'}) },
    serverNode: 'cn', lastPlatform: 'vidu'
  }));
  const secrets = new Map();
  const calls = [];
  const migrated = await api.ensureCredentialVault(async (method, args) => {
    calls.push(method);
    if (method === 'host.secrets.get') return {value: secrets.get(args.key) || ''};
    if (method === 'host.secrets.set') { secrets.set(args.key, args.value); return {}; }
    throw new Error('Unexpected host call: ' + method);
  });
  assert.equal(migrated.keys.test, 'fake-api-key-for-unit-test');
  assert.equal(JSON.parse(migrated.sessions.libtv).cookie, 'fake-cookie-for-unit-test');
  const remaining = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(Object.hasOwn(remaining, 'keys'), false);
  assert.equal(Object.hasOwn(remaining, 'sessions'), false);
  assert.equal(remaining.lastPlatform, 'vidu');
  assert.deepEqual(calls, ['host.secrets.get', 'host.secrets.set', 'host.secrets.get']);
});

test('migration preserves legacy plaintext if host secret write or verification fails', async () => {
  api.resetCredentialCache();
  const settingsPath = path.join(dataRoot, 'videohub', 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({keys:{test:'fake-key'}, sessions:{}}));
  api.resetCredentialCache();
  await assert.rejects(api.ensureCredentialVault(async method => {
    if (method === 'host.secrets.get') return {value: ''};
    if (method === 'host.secrets.set') throw new Error('simulated secret store failure');
  }), /simulated secret store failure/);
  const remaining = JSON.parse(fs.readFileSync(settingsPath, 'utf8'));
  assert.equal(remaining.keys.test, 'fake-key');
});

test('LibTV and other generation integrations route polling through the matching adapter', () => {
  for (const [platform, adapter] of [['libtv', 'libtv'], ['agnes', 'agnes'], ['minimax', 'minimax'], ['zhipu', 'zhipu'], ['vidu', 'vidu'], ['runninghub-cn', 'runninghub'], ['runninghub-ai', 'runninghub']]) {
    assert.equal(api.pollingAdapterFor(platform), adapter);
  }
  assert.throws(() => api.pollingAdapterFor('jimeng'), /不支持/);
});

test('local, private and non-HTTPS image URLs are rejected without a request', async () => {
  await assert.rejects(api.resolvePublicHttpsUrl('http://8.8.8.8/image.png'), /HTTPS/);
  await assert.rejects(api.resolvePublicHttpsUrl('https://127.0.0.1/image.png'), /HTTPS/);
  await assert.rejects(api.resolvePublicHttpsUrl('https://localhost/image.png'), /HTTPS/);
});

test('configured state reflects the required credential and session controls stay available', async () => {
  api.resetCredentialCache();
  const settingsPath = path.join(dataRoot, 'videohub', 'settings.json');
  fs.writeFileSync(settingsPath, JSON.stringify({serverNode:'cn', viduRegion:'cn'}));
  const stored = JSON.stringify({keys:{zhipu:'fake-zhipu-key'}, sessions:{minimax:'session-cookie',libtv:'lib-cookie'}});
  await api.ensureCredentialVault(async () => ({value:stored}));
  const listed = await api.handlers['tools.platforms']();
  const zhipu = listed.platforms.find(item => item.id === 'zhipu');
  assert.equal(zhipu.configured,true);
  assert.equal(zhipu.supportsSession,true);
  assert.equal(listed.platforms.find(item => item.id === 'minimax').configured,false);
  assert.equal(listed.platforms.find(item => item.id === 'libtv').configured,true);
  const filtered = await api.handlers['tools.platforms']({onlyConfigured:true});
  assert.deepEqual(filtered.platforms.map(item => item.id),['zhipu','libtv']);
  const agnes = listed.platforms.find(item => item.id === 'agnes');
  assert.ok(agnes.capabilities.modes.includes('first-last-frame'));
  assert.equal(agnes.capabilities.audioControl,false);
});

test('selected Vidu and RunningHub resolution is preserved and invalid models are rejected', () => {
  assert.equal(api.buildViduRequest({prompt:'move',size:'540p'}).body.resolution,'540p');
  assert.equal(api.buildRunninghubRequest({prompt:'move',size:'480p'},'runninghub-cn').body.resolution,'480p');
  assert.throws(() => api.buildViduRequest({prompt:'move',size:'bad'}),/分辨率/);
  assert.throws(() => api.buildRunninghubRequest({prompt:'move',size:'bad'},'runninghub-cn'),/分辨率/);
  assert.throws(() => api.buildRunninghubRequest({prompt:'move',model:'unknown'},'runninghub-cn'),/模型/);
  assert.throws(() => api.buildZhipuRequest({prompt:'move',model:'unknown'}),/模型/);
});

test('Agnes extracts nested completion URLs and never treats failed or running previews as finished', () => {
  assert.deepEqual(api.normalizeAgnesTask({data:{status:'completed',metadata:{url:'https://media.example/clip.mp4'}}}),{status:'SUCCESS',url:'https://media.example/clip.mp4'});
  assert.deepEqual(api.normalizeAgnesTask({status:'completed',metadata:{url:'https://media.example/top.mp4'}}),{status:'SUCCESS',url:'https://media.example/top.mp4'});
  assert.deepEqual(api.normalizeAgnesTask({status:'completed',output:['https://media.example/list.mp4']}),{status:'SUCCESS',url:'https://media.example/list.mp4'});
  assert.equal(api.normalizeAgnesTask({status:'failed',url:'https://media.example/preview.mp4'}).status,'FAIL');
  assert.deepEqual(api.normalizeAgnesTask({data:{status:'in_progress',progress:0.42,url:'https://media.example/preview.mp4'}}),{status:'PROCESSING',message:'in_progress',progress:42});
  assert.throws(() => api.normalizeAgnesTask({status:'completed'}),/视频地址/);
});

async function prepareTaskTests() {
  api.resetCredentialCache();
  fs.mkdirSync(path.join(dataRoot,'videohub'),{recursive:true});
  fs.writeFileSync(path.join(dataRoot,'videohub','settings.json'),JSON.stringify({serverNode:'cn',viduRegion:'cn',wanxWorkspaceId:'fakeworkspace',wanxRegion:'cn-beijing'}));
  const keys = Object.fromEntries(['zhipu','minimax','vidu','runninghub-cn','runninghub-ai','agnes','doubao','wanx'].map(id => [id,`fake-${id}-key`]));
  const stored = JSON.stringify({keys,sessions:{libtv:'usertoken=fake-libtv-token'}});
  await api.ensureCredentialVault(async () => ({value:stored}));
  fs.writeFileSync(path.join(dataRoot,'videohub','tasks.json'),'{}');
}

function recordedTask(taskId, info = {}) {
  api.saveTask(taskId,{platform:'zhipu',taskId,status:'PROCESSING',createdAt:Date.now(),...info});
}

function stubVideoDownload(t, contents) {
  const https = require('node:https');
  t.mock.method(require('node:dns').promises,'lookup',async () => [{address:'8.8.8.8',family:4}]);
  return t.mock.method(https,'get',(url,options,callback) => {
    const req = new EventEmitter();
    req.destroy = error => req.emit('error',error);
    process.nextTick(() => {
      const body = contents();
      const response = Readable.from([body]);
      response.statusCode = 200;
      response.headers = {'content-type':'video/mp4','content-length':String(body.length)};
      callback(response);
    });
    return req;
  });
}

function videoBytes() {
  const bytes = Buffer.alloc(16);
  bytes.write('ftyp',4,'ascii');
  return bytes;
}

test('zero-wait polling checks once, records progress and makes transient errors retryable', async t => {
  await prepareTaskTests();
  api.saveTask('progress',{platform:'agnes',taskId:'progress',status:'PROCESSING',createdAt:Date.now()});
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({data:{status:'in_progress',progress:0.25}}),{status:200}));
  const processing = await api.handlers['tools.poll']({platform:'agnes',taskId:'progress',waitSeconds:0});
  assert.equal(processing.status,'PROCESSING');
  assert.equal(processing.progress,25);
  assert.equal(fetch.mock.callCount(),1);
  recordedTask('network');
  fetch.mock.mockImplementation(async () => { throw new Error('temporary disconnect fake-zhipu-key'); });
  const error = await api.handlers['tools.poll']({platform:'zhipu',taskId:'network',waitSeconds:0});
  assert.equal(error.status,'POLL_ERROR');
  assert.equal(error.retryable,true);
  assert.equal(error.message.includes('fake-zhipu-key'),false);
  fetch.mock.mockImplementation(async () => new Response(JSON.stringify({task_status:'PROCESSING'}),{status:200}));
  assert.equal((await api.handlers['tools.poll']({platform:'zhipu',taskId:'network',waitSeconds:0})).status,'PROCESSING');
  fetch.mock.mockImplementation(async () => new Response('busy',{status:503}));
  assert.equal((await api.handlers['tools.poll']({platform:'zhipu',taskId:'network',waitSeconds:0})).status,'POLL_ERROR');
});

test('download errors preserve the finished task and repeated polls reuse the completed local file', async t => {
  await prepareTaskTests();
  recordedTask('download');
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({task_status:'SUCCESS',video_result:[{url:'https://media.example/final.mp4'}]}),{status:200}));
  let valid = false;
  const download = stubVideoDownload(t,() => valid ? videoBytes() : Buffer.from('<html>not a video</html>'));
  const first = await api.handlers['tools.poll']({platform:'zhipu',taskId:'download',waitSeconds:0});
  assert.equal(first.status,'DOWNLOAD_ERROR');
  assert.equal(first.retryable,true);
  const record = JSON.parse(fs.readFileSync(path.join(dataRoot,'videohub','tasks.json'),'utf8'))['zhipu:download'];
  assert.equal(record.url,'https://media.example/final.mp4');
  valid = true;
  const success = await api.handlers['tools.poll']({platform:'zhipu',taskId:'download',waitSeconds:0});
  assert.equal(success.status,'SUCCESS');
  assert.deepEqual(success.files,[success.path]);
  assert.equal(fs.statSync(success.path).size,16);
  api.resetCredentialCache();
  fetch.mock.mockImplementation(async () => { throw new Error('must not contact provider for cached file'); });
  const cached = await api.handlers['tools.poll']({platform:'zhipu',taskId:'download',waitSeconds:0});
  assert.equal(cached.cached,true);
  assert.equal(cached.path,success.path);
  assert.equal(download.mock.callCount(),2);
  assert.equal(fetch.mock.callCount(),2);
});

test('simultaneous queries for one task share the request and download', async t => {
  await prepareTaskTests();
  recordedTask('parallel');
  const fetch = t.mock.method(globalThis,'fetch',async () => {
    await new Promise(resolve => setImmediate(resolve));
    return new Response(JSON.stringify({task_status:'SUCCESS',video_result:[{url:'https://media.example/parallel.mp4'}]}),{status:200});
  });
  const download = stubVideoDownload(t,videoBytes);
  const results = await Promise.all([
    api.handlers['tools.poll']({platform:'zhipu',taskId:'parallel',waitSeconds:0}),
    api.handlers['tools.poll']({platform:'zhipu',taskId:'parallel',waitSeconds:0}),
  ]);
  assert.equal(results[0].status,'SUCCESS');
  assert.deepEqual(results[0],results[1]);
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(download.mock.callCount(),1);
});

test('corrupt task storage prevents a paid create request and active history is retained', async t => {
  await prepareTaskTests();
  const file = path.join(dataRoot,'videohub','tasks.json');
  fs.writeFileSync(file,'{broken task table');
  const fetch = t.mock.method(globalThis,'fetch',async () => { throw new Error('must not submit'); });
  await assert.rejects(api.handlers['tools.generate']({platform:'zhipu',prompt:'move'}),/tasks.json 无法解析/);
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(fs.readFileSync(file,'utf8'),'{broken task table');
  const invalidRecords = {'zhipu:broken':null};
  for (let i=0;i<200;i++) invalidRecords['zhipu:old'+i] = {platform:'zhipu',taskId:'old'+i,status:'FAIL',createdAt:i};
  const invalidContent = JSON.stringify(invalidRecords);
  fs.writeFileSync(file,invalidContent);
  await assert.rejects(api.handlers['tools.generate']({platform:'zhipu',prompt:'move'}),/tasks.json 结构无效/);
  assert.equal(fetch.mock.callCount(),0);
  assert.equal(fs.readFileSync(file,'utf8'),invalidContent);
  const records = {'zhipu:active':{platform:'zhipu',taskId:'active',status:'PROCESSING',createdAt:1}};
  for (let i=0;i<200;i++) records['zhipu:done'+i] = {platform:'zhipu',taskId:'done'+i,status:'FAIL',createdAt:i+2};
  fs.writeFileSync(file,JSON.stringify(records));
  recordedTask('latest');
  const remaining = JSON.parse(fs.readFileSync(file,'utf8'));
  assert.equal(Object.keys(remaining).length,200);
  assert.equal(remaining['zhipu:active'].status,'PROCESSING');
  assert.equal(remaining['zhipu:latest'].status,'PROCESSING');
  assert.ok(!remaining['zhipu:done0']);
  const state = await api.handlers['ui.state']();
  assert.equal(state.tasks[0].taskId,'latest');
  assert.equal(state.tasks[1].taskId,'active');
});

test('a truncated video stream is discarded instead of reporting a completed file', async () => {
  const response = Readable.from([videoBytes()]);
  response.statusCode = 200;
  response.headers = {'content-type':'video/mp4','content-length':'32'};
  const destination = path.join(tempRoot,'truncated');
  await assert.rejects(api.saveVideoResponse(response,destination),/下载不完整/);
  assert.equal(fs.existsSync(destination+'.mp4'),false);
  assert.equal(fs.readdirSync(tempRoot).some(name => name.startsWith('truncated')),false);
});

test('manual session input rejects malformed JSON, empty credentials and multiline headers', async () => {
  await prepareTaskTests();
  for (const session of ['{broken','{}','{"headers":{}}','{"token":123}','{"cookie":"one\\ntwo"}','{"headers":{"X-Test":"one\\ntwo"}}']) {
    await assert.rejects(api.handlers['ui.setSession']({platform:'libtv',session}),/JSON|字符串|请求头|非空/);
  }
});

test('NDJSON runtime saves and clears sessions through encrypted host calls and reuses cached media', async t => {
  const {spawn} = require('node:child_process');
  const readline = require('node:readline');
  const processData = fs.mkdtempSync(path.join(os.tmpdir(),'videohub-protocol-'));
  const child = spawn(process.execPath,[path.join(root,'src/main.js')],{env:{...process.env,AICODE_DATA_DIR:processData},stdio:['pipe','pipe','pipe']});
  const pending = new Map();
  let stored = JSON.stringify({keys:{zhipu:'offline-protocol-key'},sessions:{}});
  let requestId = 1;
  const send = message => child.stdin.write(JSON.stringify(message)+'\n');
  readline.createInterface({input:child.stdout}).on('line',line => {
    const message = JSON.parse(line);
    if (message.method === 'host.secrets.get') return send({jsonrpc:'2.0',id:message.id,result:{value:stored}});
    if (message.method === 'host.secrets.set') {
      stored = message.params.value;
      return send({jsonrpc:'2.0',id:message.id,result:{}});
    }
    const item = pending.get(message.id);
    if (item) {
      clearTimeout(item.timer);
      pending.delete(message.id);
      if (message.error) item.reject(new Error(message.error.message));
      else item.resolve(message.result);
    }
  });
  child.stderr.resume();
  t.after(() => child.kill());
  const call = (handler,args={},method='ui.invoke') => new Promise((resolve,reject) => {
    const id = requestId++;
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('NDJSON test response timed out')); },10000);
    pending.set(id,{resolve,reject,timer});
    send({jsonrpc:'2.0',id,method,params:{handler,args}});
  });
  const initial = await call('ui.state');
  assert.equal(initial.platforms.find(item => item.id==='zhipu').configured,true);
  await call('ui.setSession',{platform:'libtv',session:'usertoken=offline-lib-token; theme=dark'});
  assert.equal(JSON.parse(JSON.parse(stored).sessions.libtv).token,'offline-lib-token');
  assert.equal((await call('ui.state')).platforms.find(item => item.id==='libtv').configured,true);
  await call('ui.setSession',{platform:'libtv',session:'{"token":"offline-json-token"}'});
  assert.equal(JSON.parse(JSON.parse(stored).sessions.libtv).token,'offline-json-token');
  await call('ui.setSession',{platform:'libtv',session:''});
  assert.equal(Object.hasOwn(JSON.parse(stored).sessions,'libtv'),false);
  const settings = fs.readFileSync(path.join(processData,'videohub','settings.json'),'utf8');
  assert.equal(settings.includes('offline-'),false);
  const mediaPath = path.join(processData,'cached.mp4');
  fs.writeFileSync(mediaPath,videoBytes());
  fs.writeFileSync(path.join(processData,'videohub','tasks.json'),JSON.stringify({'zhipu:cached':{platform:'zhipu',taskId:'cached',status:'SUCCESS',path:mediaPath,bytes:16}}));
  const cached = await call('tools.poll',{platform:'zhipu',taskId:'cached',waitSeconds:0},'tool.invoke');
  assert.equal(cached.cached,true);
  assert.deepEqual(cached.files,[mediaPath]);
});

test('connection checks reject balance, authentication, rate and server errors for every API adapter', async t => {
  await prepareTaskTests();
  let payload;
  let httpStatus;
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(payload),{status:httpStatus}));
  const cases = [
    [402,{error:{type:'insufficient_balance_error',message:'insufficient balance (1008)'}},'INSUFFICIENT_BALANCE',/余额/],
    [200,{base_resp:{status_code:1008,status_msg:'insufficient balance'}},'INSUFFICIENT_BALANCE',/余额/],
    [401,{error:{message:'unauthorized'}},'AUTHENTICATION_FAILED',/API Key/],
    [403,{error:{message:'permission denied'}},'PERMISSION_DENIED',/权限/],
    [429,{error:{message:'rate limit'}},'RATE_LIMITED',/限制/],
    [503,{message:'service unavailable'},'SERVICE_UNAVAILABLE',/暂时不可用/],
  ];
  for (const platform of ['zhipu','minimax','vidu','runninghub-cn','runninghub-ai','agnes']) {
    for (const [status,body,reason,expected] of cases) {
      payload = body;
      httpStatus = status;
      const result = await api.handlers['ui.testKey']({platform});
      assert.equal(result.ok,false,platform);
      assert.equal(result.status,'FAILED',platform);
      assert.equal(result.reason,reason,platform);
      assert.equal(result.httpStatus,status);
      assert.match(result.message,expected);
    }
  }
  assert.equal(fetch.mock.callCount(),36);
});

test('query probes remain unverified while authenticated model lists do not promise generation credit', async t => {
  await prepareTaskTests();
  let status = 404;
  let payload = {message:'task not found'};
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(payload),{status}));
  for (const platform of ['minimax','vidu','runninghub-cn']) {
    const missing = await api.handlers['ui.testKey']({platform});
    assert.equal(missing.ok,null);
    assert.equal(missing.status,'UNVERIFIED');
    assert.match(missing.message,/未验证/);
    status = 200;
    payload = {code:0};
    assert.equal((await api.handlers['ui.testKey']({platform})).status,'UNVERIFIED');
    status = 404;
    payload = {message:'task not found'};
  }
  status = 200;
  payload = {data:[{id:'cogvideox-flash'}]};
  const models = await api.handlers['ui.testKey']({platform:'zhipu'});
  assert.equal(models.ok,true);
  assert.equal(models.status,'AUTHENTICATED');
  assert.match(models.message,/生成额度仍未验证/);
  payload = {data:'unexpected html wrapper'};
  assert.equal((await api.handlers['ui.testKey']({platform:'agnes'})).ok,null);
  payload = {code:'1602',msg:'invalid key'};
  assert.equal((await api.handlers['ui.testKey']({platform:'runninghub-cn'})).reason,'AUTHENTICATION_FAILED');
  assert.equal(fetch.mock.callCount(),9);
});

test('create failures explain HTTP 402 and the selected API region without retries or saved tasks', async t => {
  await prepareTaskTests();
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({
    error:{type:'insufficient_balance_error',message:'insufficient balance (1008) fake-minimax-key'},
  }),{status:402}));
  await assert.rejects(api.handlers['tools.generate']({platform:'minimax',region:'global',prompt:'offline scene'}),error => {
    assert.equal(error.code,'INSUFFICIENT_BALANCE');
    assert.match(error.message,/MiniMax H3（国际区）/);
    assert.match(error.message,/余额/);
    assert.match(error.message,/HTTP 402/);
    assert.match(error.message,/1008/);
    assert.equal(error.message.includes('fake-minimax-key'),false);
    return true;
  });
  assert.equal(fetch.mock.callCount(),1);
  assert.equal(fetch.mock.calls[0].arguments[0],'https://api.minimax.io/v2/video_generation');
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataRoot,'videohub','tasks.json'),'utf8')),{});
});

test('HTTP 200 business failures cannot create tasks even if an ID is also returned', async t => {
  await prepareTaskTests();
  let payload;
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(payload),{status:200}));
  for (const [platform,body] of [
    ['minimax',{task_id:'unexpected-id',base_resp:{status_code:1008,status_msg:'insufficient balance'}}],
    ['runninghub-cn',{taskId:'unexpected-id',code:1602,msg:'API Key invalid'}],
    ['vidu',{task_id:'unexpected-id',err_code:'insufficient_balance',message:'insufficient balance'}],
  ]) {
    payload = body;
    await assert.rejects(api.handlers['tools.generate']({platform,prompt:'offline scene'}));
  }
  assert.equal(fetch.mock.callCount(),3);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataRoot,'videohub','tasks.json'),'utf8')),{});
});

test('provider codes and types cannot echo saved credentials through checks or creation errors', async t => {
  await prepareTaskTests();
  let error;
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({error}),{status:400}));
  for (const field of ['code','type']) {
    error = {[field]:'invalid fake-minimax-key',message:'rejected fake-minimax-key'};
    const result = await api.handlers['ui.testKey']({platform:'minimax'});
    assert.equal(JSON.stringify(result).includes('fake-minimax-key'),false);
    assert.match(result.providerCode,/redacted/);
    await assert.rejects(api.handlers['tools.generate']({platform:'minimax',prompt:'offline scene'}),failure => {
      assert.equal(failure.message.includes('fake-minimax-key'),false);
      assert.match(failure.message,/redacted/);
      return true;
    });
  }
});

function stubSessionHttp(t, payload, status = () => 200) {
  t.mock.method(require('node:dns').promises, 'lookup', async () => [{address:'8.8.8.8',family:4}]);
  return t.mock.method(require('node:https'), 'request', (url, options, callback) => {
    const request = new EventEmitter();
    request.write = body => { request.body = body; };
    request.destroy = error => { if (error) request.emit('error', error); };
    request.end = () => process.nextTick(() => {
      options.lookup(url.hostname, {}, error => {
        if (error) { request.emit('error', error); return; }
        const response = Readable.from([Buffer.from(JSON.stringify(payload()))]);
        response.statusCode = status();
        response.headers = {};
        callback(response);
      });
    });
    return request;
  });
}

test('generation routes each configured platform to its own host without MiniMax fallback', async t => {
  await prepareTaskTests();
  const fetch = t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({error:{message:'insufficient balance'}}),{status:402}));
  const cases = [
    ['zhipu',undefined,'https://open.bigmodel.cn/api/paas/v4/videos/generations'],
    ['minimax','cn','https://api.minimax.cn/v2/video_generation'],
    ['minimax','global','https://api.minimax.io/v2/video_generation'],
    ['vidu','cn','https://api.vidu.cn/ent/v2/text2video'],
    ['vidu','global','https://api.vidu.com/ent/v2/text2video'],
    ['runninghub-cn',undefined,'https://www.runninghub.cn/openapi/v2/bytedance/seedance-2.0-global/text-to-video'],
    ['runninghub-ai',undefined,'https://www.runninghub.ai/openapi/v2/bytedance/seedance-2.0-global/text-to-video'],
    ['agnes',undefined,'https://apihub.agnes-ai.com/v1/videos'],
  ];
  for (const [platform,region,url] of cases) {
    const before = fetch.mock.callCount();
    await assert.rejects(api.handlers['tools.generate']({platform,region,prompt:'offline scene'}),/余额/);
    assert.equal(fetch.mock.callCount(),before+1);
    const [actual,options] = fetch.mock.calls.at(-1).arguments;
    assert.equal(actual,url);
    assert.equal(options.method,'POST');
  }
});

test('every polling adapter rejects HTTP200 API errors and malformed success responses without losing the task', async t => {
  await prepareTaskTests();
  let body;
  t.mock.method(globalThis,'fetch',async () => new Response(typeof body === 'string' ? body : JSON.stringify(body),{status:200}));
  stubSessionHttp(t,() => body);
  for (const platform of ['zhipu','minimax','vidu','runninghub-cn','runninghub-ai','agnes','libtv']) {
    api.saveTask('business',{platform,taskId:'business',status:'PROCESSING',region:'cn',createdAt:Date.now()});
    body = {code:1008,error:{message:'insufficient balance'}};
    const result = await api.handlers['tools.poll']({platform,taskId:'business',waitSeconds:0});
    assert.equal(result.status,'POLL_ERROR',platform);
    assert.equal(result.reason,'INSUFFICIENT_BALANCE',platform);
    assert.match(result.message,/余额/);
    assert.equal(result.retryable,true);
    body = platform === 'zhipu' ? {task_status:'SUCCESS'} : platform === 'minimax' ? {task:{status:'succeeded'}}
      : platform === 'vidu' ? {state:'success'} : platform === 'agnes' ? {status:'completed'}
      : platform === 'libtv' ? {code:0,data:{tasks:[{taskId:'business',status:2}]}} : {status:'SUCCESS',results:[]};
    assert.equal((await api.handlers['tools.poll']({platform,taskId:'business',waitSeconds:0})).status,'POLL_ERROR',platform);
    body = '<html>error page</html>';
    assert.equal((await api.handlers['tools.poll']({platform,taskId:'business',waitSeconds:0})).status,'POLL_ERROR',platform);
  }
});

test('known provider business codes classify balance, access and content errors correctly', async t => {
  await prepareTaskTests();
  let body;
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(body),{status:200}));
  for (const [platform,code,expected] of [
    ['zhipu','1113','INSUFFICIENT_BALANCE'],['zhipu','1002','AUTHENTICATION_FAILED'],
    ['zhipu','1220','PERMISSION_DENIED'],['zhipu','1301','CONTENT_REJECTED'],
    ['vidu','CreditInsufficient','INSUFFICIENT_BALANCE'],['vidu','ModelUnavailable','MODEL_ACCESS_DENIED'],
    ['vidu','CreationPolicyViolation','CONTENT_REJECTED'],['vidu','QuotaExceeded','RATE_LIMITED'],
    ['runninghub-cn','416','INSUFFICIENT_BALANCE'],['runninghub-ai','421','RATE_LIMITED'],
  ]) {
    body = {error:{code,message:'provider rejected'}};
    const result = await api.handlers['ui.testKey']({platform});
    assert.equal(result.reason,expected,`${platform}:${code}`);
  }
  body = {errorCode:'1602',errorMessage:'HEADER_API_KEY_NOT_FOUND'};
  assert.equal((await api.handlers['ui.testKey']({platform:'runninghub-cn'})).reason,'AUTHENTICATION_FAILED');
});

test('invalid production identifiers fail before credentials, network or task storage', async t => {
  api.resetCredentialCache();
  await prepareTaskTests();
  const fetch = t.mock.method(globalThis,'fetch',async () => { throw new Error('network must not be reached'); });
  await assert.rejects(api.handlers['tools.generate']({platform:'doubao',prompt:'offline',shot_id:'x'.repeat(81)}),/最多 80 个字符/);
  assert.equal(fetch.mock.callCount(),0);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(dataRoot,'videohub','tasks.json'),'utf8')),{});
});

test('explicit provider task failures keep their reason and never download preview URLs', async t => {
  await prepareTaskTests();
  let body;
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(body),{status:200}));
  stubSessionHttp(t,() => body);
  for (const [platform,payload,expected] of [
    ['zhipu',{task_status:'FAIL',error:{code:'1301',message:'content flagged'}},'CONTENT_REJECTED'],
    ['minimax',{task:{status:'failed',error:{code:'1008',message:'insufficient balance'}}},'INSUFFICIENT_BALANCE'],
    ['vidu',{state:'failed',err_code:'CreditInsufficient'},'INSUFFICIENT_BALANCE'],
    ['runninghub-cn',{status:'FAILED',errorCode:'416',errorMessage:'NOT_ENOUGH_WALLET',results:[{url:'https://media.example/preview.mp4'}]},'INSUFFICIENT_BALANCE'],
    ['agnes',{status:'failed',error:{message:'insufficient balance'},url:'https://media.example/preview.mp4'},'INSUFFICIENT_BALANCE'],
    ['libtv',{code:0,data:{tasks:[{taskId:'failed',status:3,errorMessage:'insufficient balance'}]}},'INSUFFICIENT_BALANCE'],
  ]) {
    body = payload;
    api.saveTask('failed',{platform,taskId:'failed',status:'PROCESSING',createdAt:Date.now()});
    const result = await api.handlers['tools.poll']({platform,taskId:'failed',waitSeconds:0});
    assert.equal(result.status,'FAIL',platform);
    assert.equal(result.reason,expected,platform);
    assert.ok(result.message.length>10);
  }
});

test('RunningHub ignores running previews, handles CREATE and returns a reusable model name', async t => {
  await prepareTaskTests();
  let body = {status:'RUNNING',results:[{url:'https://media.example/preview.mp4'}]};
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify(body),{status:200}));
  api.saveTask('running',{platform:'runninghub-cn',taskId:'running',status:'PROCESSING',createdAt:Date.now()});
  assert.equal((await api.handlers['tools.poll']({platform:'runninghub-cn',taskId:'running',waitSeconds:0})).status,'PROCESSING');
  body = {status:'CREATE',results:null};
  assert.equal((await api.handlers['tools.poll']({platform:'runninghub-cn',taskId:'running',waitSeconds:0})).status,'PROCESSING');
  body = {taskId:'created',status:'QUEUED'};
  const created = await api.handlers['tools.generate']({platform:'runninghub-cn',prompt:'offline'});
  assert.equal(created.model,'seedance-2.0-global');
  assert.doesNotThrow(() => api.buildRunninghubRequest({prompt:'offline',model:created.model},'runninghub-cn'));
  body = {taskId:'failed-create',status:'FAILED',errorCode:'416',errorMessage:'wallet empty'};
  await assert.rejects(api.handlers['tools.generate']({platform:'runninghub-cn',prompt:'offline'}),/余额/);
});

test('Vidu model and mode limits and malformed MiniMax sizes are rejected before submission', () => {
  assert.throws(() => api.buildViduRequest({prompt:'x'.repeat(5001),model:'viduq3-turbo'}),/5000/);
  assert.doesNotThrow(() => api.buildViduRequest({prompt:'x'.repeat(5001),model:'viduq3-turbo',imageUrl:'https://images.example/frame.png'}));
  assert.throws(() => api.buildViduRequest({prompt:'move',model:'viduq3-pro-fast'}),/单张首帧/);
  assert.throws(() => api.buildViduRequest({prompt:'move',model:'viduq3-pro-fast',imageUrl:'https://images.example/a',lastFrameUrl:'https://images.example/b'}),/单张首帧/);
  assert.throws(() => api.buildViduRequest({prompt:'move',model:'viduq3-pro-fast',imageUrl:'https://images.example/a',size:'540p'}),/720p/);
  assert.equal(api.buildViduRequest({prompt:'move',model:'viduq3-pro-fast',imageUrl:'https://images.example/a',size:'720p'}).endpoint,'img2video');
  for (const size of ['wrong','-1x800','0x720','900x0']) assert.throws(() => api.buildMinimaxRequest({prompt:'move',size,region:'global'}),/分辨率|尺寸/);
});

test('LibTV credential requests pin public DNS and reject unsupported inputs without sending', async t => {
  await prepareTaskTests();
  const request = stubSessionHttp(t,() => ({code:'416',msg:'insufficient balance'}));
  await assert.rejects(api.handlers['tools.generate']({platform:'libtv',prompt:'offline'}),/余额/);
  assert.equal(request.mock.callCount(),1);
  const [url,options] = request.mock.calls[0].arguments;
  assert.equal(String(url),'https://www.liblib.tv/api/task/generation/create');
  assert.equal(options.method,'POST');
  assert.equal(options.headers.Cookie,'usertoken=fake-libtv-token');
  for (const args of [{prompt:'x'.repeat(2001)},{aspect:'4:3'},{duration:0},{size:'1080P'},{model:'other'}]) {
    await assert.rejects(api.handlers['tools.generate']({platform:'libtv',prompt:'offline',...args}));
  }
  assert.equal(request.mock.callCount(),1);
});

test('session HTTP enforces a total deadline even when a response stays active', async t => {
  t.mock.method(require('node:dns').promises,'lookup',async () => [{address:'8.8.8.8',family:4}]);
  let response;
  let destroyed = false;
  const requestImpl = (url,options,callback) => {
    const req = new EventEmitter();
    req.destroy = error => { destroyed = true; if (error) req.emit('error',error); };
    req.end = () => {
      response = new Readable({read(){}});
      response.statusCode = 200;
      response.headers = {};
      callback(response);
      response.push(Buffer.from('still active'));
    };
    return req;
  };
  await assert.rejects(api.sessionHttpRequest('https://www.liblib.tv/api/test','libtv',{method:'GET',headers:{},timeout:25},requestImpl),/总时限/);
  assert.equal(response.destroyed,true);
  assert.equal(destroyed,true);
});

test('invalid download redirect URLs become a recoverable error instead of crashing the runtime', async t => {
  await prepareTaskTests();
  recordedTask('redirect');
  t.mock.method(globalThis,'fetch',async () => new Response(JSON.stringify({task_status:'SUCCESS',video_result:[{url:'https://media.example/video.mp4'}]}),{status:200}));
  t.mock.method(require('node:dns').promises,'lookup',async () => [{address:'8.8.8.8',family:4}]);
  t.mock.method(require('node:https'),'get',(url,options,callback) => {
    const request = new EventEmitter();
    process.nextTick(() => {
      const response = Readable.from([]);
      response.statusCode = 302;
      response.headers = {location:'https://['};
      callback(response);
    });
    return request;
  });
  const result = await api.handlers['tools.poll']({platform:'zhipu',taskId:'redirect',waitSeconds:0});
  assert.equal(result.status,'DOWNLOAD_ERROR');
  assert.equal(result.retryable,true);
  assert.match(result.message,/重定向地址无效/);
});

test('in-flight response redaction survives an unrelated credential verification failure', async t => {
  await prepareTaskTests();
  let release;
  const response = new Promise(resolve => { release = resolve; });
  t.mock.method(globalThis,'fetch',() => response);
  const pending = api.handlers['ui.testKey']({platform:'zhipu'});
  await new Promise(resolve => setImmediate(resolve));
  await assert.rejects(api.saveCredentialVault({keys:{vidu:'changed-test-key'},sessions:{}},async method => {
    if (method === 'host.secrets.set') return {};
    throw new Error('simulated vault verification failed');
  }),/verification failed/);
  release(new Response(JSON.stringify({error:{message:'invalid fake-zhipu-key',code:'fake-zhipu-key'}}),{status:401}));
  const result = await pending;
  assert.equal(result.ok,false);
  assert.equal(JSON.stringify(result).includes('fake-zhipu-key'),false);
  assert.match(result.message,/redacted/);
});

test('credential redaction precedes response truncation at string boundaries', async t => {
  const secret = 'offline-long-header-secret';
  const jsonText = 'x'.repeat(4090) + secret + ' suffix';
  const sanitized = api.sanitizeProviderResponse({message:jsonText},0,[secret]);
  assert.equal(sanitized.message.includes('offline'),false);
  await prepareTaskTests();
  api.resetCredentialCache();
  const stored = JSON.stringify({keys:{},sessions:{libtv:JSON.stringify({headers:{'X-Api-Key':secret}})}});
  await api.ensureCredentialVault(async () => ({value:stored}));
  stubSessionHttp(t,() => ({message:jsonText}));
  const result = await api.handlers['tools.request']({platform:'libtv',url:'https://www.liblib.tv/api/offline-check'});
  assert.equal(JSON.stringify(result).includes('offline-long'),false);
});

test('corrupt credential settings are preserved and prevent migration writes', async () => {
  const settingsPath = path.join(dataRoot, 'videohub', 'settings.json');
  const original = '{broken legacy data';
  fs.writeFileSync(settingsPath, original);
  api.resetCredentialCache();
  await assert.rejects(api.ensureCredentialVault(async () => { throw new Error('must not be called'); }), /无法解析/);
  assert.equal(fs.readFileSync(settingsPath, 'utf8'), original);
});
