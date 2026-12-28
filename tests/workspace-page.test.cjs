'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const vm = require('node:vm');
const path = require('node:path');

function element(id) {
  const listeners = {};
  return {
    id, value: '', hidden: false, dataset: {}, style: {}, listeners,
    addEventListener(type, handler) { (listeners[type] ||= []).push(handler); },
    setAttribute() {}, removeAttribute() {}, classList: { toggle() {} },
    querySelector(selector) { return selector.includes('edge') ? {innerHTML: ''} : null; },
    querySelectorAll() { return []; },
    insertAdjacentHTML() {},
    get innerHTML() { return this._html || ''; },
    set innerHTML(value) { this._html = String(value); },
    matches() { return false; },
  };
}

test('workspace loads project state, switches projects, creates nodes and saves without losing fields', async () => {
  const ids = new Map();
  for (const id of ['stageStrip', 'assetList', 'canvasSurface', 'addTextNode', 'addCharacterNode', 'addSceneNode', 'addShotNode', 'addAudioNode', 'addDirectorNode', 'projectTitle', 'projectSelect', 'canvasZoom', 'connectNodes', 'saveProject', 'newProject', 'fitCanvas']) ids.set(id, element(id));
  const document = {
    activeElement: null,
    listeners: {},
    getElementById(id) { return ids.get(id) || null; },
    addEventListener(type, handler) { (this.listeners[type] ||= []).push(handler); },
    createElement() { return element('created'); },
  };
  const calls = [];
  const state = {canvas: {nodes: [], edges: [], viewport: {zoom: 1}}, project: {title: '旧项目'}, keep: {value: 7}};
  const invoke = async (handler, args = {}) => {
    calls.push({handler, args});
    if (handler === 'jingju.tools.projectList') return {projects: [{id: 'default', title: '默认项目'}, {id: 'second', title: '第二项目'}]};
    if (handler === 'jingju.tools.projectGet') return {exists: true, state: args.projectId === 'second' ? {...state, project: {title: '第二项目'}} : state};
    if (handler === 'jingju.tools.projectSet') return {saved: true};
    if (handler === 'jingju.tools.projectGet') return {exists: false, state};
    return {};
  };
  let uuid = 0;
  const sandbox = {
    document,
    console,
    setTimeout: callback => { callback(); return 1; },
    clearTimeout() {},
    Date,
    JSON,
    Math,
    Object,
    Array,
    String,
    Number,
    Set,
    Promise,
  };
  sandbox.window = sandbox;
  sandbox.window.crypto = {randomUUID: () => 'fixed-' + (++uuid)};
  sandbox.addEventListener = () => {};
  sandbox.scrollTo = () => {};
  sandbox.confirm = () => true;
  sandbox.prompt = () => '新资产';
  sandbox.$ = id => document.getElementById(id);
  sandbox.esc = value => String(value);
  sandbox.toast = () => {};
  sandbox.invoke = invoke;
  sandbox.jj = {};
  sandbox.state = {};
  sandbox.navigate = () => {};
  sandbox.chooseService = () => {};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname, '..', 'src', 'assets', 'workspace.js'), 'utf8'), sandbox);
  await sandbox.window.renderWorkspace();
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.handler === 'jingju.tools.projectList'));
  assert.ok(calls.some(call => call.handler === 'jingju.tools.projectGet' && call.args.projectId === 'default'));
  assert.equal(sandbox.jj.project.keep.value, 7);
  const add = ids.get('addTextNode').listeners.click[0];
  add({currentTarget: ids.get('addTextNode'), target: ids.get('addTextNode')});
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sandbox.jj.project.canvas.nodes.length, 1);
  assert.equal(sandbox.jj.project.canvas.nodes[0].type, 'text');
  assert.match(ids.get('canvasSurface').innerHTML, /data-delete-node-id="node-fixed-1"/);
  const addCharacter = ids.get('addCharacterNode').listeners.click[0];
  addCharacter({currentTarget: ids.get('addCharacterNode'), target: ids.get('addCharacterNode')});
  const [firstNode, secondNode] = sandbox.jj.project.canvas.nodes;
  sandbox.jj.project.canvas.edges.push({id:'edge-1',from:firstNode.id,to:secondNode.id});
  sandbox.window.renderWorkspace();
  const deleteTarget = {
    dataset:{workspaceAction:'delete',deleteNodeId:firstNode.id},
    hasAttribute(name) { return name === 'data-workspace-action'; },
    closest() { return this; },
  };
  document.listeners.click[0]({target:deleteTarget});
  assert.equal(sandbox.jj.project.canvas.nodes.length, 1);
  assert.equal(sandbox.jj.project.canvas.nodes[0].id, secondNode.id);
  assert.equal(sandbox.jj.project.canvas.edges.length, 0);
  await new Promise(resolve => setImmediate(resolve));
  const saved = calls.filter(call => call.handler === 'jingju.tools.projectSet').at(-1);
  assert.ok(saved);
  assert.equal(saved.args.projectId, 'default');
  assert.equal(saved.args.state.project.title, '旧项目');
  assert.equal(saved.args.state.canvas.nodes.length, 1);
  assert.equal(saved.args.state.canvas.edges.length, 0);
  sandbox.jj.project.assets = [{id:'old-asset',name:'旧素材',kind:'character'}];
  sandbox.jj.project.progress.approved_stages = ['story'];
  const create = ids.get('newProject').listeners.click[0];
  create({currentTarget:ids.get('newProject'),target:ids.get('newProject')});
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(sandbox.jj.project.assets.length, 0);
  assert.equal(sandbox.jj.project.progress.approved_stages.length, 0);
  const newProjectSave = calls.filter(call => call.handler === 'jingju.tools.projectSet').at(-1);
  assert.match(newProjectSave.args.projectId, /^p-/);
  assert.equal(newProjectSave.args.state.assets.length, 0);
  assert.equal(newProjectSave.args.state.canvas.nodes.length, 0);
  const select = ids.get('projectSelect').listeners.change[0];
  select({currentTarget: {value: 'second'}});
  await new Promise(resolve => setImmediate(resolve));
  await new Promise(resolve => setImmediate(resolve));
  assert.ok(calls.some(call => call.handler === 'jingju.tools.projectGet' && call.args.projectId === 'second'));
  assert.equal(sandbox.jj.project.project.title, '第二项目');
});
