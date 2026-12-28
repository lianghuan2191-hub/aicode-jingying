'use strict';

/* 鲸影 2.0 · 接口与工具页控件
   依赖 studio.js 提供的全局 jj（jingju 配置状态）、load()、useProfile(kind, id)，
   以及平台全局 invoke/esc/toast/$。 */

var sv = { bound: false, config: null, mode: 'image', dirty: false, models: [], profileId: null };

function svEl(id) { return $(id); }

function svSay(id, text, isError) {
  var node = svEl(id);
  if (!node) return;
  node.textContent = text || '';
  node.classList.toggle('error', Boolean(isError));
}

function svToast(text) { if (typeof toast === 'function') toast(text); }

function svEsc(value) { return typeof esc === 'function' ? esc(value) : String(value == null ? '' : value); }

function svClone(value) { return JSON.parse(JSON.stringify(value)); }

function svConfig() {
  var shared = typeof jj !== 'undefined' && jj && typeof jj === 'object' ? (jj.config || jj.jingju) : null;
  if (shared && shared.image && shared.video && shared.audio) return shared;
  if (sv.config && sv.config.image && sv.config.video && sv.config.audio) return sv.config;
  return null;
}

function svRemember(config) {
  sv.config = config;
  if (typeof jj !== 'undefined' && jj && typeof jj === 'object') jj.config = config;
}

function svSetDirty(dirty) {
  sv.dirty = dirty;
  var node = svEl('dirty');
  if (node) node.textContent = dirty ? '有未保存修改' : '';
}

function svKind() { return sv.mode === 'comfy' ? 'comfy' : sv.mode; }

function svGroup(kind) {
  var c = svConfig();
  return c && c[kind] ? c[kind] : null;
}

function svActive(kind) {
  var g = svGroup(kind);
  if (!g) return null;
  var id = svEl('profile') ? svEl('profile').value : '';
  return g.profiles.find(function (p) { return p.id === id; }) || g.profiles.find(function (p) { return p.id === g.activeId; }) || g.profiles[0] || null;
}

function svDefaultProfile(kind) {
  return {
    name: '',
    endpoint: '',
    model: '',
    modelsEndpoint: '',
    statusEndpoint: '',
    authHeader: 'Authorization',
    authPrefix: 'Bearer ',
    modelFilter: '',
    requestTemplate: kind === 'image'
      ? { model: '{{model}}', prompt: '{{prompt}}', size: '{{size}}', n: '{{n}}' }
      : kind === 'audio'
        ? { model: '{{model}}', prompt: '{{prompt}}', seconds: '{{seconds}}', voice: '{{voice}}', format: '{{format}}' }
        : { model: '{{model}}', prompt: '{{prompt}}', seconds: '{{seconds}}', size: '{{size}}', first_frame: '{{source_image}}' },
    response: { url: 'data.*.url', base64: 'data.*.b64_json', taskId: 'id', status: 'status' }
  };
}

function svFields() {
  return [['p-name', 'name'], ['p-endpoint', 'endpoint'], ['p-model', 'model'],
    ['p-statusEndpoint', 'statusEndpoint'], ['p-modelsEndpoint', 'modelsEndpoint'],
    ['p-modelFilter', 'modelFilter'], ['p-authHeader', 'authHeader'], ['p-authPrefix', 'authPrefix']];
}

