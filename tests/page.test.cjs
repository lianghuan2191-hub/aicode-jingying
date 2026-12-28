'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let html = fs.readFileSync(path.join(__dirname, '..', 'src/config.html'), 'utf8');
const script = [];
for (const asset of ['platforms.js','video.js','services.js','tasks.js','studio.js']) {
  script.push(fs.readFileSync(path.join(__dirname, '..', 'src/assets', asset), 'utf8'));
  html = html.replace('src="assets/' + asset + '"', '');
}
const source = script.join('\n');
const decode = text => String(text).replace(/&(amp|lt|gt|quot|#39);/g, (_, key) => ({ amp: '&', lt: '<', gt: '>', quot: '"', '#39': "'" }[key]));
const attrs = text => Object.fromEntries([...text.matchAll(/([\w-]+)(?:="([^"]*)")?/g)].map(match => [match[1], match[2] === undefined ? '' : decode(match[2])]));
const flush = async () => { for (let i = 0; i < 50; i++) await Promise.resolve(); };
const deferred = () => { let resolve; let reject; const promise = new Promise((yes, no) => { resolve = yes; reject = no; }); return { promise, resolve, reject }; };
const platform = (id, overrides = {}) => ({
  id, name: id, canGenerate: true, configured: true, officialApi: true,
  requiresApiKey: true, keyConfigured: true, supportsSession: true,
  sessionConfigured: true, sessionHosts: ['example.com'],
  homepage: 'https://example.com', register: 'https://example.com/login',
  capabilities: { frameInputs: true, keyframeInputs: true, audioControl: true },
  quota: '生成按账号套餐计费',
  ...overrides,
});

class Element {
  constructor(tag, attributes = {}, document) {
    this.tagName = tag.toUpperCase();
    this.attributes = attributes;
    this.document = document;
    this.disabled = 'disabled' in attributes;
    this.hidden = 'hidden' in attributes;
    this.checked = 'checked' in attributes;
    this._value = attributes.value || '';
    this._html = '';
    this._text = '';
    this.listeners = {};
    this.options = [];
    const classes = new Set((attributes.class || '').split(' '));
    this.classList = { add: value => classes.add(value), remove: value => classes.delete(value), contains: value => classes.has(value), toggle: (value, force) => { const on = force === undefined ? !classes.has(value) : Boolean(force); if (on) classes.add(value); else classes.delete(value); return on; } };
  }
  get value() { return this._value; }
  set value(value) {
    this._value = this.tagName === 'SELECT' && !this.options.some(option => option.value === String(value)) ? '' : String(value);
  }
  get selectedOptions() { return this.options.filter(option => option.value === this.value); }
  get innerHTML() { return this._html; }
  set innerHTML(value) {
    this._html = String(value);
    this._text = decode(this._html.replace(/<[^>]*>/g, ''));
    if (this.tagName === 'SELECT') {
      this.options = [...this._html.matchAll(/<option\b([^>]*)>([^<]*)<\/option>/g)].map(match => new Element('option', { ...attrs(match[1]), value: attrs(match[1]).value ?? decode(match[2]) }, this.document));
      this._value = this.options[0]?.value || '';
    }
    this.children = [...this._html.matchAll(/<(button|input)\b([^>]*)>(?:([^<]*)<\/button>)?/g)].map(match => {
      const element = new Element(match[1], attrs(match[2]), this.document);
      element.textContent = decode(match[3] || '');
      if (element.attributes.id) this.document.ids.set(element.attributes.id, element);
      return element;
    });
    for (const match of this._html.matchAll(/<div\b([^>]*\bid="[^"]+"[^>]*)>([^<]*)<\/div>/g)) {
      const attributes = attrs(match[1]);
      const element = new Element('div', attributes, this.document);
      element.textContent = decode(match[2]);
      this.document.ids.set(attributes.id, element);
    }
  }
  get textContent() { return this._text; }
  set textContent(value) { this._text = String(value); this._html = ''; this.children = []; }
  setAttribute(name, value) { this.attributes[name] = String(value); }
  removeAttribute(name) { delete this.attributes[name]; }
  getAttribute(name) { return this.attributes[name] ?? null; }
  focus() { this.document.activeElement = this; }
  closest(selector) { return selector === 'button' && this.tagName === 'BUTTON' ? this : null; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
}

async function page(options = {}) {
  const document = { ids: new Map(), listeners: {}, getElementById(id) { return this.ids.get(id); }, addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); } };
  for (const match of html.matchAll(/<(\w+)\b([^>]*\bid="[^"]+"[^>]*)>/g)) {
    const attributes = attrs(match[2]);
    const element = new Element(match[1], attributes, document);
    if (match[1] === 'select') {
      const content = html.slice(match.index + match[0].length).split('</select>')[0];
      element.innerHTML = content;
    }
    document.ids.set(attributes.id, element);
  }
  let now = 0;
  let nextTimer = 0;
  const timers = new Map();
  const setTimer = (callback, delay) => { timers.set(++nextTimer, { at: now + Number(delay), callback }); return nextTimer; };
  const calls = [];
  const toolCalls = [];
  const resolutions = [];
  const clipboard = [];
  let jingjuConfig = options.config || {};
  const current = { platforms: [platform('minimax')], tasks: [], minimaxRegion: 'cn', viduRegion: 'cn', ...options.state };
  const tools = options.tools || {};
  const aicode = {
    invoke: async (handler, args) => {
      calls.push({ handler, args });
      if (options.invoke) { const value = options.invoke(handler, args); if (value !== undefined) return value; }
      if (handler === 'jingju.tools.status') return {config:jingjuConfig, history:options.history || []};
      if (handler === 'jingju.ui.getConfig') return jingjuConfig;
      if (handler === 'jingju.ui.saveConfig') {
        jingjuConfig = {...jingjuConfig};
        for (const kind of ['image','video']) if (args[kind]) jingjuConfig[kind] = args[kind];
        if (args.comfy) jingjuConfig.comfy = {...jingjuConfig.comfy,...args.comfy};
        if (args.outputDir !== undefined) jingjuConfig.outputDir = args.outputDir;
        return jingjuConfig;
      }
      if (handler === 'jingju.tools.generateImage' || handler === 'jingju.tools.generateVideo') return {status:'pending',id:'custom-task'};
      if (handler === 'ui.state') return current;
      if (handler === 'ui.setWorkspace') { current.wanxWorkspaceId = args.workspaceId; return {configured:true}; }
      if (handler === 'ui.setRegion') {
        if (args.platform === 'wanx') current.wanxRegion = args.region;
        return { region: args.region };
      }
      if (handler === 'ui.generate') return { status: 'PROCESSING', taskId: 'created' };
      if (handler === 'ui.poll') return { status: 'PROCESSING' };
      return { ok: true };
    },
    clipboard: { write: async value => clipboard.push(value) },
    chat: options.chat,
    context: options.context,
    ui: { openUrl: async () => {}, onBack: options.onBack },
    tools: {
      execute: async (name, args, config) => { toolCalls.push({ name, args, config }); return tools.execute ? tools.execute(name, args, config) : browserResult(args.action, {}); },
      pending: async () => tools.pending ? tools.pending() : {},
      resolve: async (id, choice) => { resolutions.push({ id, choice }); return tools.resolve ? tools.resolve(id, choice) : {}; },
    },
  };
  class TestDate extends Date { static now() { return now; } }
  vm.runInNewContext(source, { document, window: { aicode, confirm: options.confirm || (() => true), scrollTo() {} }, URL, Set, Promise, Object, Array, String, JSON, Math, Number, Date, setTimeout: setTimer, clearTimeout: id => timers.delete(id) });
  await flush();
  const api = {
    calls, current, toolCalls, resolutions, clipboard,
    config: () => jingjuConfig,
    el: id => document.getElementById(id),
    async fire(element, type = 'click') {
      for (const listener of element.listeners[type] || []) listener.call(element, { target: element });
      for (const listener of document.listeners[type] || []) listener.call(document, { target: element });
      await flush();
    },
    button(action, attributes = {}) { return new Element('button', { 'data-act': action, ...attributes }, document); },
    buttons(container, action) { return (api.el(container).children || []).filter(element => element.getAttribute('data-act') === action); },
    async select(id, value) { api.el(id).value = value; await api.fire(api.el(id), 'change'); },
    async advance(ms) {
      const target = now + ms;
      while (true) {
        const entry = [...timers].filter(([, timer]) => timer.at <= target).sort((a, b) => a[1].at - b[1].at)[0];
        if (!entry) break;
        now = entry[1].at;
        timers.delete(entry[0]);
        entry[1].callback();
        await flush();
      }
      now = target;
      await flush();
    },
    timerCount: () => timers.size,
  };
  api.el('prompt').value = '离线测试视频';
  return api;
}

function browserResult(action, detail, extra = {}) {
  return {status:'success',data:{ok:true,action,tabId:'chosen',url:'https://example.com/account',title:'Offline page',detail,error:null,...extra}};
}

const generated = page => page.calls.filter(call => call.handler === 'ui.generate');

test('custom generation requires a visible confirmation and submits once after approval', async () => {
  const ui = await page({config:{image:{activeId:'p1',failover:false,profiles:[{id:'p1',name:'图像服务',endpoint:'https://example.com/images',model:'image-v1',keysCount:1}]}}});
  await ui.fire(ui.el('mode-image'));
  ui.el('prompt').value = '山谷中的木屋';
  await ui.fire(ui.el('btnGen'));
  assert.equal(ui.el('review').hidden, false);
  assert.match(ui.el('reviewText').textContent,/山谷中的木屋/);
  assert.equal(ui.calls.filter(call=>call.handler==='jingju.tools.generateImage').length,0);
  await ui.fire(ui.el('confirmGen'));
  assert.equal(ui.calls.filter(call=>call.handler==='jingju.tools.generateImage').length,1);
  assert.equal(ui.calls.find(call=>call.handler==='jingju.tools.generateImage').args.prompt_approved,true);
});

test('custom audio mode submits voice and format through the audio API', async () => {
  const ui = await page({config:{
    image:{activeId:'p1',failover:false,profiles:[{id:'p1',name:'图像服务',endpoint:'https://example.com/images',model:'image-v1',keysCount:1}]},
    video:{activeId:'v1',failover:false,profiles:[{id:'v1',name:'视频服务',endpoint:'https://example.com/videos',model:'video-v1',keysCount:1}]},
    audio:{activeId:'a1',failover:false,profiles:[{id:'a1',name:'配音服务',endpoint:'https://example.com/audio',model:'voice-v1',keysCount:1}]}
  }});
  await ui.fire(ui.el('mode-audio'));
  ui.el('prompt').value='雨夜旁白';
  ui.el('voice').value='narrator';
  ui.el('audioFormat').value='wav';
  await ui.fire(ui.el('btnGen'));
  assert.equal(ui.el('review').hidden,false);
  assert.match(ui.el('reviewText').textContent,/音色：narrator/);
  await ui.fire(ui.el('confirmGen'));
  const request = ui.calls.find(call=>call.handler==='jingju.tools.generateAudio');
  assert.ok(request);
  assert.equal(request.args.voice,'narrator');
  assert.equal(request.args.format,'wav');
  assert.equal(request.args.prompt_approved,true);
});

test('custom video supports text-to-video without a source image', async () => {
  const ui = await page({config:{video:{activeId:'p1',failover:false,profiles:[{id:'p1',name:'视频接口',endpoint:'https://example.com/videos',model:'video-v1',keysCount:1}]}}});
  await ui.fire(ui.el('mode-video'));
  ui.el('prompt').value='海边灯塔缓慢推进';
  await ui.fire(ui.el('btnGen'));
  assert.equal(ui.el('review').hidden,false);
  await ui.fire(ui.el('confirmGen'));
  const request = ui.calls.find(call=>call.handler==='jingju.tools.generateVideo');
  assert.ok(request);
  assert.equal(Object.hasOwn(request.args,'source_image'),false);
  assert.equal(Object.hasOwn(request.args,'source_selected'),false);
});

test('custom video sends source selection only for image-to-video', async () => {
  const ui = await page({config:{video:{activeId:'p1',failover:false,profiles:[{id:'p1',name:'视频接口',endpoint:'https://example.com/videos',model:'video-v1',keysCount:1}]}}});
  await ui.fire(ui.el('mode-video'));
  ui.el('prompt').value='角色转身';
  ui.el('sourceImage').value='https://image.example/first.png';
  await ui.fire(ui.el('btnGen'));
  await ui.fire(ui.el('confirmGen'));
  const request = ui.calls.find(call=>call.handler==='jingju.tools.generateVideo');
  assert.equal(request.args.source_image,'https://image.example/first.png');
  assert.equal(request.args.source_selected,true);
});

test('saving a non-default custom profile keeps it selected for creative use', async () => {
  const config = {image:{activeId:'p1',failover:false,profiles:[
    {id:'p1',name:'默认图像',endpoint:'https://one.example/images',model:'one',keysCount:1,requestTemplate:{model:'{{model}}',prompt:'{{prompt}}',size:'{{size}}',n:'{{n}}'},response:{url:'data.*.url',base64:'data.*.b64_json',taskId:'id',status:'status'}},
    {id:'p2',name:'备用图像',endpoint:'https://two.example/images',model:'two',keysCount:1,requestTemplate:{model:'{{model}}',prompt:'{{prompt}}',size:'{{size}}',n:'{{n}}'},response:{url:'data.*.url',base64:'data.*.b64_json',taskId:'id',status:'status'}}
  ]},video:{activeId:'v1',failover:false,profiles:[{id:'v1',name:'默认视频',endpoint:'https://video.example/create',model:'video'}]},audio:{activeId:'a1',failover:false,profiles:[{id:'a1',name:'默认音频',endpoint:'https://audio.example/create',model:'audio'}]}};
  const ui = await page({config});
  await ui.fire(ui.el('btnReload'));
  await ui.fire(ui.el('nav-services'));
  await ui.select('profile','p2');
  ui.el('p-name').value='备用图像';
  ui.el('p-endpoint').value='https://two.example/images';
  ui.el('p-model').value='two';
  await ui.fire(ui.el('saveProfile'));
  assert.equal(ui.el('profile').value,'p2');
  await ui.fire(ui.el('useProfile'));
  assert.equal(ui.el('genPlatform').value,'custom:p2');
});

test('refresh keeps an unsaved custom profile edit on screen', async () => {
  const ui = await page({config:{image:{activeId:'p1',failover:false,profiles:[{id:'p1',name:'图像服务',endpoint:'https://example.com/images',model:'image-v1',keysCount:1,requestTemplate:{model:'{{model}}',prompt:'{{prompt}}',size:'{{size}}',n:'{{n}}'},response:{url:'data.*.url',base64:'data.*.b64_json',taskId:'id',status:'status'}}]}}});
  await ui.fire(ui.el('nav-services'));
  ui.el('p-name').value='还没保存';
  await ui.fire(ui.el('editor'),'input');
  await ui.fire(ui.el('btnReload'));
  assert.equal(ui.el('p-name').value,'还没保存');
  assert.match(ui.el('dirty').textContent,/未保存/);
});

test('story mode appends an editable draft without generating media', async () => {
  const drafts = [];
  const ui = await page({state:{platforms:[]},chat:{setDraft(text, opts){drafts.push({text,opts}); return {accepted:true};}}});
  await ui.fire(ui.el('mode-story'));
  await ui.fire(ui.el('btnGen'));
  assert.equal(drafts.length,1);
  assert.equal(drafts[0].opts.append,true);
  assert.match(drafts[0].text,/离线测试视频/);
  assert.equal(generated(ui).length,0);
});

test('configured platforms populate, preserve selection on refresh, and disable an empty form', async () => {
  const ui = await page({ state: { platforms: [platform('minimax'), platform('vidu'), platform('agnes', { configured: false }), platform('web', { canGenerate: false })] } });
  assert.deepEqual(ui.el('genPlatform').options.map(option => option.value), ['minimax', 'vidu']);
  await ui.select('genPlatform', 'vidu');
  await ui.fire(ui.el('btnReload'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  ui.current.platforms = [platform('minimax')];
  await ui.fire(ui.el('btnReload'));
  assert.equal(ui.el('genPlatform').value, 'minimax');
  ui.current.platforms = [];
  await ui.fire(ui.el('btnReload'));
  assert.equal(ui.el('genPlatform').value, '');
  assert.equal(ui.el('btnGen').disabled, true);
  assert.equal(ui.el('genPlatform').disabled, true);
  assert.match(ui.el('generationCapability').textContent, /请先.*配置/);
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).length, 0);
});

test('Doubao and Wanx platform cards populate native models, frame limits and Wanx workspace region', async () => {
  const ui = await page({ state: { platforms: [
    platform('doubao', {name:'豆包 Seedance'}),
    platform('wanx', {name:'通义万相', capabilities:{frameInputs:true,keyframeInputs:true,audioControl:true}, workspaceIdRequired:true, regionOptions:['cn-beijing','ap-southeast-1']}),
  ], wanxRegion:'cn-beijing', wanxWorkspaceId:'workspace-test' } });
  assert.deepEqual(ui.el('genPlatform').options.map(option=>option.value),['doubao','wanx']);
  await ui.select('genPlatform','doubao');
  assert.deepEqual(ui.el('genModel').options.map(option=>option.value),['doubao-seedance-2-5-260628','doubao-seedance-2-5-flash-261115','doubao-seedance-2-0-260128','doubao-seedance-2-0-fast-260128','doubao-seedance-2-0-mini-260615']);
  assert.equal(ui.el('genDuration').max,'30');
  await ui.select('genModel','doubao-seedance-2-0-260128');
  assert.equal(ui.el('genDuration').max,'15');
  await ui.select('genPlatform','wanx');
  assert.equal(ui.el('wanxWorkspaceWrap').hidden,false);
  assert.equal(ui.el('genRegion').value,'cn-beijing');
  assert.deepEqual(ui.el('genModel').options.map(option=>option.value),['wan3.0-video','wan3.0-video-prime']);
  assert.equal(ui.el('genDuration').min,'2');
  assert.equal(ui.el('genDuration').max,'30');
  ui.el('wanxWorkspaceId').value='workspace-test';
  await ui.fire(ui.el('saveWanxWorkspace'));
  assert.equal(ui.calls.find(call=>call.handler==='ui.setWorkspace').args.workspaceId,'workspace-test');
});

test('Wanx page requires saved workspace ID, persists the workspace and routes the selected region', async () => {
  const wanx = platform('wanx',{name:'通义万相',configured:true,capabilities:{frameInputs:true,keyframeInputs:true,audioControl:true}});
  const ui = await page({state:{platforms:[wanx],wanxRegion:'cn-beijing',wanxWorkspaceId:''}});
  await ui.select('genPlatform','wanx');
  await ui.fire(ui.el('btnGen'));
  assert.match(ui.el('toast').textContent,/业务空间 ID/);
  assert.equal(generated(ui).length,0);
  ui.el('wanxWorkspaceId').value='workspace-1';
  await ui.fire(ui.el('saveWanxWorkspace'));
  assert.equal(ui.calls.find(call=>call.handler==='ui.setWorkspace').args.workspaceId,'workspace-1');
  await ui.select('genRegion','ap-southeast-1');
  assert.equal(ui.calls.find(call=>call.handler==='ui.setRegion').args.region,'ap-southeast-1');
  await ui.select('genModel','wan3.0-video');
  await ui.fire(ui.el('btnGen'));
  const request=generated(ui).at(-1).args;
  assert.equal(request.region,'ap-southeast-1');
  assert.equal(request.workspaceId,'workspace-1');
});

test('video generation attaches optional episode scene and shot identifiers', async () => {
  const ui = await page({state:{platforms:[platform('minimax')]}});
  ui.el('episodeId').value='E02';
  ui.el('sceneId').value='S04';
  ui.el('shotId').value='SH07';
  await ui.fire(ui.el('btnGen'));
  const args=generated(ui).at(-1).args;
  assert.equal(args.episode_id,'E02');
  assert.equal(args.scene_id,'S04');
  assert.equal(args.shot_id,'SH07');
});

test('connection checks distinguish unverified, authenticated, and failed runtime results', async () => {
  for (const [result, expected] of [
    [{ ok: null, status: 'UNVERIFIED', message: '仅检查了格式，无法验证凭据' }, /^尚未验证：/],
    [{ ok: true, status: 'UNVERIFIED', message: '服务尚未提供认证确认' }, /^尚未验证：/],
    [{ ok: null, status: 'AUTHENTICATED', message: '认证结果不完整' }, /^尚未验证：/],
    [{ ok: true, status: 'AUTHENTICATED', message: '认证成功，不代表生成额度充足' }, /^Key检查通过：/],
    [{ ok: false, status: 'FAILED', reason: 'KEY_INVALID', message: '凭据无效', httpStatus: 401 }, /^连接检查失败：/],
  ]) {
    const ui = await page({ invoke: handler => handler === 'ui.testKey' ? result : undefined });
    const button = ui.buttons('plats', 'test')[0];
    assert.equal(button.textContent, '检查连接');
    await ui.fire(button);
    const output = ui.el('key-check-minimax');
    assert.equal(output.getAttribute('role'), 'status');
    assert.match(output.textContent, expected);
    if (result.ok === null || result.status === 'UNVERIFIED') assert.doesNotMatch(output.textContent, /通过/);
    assert.equal(generated(ui).length, 0);
  }
});

test('402 connection reasons remain visible and escaped after toast expiry, state refresh, and filtering', async () => {
  const result = { ok: false, status: 'FAILED', reason: 'INSUFFICIENT_BALANCE', message: '余额不足，请充值 <account>', httpStatus: 402, providerCode: 1008 };
  const ui = await page({ invoke: handler => handler === 'ui.testKey' ? result : undefined });
  await ui.fire(ui.buttons('plats', 'test')[0]);
  await ui.advance(3000);
  assert.match(ui.el('key-check-minimax').textContent, /连接检查失败：余额不足，请充值 <account> · HTTP 402 · 平台代码 1008/);
  await ui.fire(ui.el('btnReload'));
  assert.match(ui.el('key-check-minimax').textContent, /余额不足/);
  assert.match(ui.el('plats').innerHTML, /余额不足，请充值 &lt;account&gt;/);
  assert.doesNotMatch(ui.el('plats').innerHTML, /<account>/);
  await ui.fire(ui.button('', { 'data-filter': 'api' }));
  assert.match(ui.el('key-check-minimax').textContent, /余额不足/);
  assert.equal(ui.calls.filter(call => call.handler === 'ui.testKey').length, 1);
  assert.equal(generated(ui).length, 0);
});

test('saved credentials and capability quota are described without asserting a generation balance', async () => {
  const ui = await page();
  assert.match(html, /Key 已保存或配置完成只表示凭据已保存，生成仍受余额、区域与模型权限限制/);
  assert.match(ui.el('plats').textContent, /Key 已保存/);
  assert.match(ui.el('generationCapability').textContent, /费用\/额度说明：生成按账号套餐计费/);
});

test('card selection explicitly chooses generation while saving and checking do not switch platforms', async () => {
  const ui = await page({ state: { platforms: [platform('minimax'), platform('vidu'), platform('agnes', { configured: false }), platform('web', { canGenerate: false })] }, invoke: handler => handler === 'ui.testKey' ? { ok: true, status: 'AUTHENTICATED', message: '凭据有效' } : undefined });
  assert.deepEqual(ui.buttons('plats', 'selectGen').map(button => button.getAttribute('data-id')), ['minimax', 'vidu']);
  await ui.fire(ui.buttons('plats', 'selectGen').find(button => button.getAttribute('data-id') === 'vidu'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  assert.match(ui.el('toast').textContent, /已选择 vidu 生成/);
  assert.equal(ui.el('genModel').value, 'viduq3-turbo');
  ui.el('key-minimax').value = 'offline-fixture-key';
  await ui.fire(ui.buttons('plats', 'save').find(button => button.getAttribute('data-id') === 'minimax'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  await ui.fire(ui.buttons('plats', 'test').find(button => button.getAttribute('data-id') === 'minimax'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  await ui.fire(ui.el('btnReload'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).length, 1);
  assert.equal(generated(ui)[0].args.platform, 'vidu');
  assert.match(ui.el('genOut').textContent, /vidu · 中国区（cn） · 模型 viduq3-turbo：任务已创建：created/);
});

for (const outcome of ['reject', 'failed', 'created', 'success']) {
  test(`submission ${outcome} retains the original platform, region, and model after selection changes`, async () => {
    const pending = deferred();
    const ui = await page({ state: { platforms: [platform('minimax', { name: 'MiniMax <API>' }), platform('vidu')] }, invoke: handler => handler === 'ui.generate' ? pending.promise : undefined });
    await ui.select('genRegion', 'global');
    await ui.select('genModel', 'MiniMax-H3-Max-Turbo');
    await ui.fire(ui.el('btnGen'));
    assert.match(ui.el('genOut').textContent, /MiniMax <API> · 国际区（global） · 模型 MiniMax-H3-Max-Turbo：正在提交任务/);
    await ui.select('genPlatform', 'vidu');
    await ui.select('genRegion', 'cn');
    await ui.fire(ui.el('btnReload'));
    const message = 'HTTP 402：余额不足 <detail>';
    if (outcome === 'reject') pending.reject(new Error(message));
    else if (outcome === 'failed') pending.resolve({ ok: false, status: 'FAIL', message });
    else if (outcome === 'created') pending.resolve({ status: 'PROCESSING', taskId: 'original-task' });
    else pending.resolve({ status: 'SUCCESS', path: '/workspace/original.mp4' });
    await flush();
    assert.equal(ui.el('genPlatform').value, 'vidu');
    assert.match(ui.el('genOut').textContent, /MiniMax <API> · 国际区（global） · 模型 MiniMax-H3-Max-Turbo：/);
    assert.equal(generated(ui).length, 1);
    assert.equal(generated(ui)[0].args.platform, 'minimax');
    assert.equal(generated(ui)[0].args.region, 'global');
    if (['reject', 'failed'].includes(outcome)) {
      assert.match(ui.el('genOut').textContent, /生成失败：HTTP 402：余额不足 <detail>/);
      await ui.advance(3000);
      assert.match(ui.el('genOut').textContent, /余额不足/);
      assert.equal(ui.el('genOut').innerHTML, '');
    } else if (outcome === 'created') assert.match(ui.el('genOut').textContent, /任务已创建：original-task/);
    else assert.match(ui.el('genOut').innerHTML, /MiniMax &lt;API&gt;.*完成/);
  });
}

test('403 submission errors are shown once without retrying or switching platform', async () => {
  const ui = await page({ state: { platforms: [platform('minimax'), platform('vidu')] }, invoke: handler => handler === 'ui.generate' ? Promise.reject(new Error('HTTP 403：模型无权限')) : undefined });
  await ui.fire(ui.el('btnGen'));
  await ui.advance(3000);
  assert.match(ui.el('genOut').textContent, /minimax · 中国区（cn） · 模型 MiniMax-H3：生成失败：HTTP 403：模型无权限/);
  assert.equal(generated(ui).length, 1);
  assert.equal(ui.el('genPlatform').value, 'minimax');
});

test('key edits, key save or clear, and regional changes clear only the matching connection check', async () => {
  for (const action of ['input', 'save', 'clear', 'region']) {
    const ui = await page({ state: { platforms: [platform('minimax'), platform('vidu')] }, invoke: handler => handler === 'ui.testKey' ? { ok: false, status: 'FAILED', message: '余额不足', httpStatus: 402 } : undefined });
    for (const button of ui.buttons('plats', 'test')) await ui.fire(button);
    assert.match(ui.el('key-check-minimax').textContent, /余额不足/);
    if (action === 'region') await ui.select('genRegion', 'global');
    else if (action === 'input') {
      ui.el('key-minimax').value = 'offline-new-key';
      await ui.fire(ui.el('key-minimax'), 'input');
    } else {
      ui.el('key-minimax').value = 'offline-new-key';
      await ui.fire(ui.buttons('plats', action).find(button => button.getAttribute('data-id') === 'minimax'));
    }
    assert.equal(ui.el('key-check-minimax').textContent, '', action);
    assert.match(ui.el('key-check-vidu').textContent, /余额不足/);
    await ui.fire(ui.el('btnReload'));
    assert.equal(ui.el('key-check-minimax').textContent, '', action);
    assert.match(ui.el('key-check-vidu').textContent, /余额不足/);
  }
});

test('an older pending check cannot restore a result after credentials or region change', async () => {
  for (const action of ['clear', 'region']) {
    const pending = deferred();
    const ui = await page({ invoke: handler => handler === 'ui.testKey' ? pending.promise : undefined });
    await ui.fire(ui.buttons('plats', 'test')[0]);
    assert.match(ui.el('key-check-minimax').textContent, /正在检查连接/);
    if (action === 'region') await ui.select('genRegion', 'global');
    else await ui.fire(ui.buttons('plats', 'clear')[0]);
    pending.resolve({ ok: true, status: 'AUTHENTICATED', message: '旧凭据有效' });
    await flush();
    assert.equal(ui.el('key-check-minimax').textContent, '', action);
    await ui.fire(ui.el('btnReload'));
    assert.equal(ui.el('key-check-minimax').textContent, '', action);
  }
});

test('submission stays locked during refresh, preserves selected platform, and unlocks after failure', async () => {
  const pending = deferred();
  const ui = await page({ state: { platforms: [platform('minimax'), platform('vidu')] }, invoke: handler => handler === 'ui.generate' ? pending.promise : undefined });
  await ui.select('genPlatform', 'vidu');
  await ui.fire(ui.el('btnGen'));
  assert.equal(ui.el('btnGen').disabled, true);
  await ui.fire(ui.el('btnReload'));
  await ui.fire(ui.el('btnGen'));
  assert.equal(ui.el('genPlatform').value, 'vidu');
  assert.equal(ui.el('btnGen').disabled, true);
  assert.equal(generated(ui).length, 1);
  pending.reject(new Error('模拟提交失败'));
  await flush();
  assert.equal(ui.el('btnGen').disabled, false);
  assert.match(ui.el('genOut').textContent, /生成失败：模拟提交失败/);
});

test('frame and audio capabilities suppress stale values and submit the chosen audio setting', async () => {
  const ui = await page({ state: { platforms: [platform('minimax'), platform('zhipu', { capabilities: { frameInputs: true, keyframeInputs: false, audioControl: true } }), platform('libtv', { capabilities: { frameInputs: false, keyframeInputs: false, audioControl: true } }), platform('agnes', { capabilities: { frameInputs: true, keyframeInputs: true, audioControl: false } })] } });
  ui.el('imageUrl').value = 'https://example.net/first.png';
  ui.el('lastFrameUrl').value = 'https://example.net/last.png';
  ui.el('genAudio').checked = false;
  await ui.select('genPlatform', 'zhipu');
  assert.equal(ui.el('lastFrameUrl').disabled, true);
  assert.equal(ui.el('imageUrl').disabled, false);
  assert.equal(ui.el('genAspect').disabled, true);
  assert.match(ui.el('generationCapability').textContent, /比例由输出分辨率决定/);
  await ui.fire(ui.el('btnGen'));
  let args = generated(ui).at(-1).args;
  assert.equal(args.imageUrl, 'https://example.net/first.png');
  assert.equal('lastFrameUrl' in args, false);
  assert.equal('duration' in args, false);
  assert.equal('aspect' in args, false);
  assert.equal(args.size, ui.el('genResolution').value);
  assert.equal(args.withAudio, false);
  await ui.select('genPlatform', 'libtv');
  assert.equal(ui.el('genAspect').disabled, false);
  await ui.fire(ui.el('btnGen'));
  args = generated(ui).at(-1).args;
  assert.equal('imageUrl' in args, false);
  assert.equal('lastFrameUrl' in args, false);
  assert.equal(args.aspect, ui.el('genAspect').value);
  await ui.select('genPlatform', 'agnes');
  assert.equal(ui.el('genAudio').disabled, true);
  await ui.fire(ui.el('btnGen'));
  assert.equal('withAudio' in generated(ui).at(-1).args, false);
});

test('MiniMax regional resolutions and Max duration bounds update with model changes', async () => {
  const ui = await page();
  ui.el('genDuration').value = '4';
  await ui.select('genModel', 'MiniMax-H3-Max');
  assert.deepEqual(ui.el('genResolution').options.map(option => option.value), ['768P']);
  assert.equal(ui.el('genDuration').min, '5');
  assert.equal(ui.el('genDuration').value, '5');
  for (const invalid of ['4', '0', '', '5.5']) {
    ui.el('genDuration').value = invalid;
    await ui.fire(ui.el('btnGen'));
    assert.equal(generated(ui).length, 0, `duration ${JSON.stringify(invalid)} must be rejected`);
    assert.match(ui.el('toast').textContent, /5–15 秒的整数/);
  }
  await ui.select('genRegion', 'global');
  await ui.select('genModel', 'MiniMax-H3-Max-Turbo');
  assert.deepEqual(ui.el('genResolution').options.map(option => option.value), ['480P', '768P']);
  assert.equal(ui.el('genDuration').min, '5');
  await ui.select('genModel', 'MiniMax-H3');
  assert.equal(ui.el('genDuration').min, '4');
  assert.deepEqual(ui.el('genResolution').options.map(option => option.value), ['768P', '2K']);
});

test('Vidu 540p and RunningHub 480p are submitted unchanged and Vidu region save names Vidu', async () => {
  const ui = await page({ state: { platforms: [platform('vidu'), platform('runninghub-cn')] } });
  await ui.select('genRegion', 'global');
  assert.equal(ui.el('toast').textContent, 'Vidu 区域已保存');
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).at(-1).args.size, '540p');
  assert.equal(generated(ui).at(-1).args.region, 'global');
  await ui.select('genPlatform', 'runninghub-cn');
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).at(-1).args.size, '480p');
});

test('invalid frames and missing paired first frame prevent generation', async () => {
  const ui = await page({ state: { platforms: [platform('vidu')] } });
  ui.el('imageUrl').value = 'http://example.net/frame.png';
  await ui.fire(ui.el('btnGen'));
  assert.match(ui.el('toast').textContent, /首帧图片必须/);
  ui.el('imageUrl').value = '';
  ui.el('lastFrameUrl').value = 'https://example.net/last.png';
  await ui.fire(ui.el('btnGen'));
  assert.match(ui.el('toast').textContent, /同时填写/);
  assert.equal(generated(ui).length, 0);
});

test('session clear button sends an explicit empty session', async () => {
  const ui = await page();
  const clear = ui.buttons('plats', 'clearsess')[0];
  assert.ok(clear);
  assert.equal(ui.el('sess-minimax').getAttribute('placeholder'), 'Cookie 或 JSON（如 {"token":"…"}）');
  await ui.fire(ui.buttons('plats', 'savesess')[0]);
  assert.match(ui.el('toast').textContent, /Cookie 或 JSON/);
  await ui.fire(clear);
  const call = ui.calls.find(call => call.handler === 'ui.setSession');
  assert.equal(call.args.platform, 'minimax');
  assert.equal(call.args.session, '');
  assert.equal(ui.el('toast').textContent, '登录态已清除');
});

for (const shape of ['object', 'json-string']) {
  test(`browser capture consumes real detail.value ${shape} and pins evaluation to detail.tabs`, async () => {
    const ui = await page({ tools: { execute: (name, args) => {
      if (args.action === 'listTabs') return browserResult('listTabs', {activeTabId:'chosen',tabs:[{id:'other',url:'https://unrelated.test'},{id:'chosen',url:'https://example.com/login',active:true}]});
      assert.equal(args.tabId, 'chosen');
      const captured = vm.runInNewContext(args.script, {location:{href:'https://example.com/account'},document:{cookie:'fixture=session; token=offline'}});
      return browserResult('evaluate', {value:shape === 'object' ? captured : JSON.stringify(captured)});
    } } });
    await ui.fire(ui.buttons('plats', 'capture')[0]);
    const save = ui.calls.find(call => call.handler === 'tools.saveSession');
    assert.equal(save.args.platform, 'minimax');
    assert.equal(save.args.cookie, 'fixture=session; token=offline');
    assert.equal(ui.toolCalls.length, 2);
    assert.match(ui.el('capture-result-minimax').textContent,/Cookie 已加密保存/);
    assert.equal(ui.el('capture-result-minimax').textContent.includes('fixture=session'),false);
    await ui.advance(3000);
    await ui.fire(ui.el('btnReload'));
    assert.match(ui.el('capture-result-minimax').textContent,/Cookie 已加密保存/);
  });
}

for (const returnedUrl of ['http://example.com/account', 'https://example.com.evil.test/', 'https://other.example.com/', 'https://second.example/', 'https://example.com:8443/']) {
  test(`browser capture rejects changed or untrusted evaluation URL ${returnedUrl}`, async () => {
    const ui = await page({ state: { platforms: [platform('minimax', { sessionHosts: ['example.com', 'second.example'] })] }, tools: { execute: (name, args) => browserResult(args.action, args.action === 'listTabs' ? {activeTabId:'chosen',tabs:[{id:'chosen',url:'https://example.com'}]} : {value:{url:returnedUrl,cookie:'offline=value'}}) } });
    await ui.fire(ui.buttons('plats', 'capture')[0]);
    assert.equal(ui.calls.some(call => call.handler === 'tools.saveSession'), false);
    assert.match(ui.el('toast').textContent, /抓取失败.*页面已切换/);
  });
}

test('browser errors and partial results are surfaced without saving a session', async () => {
  for (const status of ['error', 'partial']) {
    const ui = await page({ tools: { execute: () => ({ status, code: 'TOOL_DENIED', message: '测试权限拒绝' }) } });
    await ui.fire(ui.buttons('plats', 'capture')[0]);
    assert.match(ui.el('toast').textContent, /抓取失败：浏览器读取：测试权限拒绝/);
    assert.equal(ui.calls.some(call => call.handler === 'tools.saveSession'), false);
  }
});

test('capture refuses untrusted or ambiguous tabs before evaluating and rejects cookie-only results', async () => {
  for (const tabs of [[{ id: 'untrusted', url: 'https://example.com.evil.test' }], [{ id: 'first', url: 'https://example.com/1' }, { id: 'second', url: 'https://example.com/2' }]]) {
    const ui = await page({ tools: { execute: () => browserResult('listTabs', {tabs}) } });
    await ui.fire(ui.buttons('plats', 'capture')[0]);
    assert.equal(ui.toolCalls.length, 1);
    assert.equal(ui.calls.some(call => call.handler === 'tools.saveSession'), false);
  }
  const ui = await page({ tools: { execute: (name, args) => browserResult(args.action, args.action === 'listTabs' ? {tabs:[{id:'unique',url:'https://example.com'}]} : {value:'offline=cookie-only'}) } });
  await ui.fire(ui.buttons('plats', 'capture')[0]);
  assert.equal(ui.toolCalls[1].args.tabId, 'unique');
  assert.equal(ui.calls.some(call => call.handler === 'tools.saveSession'), false);
});

test('the observed Liblib HTTPS browser envelope reaches saveSession without reading top-level metadata as the value', async () => {
  const url = 'https://www.liblib.art/inspiration';
  const ui = await page({state:{platforms:[platform('liblib',{sessionHosts:['www.liblib.art'],canGenerate:false})]},tools:{execute:(name,args) => {
    if (args.action === 'listTabs') return browserResult('listTabs',{tabs:[{id:'tab-1',url,loading:false,active:true}],activeTabId:'tab-1'},{tabId:'tab-1',url});
    assert.equal(args.tabId,'tab-1');
    return browserResult('evaluate',{value:{url,cookie:'offline-liblib-cookie'}},{tabId:'tab-1',url});
  }}});
  await ui.fire(ui.buttons('plats','capture')[0]);
  assert.equal(ui.calls.find(call => call.handler === 'tools.saveSession').args.cookie,'offline-liblib-cookie');
  assert.match(ui.el('capture-result-liblib').textContent,/已加密保存/);
});

test('capture distinguishes empty cookies, encrypted-store errors and browser-level errors', async () => {
  for (const mode of ['empty','store-error','browser-error','malformed']) {
    const ui = await page({tools:{execute:(name,args) => {
      if (mode === 'browser-error') return browserResult(args.action,null,{ok:false,error:{code:'TAB_CLOSED',message:'标签已关闭'}});
      if (mode === 'malformed') return browserResult('listTabs',{});
      if (args.action === 'listTabs') return browserResult(args.action,{tabs:[{id:'chosen',url:'https://example.com',active:true}],activeTabId:'chosen'});
      return browserResult(args.action,{value:{url:'https://example.com/account',cookie:mode === 'empty' ? '' : 'offline-cookie'}});
    }},invoke:handler => {
      if (mode === 'store-error' && handler === 'tools.saveSession') throw new Error('加密存储读取失败');
    }});
    await ui.fire(ui.buttons('plats','capture')[0]);
    const text = ui.el('capture-result-minimax').textContent;
    assert.match(text,mode === 'empty' ? /读取 Cookie.*HttpOnly/ : mode === 'store-error' ? /保存凭据.*加密存储/ : mode === 'browser-error' ? /浏览器读取.*标签已关闭/ : /未返回标签列表/);
    if (mode !== 'store-error') assert.equal(ui.calls.some(call => call.handler === 'tools.saveSession'),false);
    await ui.advance(3000);
    await ui.fire(ui.el('btnReload'));
    assert.equal(ui.el('capture-result-minimax').textContent,text);
  }
});

test('mismatched pages report only hostnames and retain HTTPS and exact-host checks', async () => {
  const privateUrl = 'https://wrong.example/path?token=do-not-display';
  const ui = await page({tools:{execute:() => browserResult('listTabs',{tabs:[{id:'chosen',url:privateUrl,active:true}],activeTabId:'chosen'})}});
  await ui.fire(ui.buttons('plats','capture')[0]);
  const text = ui.el('capture-result-minimax').textContent;
  assert.match(text,/https:\/\/wrong.example/);
  assert.match(text,/允许主机：example.com/);
  assert.equal(text.includes('do-not-display'),false);
  assert.equal(ui.toolCalls.length,1);
});

test('Vidu Fast requires a first frame and restricts resolution and tail controls', async () => {
  const ui = await page({state:{platforms:[platform('vidu')]}});
  await ui.select('genModel','viduq3-pro-fast');
  assert.deepEqual(ui.el('genResolution').options.map(option => option.value),['720p','1080p']);
  assert.equal(ui.el('lastFrameUrl').disabled,true);
  await ui.fire(ui.el('btnGen'));
  assert.match(ui.el('toast').textContent,/必须提供单张首帧/);
  assert.equal(generated(ui).length,0);
  ui.el('imageUrl').value = 'https://images.example/start.png';
  await ui.fire(ui.el('imageUrl'),'input');
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).at(-1).args.model,'viduq3-pro-fast');
  assert.equal(generated(ui).at(-1).args.size,'720p');
  assert.equal('lastFrameUrl' in generated(ui).at(-1).args,false);
});

test('Vidu text and image prompt limits and LibTV aspect controls follow their adapter constraints', async () => {
  const ui = await page({state:{platforms:[platform('vidu'),platform('libtv')]}});
  assert.equal(ui.el('prompt').maxLength,5000);
  ui.el('prompt').value = 'x'.repeat(5001);
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).length,0);
  ui.el('imageUrl').value = 'https://images.example/start.png';
  await ui.fire(ui.el('imageUrl'),'input');
  assert.equal(ui.el('prompt').maxLength,20000);
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).length,1);
  await ui.select('genPlatform','libtv');
  assert.equal(ui.el('prompt').maxLength,2000);
  assert.deepEqual(ui.el('genAspect').options.filter(option => !option.hidden).map(option => option.value),['9:16','16:9','1:1']);
  await ui.fire(ui.el('btnGen'));
  assert.equal(generated(ui).length,1);
});

test('recording failures preserve the upstream task ID and explain that creation already happened', async () => {
  const ui = await page({invoke:handler => handler === 'ui.generate' ? {ok:false,status:'RECORD_ERROR',taskId:'already-created',message:'不要重复提交生成'} : undefined});
  await ui.fire(ui.el('btnGen'));
  assert.match(ui.el('genOut').textContent,/任务已创建，本地保存失败.*already-created.*不要重复提交/);
  assert.equal(generated(ui).length,1);
});

test('browser approval displays protocol fields and only resolves after an explicit click', async () => {
  const pending = deferred();
  const ui = await page({ tools: {
    execute: () => pending.promise,
    pending: () => ({ approval: { id: 'approval-1', toolName: 'browser', title: '打开登录页', summary: '需要导航', details: '平台页面', argsPreview: '{"action":"navigate"}' } }),
    resolve: (id, choice) => { pending.resolve(browserResult('navigate', {})); },
  } });
  await ui.fire(ui.buttons('plats', 'login')[0]);
  await ui.advance(350);
  assert.equal(ui.el('approvalPanel').classList.contains('hidden'), false);
  assert.match(ui.el('approvalDetails').textContent, /工具：browser\n打开登录页\n需要导航\n平台页面\n/);
  assert.equal(ui.resolutions.length, 0);
  await ui.fire(ui.el('approvalAllow'));
  assert.deepEqual(ui.resolutions, [{ id: 'approval-1', choice: 'once' }]);
  assert.equal(ui.el('approvalPanel').classList.contains('hidden'), true);
  await ui.advance(3000);
  assert.equal(ui.timerCount(), 0);
});

test('rejecting approval and timing out both clean up UI and permit a later call', async () => {
  for (const mode of ['reject', 'timeout', 'settled']) {
    const pending = deferred();
    let first = true;
    const ui = await page({ tools: {
      execute: () => { if (first) { first = false; return pending.promise; } return browserResult('navigate', {}); },
      pending: () => ({ approval: { id: 'approval-cleanup', toolName: 'browser', title: '等待操作' } }),
      resolve: () => pending.resolve({ status: 'error', code: 'TOOL_USER_REJECTED' }),
    } });
    await ui.fire(ui.buttons('plats', 'login')[0]);
    await ui.advance(350);
    if (mode === 'reject') await ui.fire(ui.el('approvalReject'));
    else if (mode === 'settled') { pending.resolve({ status: 'error', message: '宿主审批过期' }); await flush(); }
    else await ui.advance(60000);
    assert.equal(ui.el('approvalPanel').classList.contains('hidden'), true, mode);
    assert.match(ui.el('toast').textContent, mode === 'reject' ? /拒绝/ : mode === 'settled' ? /过期/ : /超时/);
    const count = ui.resolutions.length;
    await ui.fire(ui.el('approvalAllow'));
    assert.equal(ui.resolutions.length, count, mode);
    await ui.fire(ui.buttons('plats', 'login')[0]);
    assert.equal(ui.toolCalls.length, 2, mode);
    await ui.advance(3000);
    assert.equal(ui.timerCount(), 0, mode);
  }
});

test('all recent tasks expose IDs, progress, resumable actions, and copyable local files', async () => {
  const tasks = Array.from({ length: 10 }, (_, i) => ({ platform: 'vidu', taskId: `task-${i}`, status: i === 0 ? 'SUCCESS' : ['PROCESSING', 'POLL_ERROR', 'DOWNLOAD_ERROR', 'DOWNLOADING'][i % 4], progress: i * 10 }));
  tasks[0].files = ['/workspace/video & final.mp4'];
  tasks[0].episode_id='E01';
  tasks[0].scene_id='S02';
  tasks[0].shot_id='SH03';
  tasks[0].mode='first-last-frame';
  tasks[0].prompt='<script>cinematic shot</script>';
  const ui = await page({ state: { tasks } });
  for (const task of tasks) assert.ok(ui.el('tasks').textContent.includes(`任务 ID：${task.taskId}`));
  assert.match(ui.el('tasks').textContent, /进度：90/);
  assert.match(ui.el('tasks').textContent, /集 E01 · 场 S02 · 镜 SH03/);
  assert.match(ui.el('tasks').textContent, /模式：first-last-frame/);
  assert.equal(ui.el('tasks').innerHTML.includes('<script>'),false);
  assert.equal(ui.el('tasks').innerHTML.includes('&lt;script&gt;'),true);
  const retry = ui.buttons('tasks', 'pollTask').find(button => button.getAttribute('data-task-id') === 'task-2');
  assert.equal(retry.textContent, '重试下载');
  await ui.fire(retry);
  assert.equal(ui.calls.find(call => call.handler === 'ui.poll').args.waitSeconds, 0);
  await ui.fire(ui.buttons('tasks', 'copyPath')[0]);
  assert.deepEqual(ui.clipboard, ['/workspace/video & final.mp4']);
});

test('task retries distinguish query, download, generation failures and cached success', async () => {
  for (const [status, expected] of [['POLL_ERROR', /查询失败，可重试/], ['DOWNLOAD_ERROR', /下载失败，可重试下载/], ['FAIL', /生成失败/], ['SUCCESS', /已复用本地成片/]]) {
    const pending = deferred();
    const task = { platform: 'vidu', taskId: 'retry-me', status: 'DOWNLOAD_ERROR', message: '前次下载失败' };
    const ui = await page({ state: { tasks: [task] }, invoke: handler => handler === 'ui.poll' ? pending.promise : undefined });
    const button = ui.buttons('tasks', 'pollTask')[0];
    await ui.fire(button);
    await ui.fire(ui.el('btnReload'));
    await ui.fire(ui.buttons('tasks', 'pollTask')[0]);
    assert.equal(ui.calls.filter(call => call.handler === 'ui.poll').length, 1);
    if (status === 'SUCCESS') ui.current.tasks = [{ ...task, status, files: ['/workspace/cached.mp4'] }];
    pending.resolve({ status, ok: status === 'SUCCESS', cached: status === 'SUCCESS', message: '离线原因' });
    await flush();
    assert.match(ui.el('toast').textContent, expected);
    if (status === 'SUCCESS') {
      assert.equal(ui.buttons('tasks', 'pollTask').length, 0);
      await ui.fire(ui.buttons('tasks', 'copyPath')[0]);
      assert.deepEqual(ui.clipboard, ['/workspace/cached.mp4']);
    } else assert.equal(ui.buttons('tasks', 'pollTask')[0].disabled, false);
  }
});