function svJsonField(id, label) {
  var node = svEl(id);
  var raw = node ? node.value.trim() : '';
  if (!raw) throw new Error(label + '不能为空');
  var value;
  try { value = JSON.parse(raw); } catch (e) { throw new Error(label + '不是合法 JSON'); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(label + '必须是 JSON 对象');
  return value;
}

function svCollect() {
  var out = {};
  svFields().forEach(function (pair) {
    var node = svEl(pair[0]);
    if (node) out[pair[1]] = node.value;
  });
  out.requestTemplate = svJsonField('p-template', '请求模板');
  out.response = svJsonField('p-response', '响应字段映射');
  return out;
}

function svKeys() {
  var node = svEl('p-keys');
  var text = node ? node.value : '';
  if (!text.trim()) return undefined;
  return text.split(/\r?\n/).map(function (line) { return line.trim(); }).filter(Boolean);
}

function svItem(p) {
  return {
    id: p.id, name: p.name, endpoint: p.endpoint, model: p.model,
    modelsEndpoint: p.modelsEndpoint, statusEndpoint: p.statusEndpoint,
    authHeader: p.authHeader, authPrefix: p.authPrefix, modelFilter: p.modelFilter,
    requestTemplate: p.requestTemplate, response: p.response
  };
}

function svRenderModes() {
  [['edit-image', 'image'], ['edit-video', 'video'], ['edit-audio', 'audio'], ['edit-comfy', 'comfy']].forEach(function (pair) {
    var node = svEl(pair[0]);
    if (node) node.setAttribute('aria-pressed', String(sv.mode === pair[1]));
  });
}

function svFillProfile(profile) {
  if (!profile) return;
  sv.profileId = profile.id;
  svFields().forEach(function (pair) {
    var node = svEl(pair[0]);
    if (node) node.value = profile[pair[1]] == null ? '' : String(profile[pair[1]]);
  });
  var tpl = svEl('p-template');
  if (tpl) tpl.value = JSON.stringify(profile.requestTemplate || {}, null, 2);
  var resp = svEl('p-response');
  if (resp) resp.value = JSON.stringify(profile.response || {}, null, 2);
  var keys = svEl('p-keys');
  if (keys) keys.value = '';
  var info = svEl('keyInfo');
  if (info) info.textContent = profile.keysCount ? '已保存 ' + profile.keysCount + ' 个 Key；留空保留原值' : '尚未保存 Key';
  var def = svEl('isDefault');
  var group = svGroup(sv.mode);
  if (def && group) def.checked = group.activeId === profile.id;
  var fail = svEl('failover');
  if (fail && group) fail.checked = group.failover === true;
  var list = svEl('modelList');
  if (list) { list.hidden = true; list.innerHTML = ''; }
  var tip = svEl('templateTip');
  if (tip) tip.textContent = sv.mode === 'audio' ? '可用变量：model、prompt、text、seconds、voice、format、size。' : '可用变量：model、prompt、size、n、seconds、source_image、image_urls、negative_prompt、seed。';
}

function svRenderProfiles() {
  var group = svGroup(sv.mode);
  var select = svEl('profile');
  if (!group || !select) return;
  var selectedId = select.value;
  select.innerHTML = group.profiles.map(function (p) {
    var label = (p.name || p.id) + (p.keysCount ? '' : '（无 Key）');
    return '<option value="' + svEsc(p.id) + '">' + svEsc(label) + '</option>';
  }).join('');
  var active = group.profiles.find(function (p) { return p.id === group.activeId; }) || group.profiles[0];
  if (active) select.value = group.profiles.some(function (p) { return p.id === selectedId; }) ? selectedId : active.id;
  svFillProfile(svActive(sv.mode));
}

function svRenderComfy() {
  var config = svConfig();
  var group = config ? config.comfy : null;
  var url = svEl('comfyUrl');
  if (url && group) url.value = group.baseUrl || '';
  var key = svEl('comfyKey');
  if (key) key.value = '';
  var clear = svEl('clearComfy');
  if (clear) clear.disabled = !(group && group.hasKey);
}

function svRenderTools() {
  var config = svConfig();
  if (!config) return;
  var dir = svEl('outputDir');
  if (dir && document.activeElement !== dir) dir.value = config.outputDir || '';
  var media = svEl('mediaDir');
  if (media) media.textContent = '当前保存目录：' + (config.outputDir || '未设置') + '（相对路径位于当前工作区）';
}

function svRenderAll() {
  var config = svConfig();
  var editor = svEl('editor');
  if (editor) editor.disabled = !config;
  svRenderModes();
  var isComfy = sv.mode === 'comfy';
  var panel = svEl('profilePanel');
  var comfy = svEl('comfyPanel');
  if (panel) panel.hidden = isComfy;
  if (comfy) comfy.hidden = !isComfy;
  if (config && isComfy) svRenderComfy();
  else if (config) svRenderProfiles();
  svRenderTools();
  var use = svEl('useProfile');
  if (use) use.disabled = !config || isComfy;
  svSetDirty(sv.dirty);
}

async function svLoadConfig() {
  try {
    var config = await invoke('jingju.ui.getConfig', {});
    svRemember(config);
    svRenderAll();
    return config;
  } catch (error) {
    svSay('profileLine', '接口配置读取失败：' + (error && error.message ? error.message : error), true);
    return null;
  }
}

async function renderServices() {
  svBind();
  var config = svConfig();
  if (sv.dirty) { svRenderTools(); return config; }
  if (config) { svRenderAll(); return config; }
  return await svLoadConfig();
}

async function svSaveKind(kind, profiles, activeId, failover) {
  var payload = {};
  payload[kind] = { profiles: profiles, activeId: activeId, failover: failover === true };
  var config = await invoke('jingju.ui.saveConfig', payload);
  svRemember(config);
  svSetDirty(false);
  svRenderAll();
  return config;
}

async function svSaveProfile() {
  var kind = svKind();
  svSay('profileLine', '正在保存…');
  try {
    if (kind === 'comfy') {
      var baseUrl = svEl('comfyUrl') ? svEl('comfyUrl').value.trim() : '';
      if (!baseUrl) throw new Error('请填写 ComfyUI 服务地址');
      var payload = { comfy: { baseUrl: baseUrl } };
      var key = svEl('comfyKey') ? svEl('comfyKey').value.trim() : '';
      if (key) payload.comfy.apiKey = key;
      var config = await invoke('jingju.ui.saveConfig', payload);
      svRemember(config);
      svSetDirty(false);
      svRenderAll();
      svSay('profileLine', 'ComfyUI 设置已保存');
      return;
    }
    var group = svGroup(kind);
    if (!group) throw new Error('配置尚未载入');
    var active = svActive(kind);
    if (!active) throw new Error('请先选择接口');
    var collected = svCollect();
    if (!collected.endpoint) throw new Error('请填写生成地址');
    var keys = svKeys();
    var profiles = group.profiles.map(function (p) {
      if (p.id !== active.id) return svItem(p);
      var next = { id: p.id };
      Object.keys(svItem(p)).forEach(function (field) { next[field] = p[field]; });
      Object.keys(collected).forEach(function (field) { next[field] = collected[field]; });
      next.name = String(collected.name || '').trim() || p.name || '配置';
      if (keys !== undefined) next.keys = keys;
      return next;
    });
    var isDefault = svEl('isDefault') ? svEl('isDefault').checked : false;
    var failover = svEl('failover') ? svEl('failover').checked : false;
    await svSaveKind(kind, profiles, isDefault ? active.id : group.activeId, failover);
    svSetDirty(false);
    svSay('profileLine', '已保存' + (keys !== undefined ? '，并更新 Key' : ''));
  } catch (error) {
    svSay('profileLine', '保存失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svAddProfile() {
  var kind = svKind();
  if (kind === 'comfy') return;
  if (sv.dirty) { svSay('profileLine', '请先保存当前修改再新增接口', true); return; }
  var group = svGroup(kind);
  if (!group) return;
  if (group.profiles.length >= 20) { svSay('profileLine', '每类最多 20 个接口', true); return; }
  var base = svDefaultProfile(kind);
  var profile = { id: 'p' + Math.random().toString(36).slice(2, 10), name: '配置 ' + (group.profiles.length + 1) };
  Object.keys(base).forEach(function (field) { profile[field] = base[field]; });
  var profiles = group.profiles.map(svItem).concat([profile]);
  try {
    await svSaveKind(kind, profiles, group.activeId, group.failover);
    var select = svEl('profile');
    if (select) select.value = profile.id;
    svFillProfile(svActive(kind));
    svSay('profileLine', '已新增接口，请填写地址与 Key 后保存');
  } catch (error) {
    svSay('profileLine', '新增失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svDuplicate() {
  var kind = svKind();
  if (sv.dirty) { svSay('profileLine', '请先保存当前修改再复制接口', true); return; }
  var group = svGroup(kind);
  var active = svActive(kind);
  if (!group || !active) return;
  if (group.profiles.length >= 20) { svSay('profileLine', '每类最多 20 个接口', true); return; }
  var copy = svItem(active);
  copy.id = 'p' + Math.random().toString(36).slice(2, 10);
  copy.name = (active.name || '配置') + ' 副本';
  var profiles = group.profiles.map(svItem).concat([svClone(copy)]);
  try {
    await svSaveKind(kind, profiles, group.activeId, group.failover);
    var select = svEl('profile');
    if (select) select.value = copy.id;
    svFillProfile(svActive(kind));
    svSay('profileLine', '已复制接口；Key 不随复制迁移');
  } catch (error) {
    svSay('profileLine', '复制失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svRemove() {
  var kind = svKind();
  if (sv.dirty) { svSay('profileLine', '请先保存当前修改再删除接口', true); return; }
  var group = svGroup(kind);
  var active = svActive(kind);
  if (!group || !active) return;
  if (group.profiles.length <= 1) { svSay('profileLine', '每类至少保留一个接口', true); return; }
  if (!window.confirm('删除接口「' + (active.name || active.id) + '」及其已保存的 Key？')) return;
  var profiles = group.profiles.filter(function (p) { return p.id !== active.id; }).map(svItem);
  try {
    await svSaveKind(kind, profiles, group.activeId === active.id ? profiles[0].id : group.activeId, group.failover);
    svSay('profileLine', '已删除接口，其 Key 一并移除');
  } catch (error) {
    svSay('profileLine', '删除失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svClearKey() {
  var kind = svKind();
  var active = kind === 'comfy' ? null : svActive(kind);
  if (kind !== 'comfy' && !active) return;
  if (!window.confirm(kind === 'comfy' ? '清空 ComfyUI Key？' : '清空接口「' + (active.name || active.id) + '」的 Key？')) return;
  try {
    if (kind === 'comfy') await invoke('jingju.ui.clearKey', { kind: 'comfy' });
    else await invoke('jingju.ui.clearKey', { kind: kind, profileId: active.id });
    svToast('Key 已清除');
    await svLoadConfig();
  } catch (error) {
    svSay('profileLine', '清空失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svLoadModels() {
  var kind = svKind();
  var group = svGroup(kind);
  var active = svActive(kind);
  if (!group || !active) return;
  var select = svEl('modelList');
  try {
    var draft = {};
    ['endpoint', 'modelsEndpoint', 'authHeader', 'authPrefix', 'modelFilter'].forEach(function (field) {
      var node = svEl('p-' + field);
      if (node) draft[field] = node.value;
    });
    var args = { kind: kind, profileId: active.id, profile: draft };
    var first = svKeys();
    if (first && first.length) args.apiKey = first[0];
    var result = await invoke('jingju.ui.listModels', args);
    var models = (result && result.models) || [];
    if (!models.length) { if (select) select.hidden = true; svSay('profileLine', '模型列表为空' + (result && result.filteredBy ? '（已按“' + result.filteredBy + '”过滤）' : '')); return; }
    if (select) {
      select.innerHTML = models.map(function (item) {
        return '<option value="' + svEsc(item.id) + '">' + svEsc(item.id === item.name ? item.id : item.id + ' · ' + item.name) + '</option>';
      }).join('');
      select.hidden = false;
    }
    svSay('profileLine', '已加载 ' + models.length + ' 个模型；选择后记得保存');
  } catch (error) {
    if (select) select.hidden = true;
    svSay('profileLine', '加载模型失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svCheck() {
  var kind = svKind();
  svSay('profileLine', '正在检查连接…');
  try {
    if (kind === 'comfy') {
      var comfy = await invoke('jingju.ui.testConnection', { kind: 'comfy' });
      svSay('profileLine', 'ComfyUI 在线：' + (comfy && comfy.baseUrl ? comfy.baseUrl : ''));
      return;
    }
    var active = svActive(kind);
    if (!active) throw new Error('请先选择接口');
    if (sv.dirty) svSay('profileLine', '有未保存修改，本次检查使用已保存配置…');
    var result = await invoke('jingju.ui.testConnection', { kind: kind, profileId: active.id });
    var text = (result && result.message) || '连接检查完成';
    if (result && result.keysCount) text += '（' + result.keysCount + ' 个 Key）';
    svSay('profileLine', text, result?.ok === false);
  } catch (error) {
    svSay('profileLine', '检查失败：' + (error && error.message ? error.message : error), true);
  }
}

function svUse() {
  if (sv.mode === 'comfy') { svToast('请选择图片或视频接口用于创作'); return; }
  var active = svActive(sv.mode);
  if (!active) { svToast('请先选择接口'); return; }
  if (sv.dirty) { svToast('有未保存修改，请先保存设置再用于创作'); return; }
  if (typeof useProfile === 'function') {
    try { useProfile(sv.mode, active.id); } catch (error) { svToast('切换失败：' + (error && error.message ? error.message : error)); }
    return;
  }
  if (typeof jj !== 'undefined' && jj && typeof jj === 'object') jj.active = { kind: sv.mode, id: active.id };
  svToast('已选择 ' + (active.name || active.id) + '，回到「创作」使用');
}

function svSetMode(mode) {
  if (sv.mode === mode) return;
  if (sv.dirty && !window.confirm('放弃当前未保存的修改并切换类别？')) return;
  sv.mode = mode;
  svSetDirty(false);
  svSay('profileLine', '');
  svRenderAll();
}

async function svLoadResource() {
  var select = svEl('resource');
  var name = select ? select.value : '';
  if (!name) return;
  svSay('resourceLine', '读取中…');
  try {
    var result = await invoke('jingju.ui.resources', { name: name });
    var body = svEl('resourceBody');
    var text = svEl('resourceText');
    if (text) text.value = (result && result.content) || '';
    if (body) body.hidden = false;
    var copy = svEl('copyResource');
    if (copy) copy.disabled = false;
    svSay('resourceLine', '');
  } catch (error) {
    svSay('resourceLine', '读取失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svCopyText(text) {
  try {
    if (window.aicode && aicode.clipboard && aicode.clipboard.write) await aicode.clipboard.write(text);
    else await navigator.clipboard.writeText(text);
    svToast('已复制');
  } catch (error) {
    svToast('复制失败：' + (error && error.message ? error.message : error));
  }
}

async function svSaveOutput() {
  var dir = svEl('outputDir') ? svEl('outputDir').value.trim() : '';
  if (!dir) { svSay('outputLine', '保存目录不能为空', true); return; }
  try {
    var config = await invoke('jingju.ui.saveConfig', { outputDir: dir });
    svRemember(config);
    svRenderTools();
    svSay('outputLine', '保存位置已更新');
  } catch (error) {
    svSay('outputLine', '保存失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svExport() {
  var node = svEl('transfer');
  try {
    var result = await invoke('jingju.ui.exportConfig', {});
    if (node) node.value = (result && result.json) || '';
    var copy = svEl('copyConfig');
    if (copy) copy.disabled = !(node && node.value);
    svSay('transferLine', '已导出，不含密钥');
  } catch (error) {
    svSay('transferLine', '导出失败：' + (error && error.message ? error.message : error), true);
  }
}

async function svImport() {
  var node = svEl('transfer');
  var raw = node ? node.value.trim() : '';
  if (!raw) { svSay('transferLine', '请粘贴配置 JSON', true); return; }
  try {
    var result = await invoke('jingju.ui.importConfig', { json: raw });
    if (result && result.config) svRemember(result.config);
    svRenderAll();
    svSay('transferLine', '已导入 ' + (result && result.imported ? result.imported : 0) + ' 个接口，密钥不随配置导入');
  } catch (error) {
    svSay('transferLine', '导入失败：' + (error && error.message ? error.message : error), true);
  }
}

function svReport(status) {
  var config = (status && status.config) || svConfig() || {};
  var history = (status && status.history) || [];
  var lines = [];
  ['image', 'video', 'audio'].forEach(function (kind) {
    var group = config[kind] || { profiles: [], activeId: '' };
    var list = group.profiles || [];
    var active = list.find(function (p) { return p.id === group.activeId; }) || list[0] || {};
    lines.push((kind === 'image' ? '图片' : kind === 'audio' ? '音频' : '视频') + '接口：' + list.length + ' 个，默认 ' + (active.name || '未设置') +
      '，有 Key 的接口 ' + list.filter(function (p) { return p.keysCount > 0; }).length + ' 个');
  });
  lines.push('ComfyUI：' + ((config.comfy && config.comfy.baseUrl) || '未设置') + (config.comfy && config.comfy.hasKey ? '（已保存 Key）' : '（未保存 Key）'));
  lines.push('保存目录：' + (config.outputDir || '未设置'));
  lines.push('任务记录：' + history.length + ' 条');
  var recent = history.slice(0, 3).map(function (r) {
    return '· ' + (r.kind === 'comfy' ? 'ComfyUI' : r.kind === 'video' ? '视频' : '图片') + ' ' + (r.status || '未知状态') + (r.task_id ? ' · ' + r.task_id : '');
  });
  if (recent.length) lines.push(recent.join('\n'));
  lines.push('诊断只读取本地配置，不发起生成请求。');
  return lines.join('\n');
}

async function svDiag() {
  svSay('report', '读取中…');
  try {
    var status = await invoke('jingju.tools.status', {});
    if (status && status.config) svRemember(status.config);
    svSay('report', svReport(status));
  } catch (error) {
    svSay('report', '诊断失败：' + (error && error.message ? error.message : error), true);
  }
}

function svOn(id, event, handler) {
  var node = svEl(id);
  if (node) node.addEventListener(event, handler);
}

function svBind() {
  if (sv.bound) return;
  sv.bound = true;

  svOn('edit-image', 'click', function () { svSetMode('image'); });
  svOn('edit-video', 'click', function () { svSetMode('video'); });
  svOn('edit-audio', 'click', function () { svSetMode('audio'); });
  svOn('edit-comfy', 'click', function () { svSetMode('comfy'); });

  svOn('profile', 'change', function () {
    if (sv.dirty && !window.confirm('放弃当前未保存的修改并切换接口？')) {
      svEl('profile').value = sv.profileId || '';
      return;
    }
    svFillProfile(svActive(sv.mode));
    svSetDirty(false);
  });
  svOn('addProfile', 'click', svAddProfile);
  svOn('loadModels', 'click', svLoadModels);

  var models = svEl('modelList');
  if (models) models.addEventListener('change', function () {
    var model = svEl('p-model');
    if (model) { model.value = models.value; svSetDirty(true); }
  });

  var editor = svEl('editor');
  if (editor) {
    editor.addEventListener('input', function () { svSetDirty(true); });
    editor.addEventListener('change', function (event) {
      if (event.target && event.target.id === 'profile') return;
      svSetDirty(true);
    });
  }

  svOn('saveProfile', 'click', svSaveProfile);
  svOn('checkProfile', 'click', svCheck);
  svOn('useProfile', 'click', svUse);
  svOn('duplicate', 'click', svDuplicate);
  svOn('removeProfile', 'click', svRemove);
  svOn('clearProfileKey', 'click', svClearKey);
  svOn('clearComfy', 'click', svClearKey);

  svOn('loadResource', 'click', svLoadResource);
  svOn('copyResource', 'click', function () {
    var text = svEl('resourceText');
    if (text && text.value) svCopyText(text.value);
  });
  svOn('saveOutput', 'click', svSaveOutput);
  svOn('exportConfig', 'click', svExport);
  svOn('copyConfig', 'click', function () {
    var node = svEl('transfer');
    if (node && node.value.trim()) svCopyText(node.value);
  });
  svOn('importConfig', 'click', svImport);
  svOn('btnDiag', 'click', svDiag);
}

window.renderServices = renderServices;
