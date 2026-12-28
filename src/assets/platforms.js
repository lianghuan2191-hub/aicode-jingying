'use strict';

var state = { platforms: [], mediaDir: '', tasks: [], minimaxRegion: 'cn', viduRegion: 'cn', wanxRegion: 'cn-beijing', wanxWorkspaceId: '' };
var keyChecks = Object.create(null);
var keyCheckVersions = Object.create(null);
var sessionCaptureResults = Object.create(null);

function showCaptureResult(id, message, interactive) {
  sessionCaptureResults[id] = message;
  var el = document.getElementById('capture-result-' + id);
  if (el) el.textContent = message;
  if (interactive) toast(message);
}

function showKeyCheck(id, message) {
  keyChecks[id] = message;
  var el = document.getElementById('key-check-' + id);
  if (el) el.textContent = message;
}

function clearKeyCheck(id) {
  keyCheckVersions[id] = (keyCheckVersions[id] || 0) + 1;
  delete keyChecks[id];
  var el = document.getElementById('key-check-' + id);
  if (el) el.textContent = '';
}

function keyCheckMessage(result) {
  var prefix = result.ok === null || result.status === 'UNVERIFIED' ? '尚未验证'
    : result.ok === true && result.status === 'AUTHENTICATED' ? 'Key检查通过'
    : result.ok === false || result.status === 'FAILED' ? '连接检查失败' : '尚未验证';
  var details = [result.message || result.reason || '',
    result.httpStatus != null ? 'HTTP ' + result.httpStatus : '',
    result.providerCode != null ? '平台代码 ' + result.providerCode : ''].filter(Boolean);
  return prefix + (details.length ? '：' + details.join(' · ') : '');
}

function toast(msg) {
  var el = document.getElementById('toast');
  el.textContent = msg;
  el.classList.add('show');
  clearTimeout(el._t);
  el._t = setTimeout(function () { el.classList.remove('show'); }, 2600);
}

function esc(s) {
  return String(s == null ? '' : s).replace(/[&<>"']/g, function (c) {
    return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
  });
}

async function invoke(handler, args) {
  return await window.aicode.invoke(handler, args || {});
}

function renderPlatforms() {
  const savedOpen = new Set(state.platforms.filter(p => $('platform-' + p.id)?.open).map(p => p.id));
  var html = state.platforms.map(function (p) {
    var cls = p.canGenerate ? 'plat api' : 'plat web';
    var tags = '';
    tags += p.integrationType === 'official-api'
      ? '<span class="tag ok">官方 API</span>'
      : p.integrationType === 'gateway'
        ? '<span class="tag">第三方 API 网关</span>'
        : p.integrationType === 'web-session'
          ? '<span class="tag no">登录态适配</span>'
          : '<span class="tag no">网页入口</span>';
    if (p.keyConfigured) tags += '<span class="tag key">Key 已保存</span>';
    if (p.configured && !p.keyConfigured) tags += '<span class="tag key">已配置</span>';

    var keyRow = '';
    if (p.requiresApiKey) {
      keyRow =
        '<div class="keyrow">' +
          '<label for="key-' + esc(p.id) + '">API Key</label><input autocomplete="new-password" id="key-' + esc(p.id) + '" type="password" placeholder="' + esc(p.keyHint || 'API Key') + '">' +
          '<button data-act="save" data-id="' + esc(p.id) + '">保存</button>' +
          '<button class="ghost" data-act="test" data-id="' + esc(p.id) + '">检查连接</button>' +
        '</div>' +
        '<div id="key-check-' + esc(p.id) + '" class="meta" role="status" aria-live="polite">' + esc(keyChecks[p.id] || '') + '</div>' +
        (p.keyConfigured
          ? '<div class="actions"><button class="ghost" data-act="clear" data-id="' + esc(p.id) + '">清除 Key</button></div>'
          : '');
    }

    var sessRow = p.supportsSession
      ? '<div class="keyrow">' +
        '<input id="sess-' + esc(p.id) + '" type="password" placeholder="Cookie 或 JSON（如 {&quot;token&quot;:&quot;…&quot;}）">' +
        '<button data-act="savesess" data-id="' + esc(p.id) + '">保存登录态</button>' +
        '<button class="ghost" data-act="clearsess" data-id="' + esc(p.id) + '">清除登录态</button>' +
      '</div>' +
      '<div class="meta" style="margin-top:4px">' +
        (p.sessionConfigured
          ? '登录态：<b>已保存</b>' + (p.sessionSummary ? '（' + esc(p.sessionSummary) + '）' : '') + '；工具只允许登记的 HTTPS 主机'
          : '登录态：未保存') +
      '</div>'
      : '';

    return (
      '<details id="platform-' + esc(p.id) + '" class="' + cls + '"' + (savedOpen.has(p.id) ? ' open' : '') + '>' +
        '<summary><span class="name">' + esc(p.name) + '</span><span class="tags">' + tags + '</span></summary>' +
        '<div class="meta">' + (p.needRealName ? '需实名 · ' : '') + esc(p.region) + ' · ' + esc(p.quota) + '</div>' +
        keyRow +
        (p.canGenerate && p.configured ? '<div class="actions"><button class="primary" data-act="selectGen" data-id="' + esc(p.id) + '">用于创作 →</button></div>' : '') +
        (p.canGenerate ? '<details><summary>平台说明与更多选项</summary>' : '') +
        '<div class="meta">' + esc(p.refresh) + ' · 水印：' + esc(p.watermark) + '</div>' +
        '<div class="actions">' +
          (p.supportsSession ? '<button class="primary" data-act="login" data-id="' + esc(p.id) + '" data-url="' + esc(p.register) + '">内置浏览器登录</button><button data-act="capture" data-id="' + esc(p.id) + '">抓取登录态</button>' : '') +
          '<button class="ghost" data-act="open" data-url="' + esc(p.homepage) + '">外部浏览器</button>' +
        '</div>' +
        sessRow + (p.canGenerate ? '</details>' : '') +
        '<div id="capture-result-' + esc(p.id) + '" class="meta" role="status" aria-live="polite">' + esc(sessionCaptureResults[p.id] || '') + '</div>' +
      '</details>'
    );
  }).join('');
  $('plats').innerHTML = html + '<p id="noMatches" class="empty" hidden>没有匹配的平台，请更改名称或筛选条件。</p>';
  filterPlatforms();
}

function filterPlatforms() {
  const query = $('platformSearch').value.trim().toLowerCase();
  const filter = $('platformFilter').value;
  let matches = 0;
  for (const p of state.platforms) {
    const hit = [p.name, p.id, ...(p.aliases || [])].join(' ').toLowerCase().includes(query);
    const match = filter === 'all' || (filter === 'api' && p.canGenerate) || (filter === 'web' && !p.canGenerate) || (filter === 'set' && p.configured);
    if (hit && match) matches++;
    const card = $('platform-' + p.id);
    if (card) card.hidden = !hit || !match;
  }
  if ($('noMatches')) $('noMatches').hidden = Boolean(matches);
}

/* ---------- 工具代执行（ASK 审批必须由用户点击） ---------- */
var pendingApproval = null;
var approvalHandlersInstalled = false;

function showApproval(approval) {
  var safe = approval && typeof approval === 'object' ? approval : {};
  var details = [
    safe.toolName ? '工具：' + safe.toolName : '',
    safe.title || '',
    safe.summary || '',
    safe.details || '',
    safe.argsPreview || ''
  ].filter(Boolean).join('\n');
  document.getElementById('approvalDetails').textContent = details || '宿主请求确认一个工具调用。';
  document.getElementById('approvalPanel').classList.remove('hidden');
}

function hideApproval() {
  pendingApproval = null;
  document.getElementById('approvalPanel').classList.add('hidden');
}

function installApprovalHandlers() {
  if (approvalHandlersInstalled) return;
  approvalHandlersInstalled = true;
  document.getElementById('approvalAllow').addEventListener('click', function () {
    if (pendingApproval) pendingApproval('once');
  });
  document.getElementById('approvalReject').addEventListener('click', function () {
    if (pendingApproval) pendingApproval('reject');
  });
}

var toolBusy = false;

async function execTool(name, args, timeoutMs) {
  if (toolBusy) throw new Error('请先完成当前浏览器工具调用及审批');
  installApprovalHandlers();
  toolBusy = true;
  var timeout = timeoutMs || 120000;
  var timeoutTimer;
  var pollingTimer;
  var expired = false;
  var execution = Promise.resolve().then(function () {
    return window.aicode.tools.execute(name, args, { timeoutMs: timeout });
  }).then(function (result) { return { result: result }; }, function (error) { return { error: error }; });
  var timeoutPromise = new Promise(function (resolve, reject) {
    timeoutTimer = setTimeout(function () {
      expired = true;
      reject(new Error('浏览器工具调用或等待审批超时'));
    }, timeout);
  });
  async function waitForTool() {
    while (!expired) {
      var outcome = await Promise.race([execution, new Promise(function (resolve) {
        pollingTimer = setTimeout(function () { resolve(null); }, 350);
      })]);
      clearTimeout(pollingTimer);
      if (outcome) return outcome;
      var pending;
      try { pending = await window.aicode.tools.pending(); }
      catch (error) { continue; }
      if (expired) break;
      var approval = pending && pending.approval;
      if (!approval || !approval.id) continue;
      showApproval(approval);
      var choice = await Promise.race([execution, new Promise(function (resolve) { pendingApproval = resolve; })]);
      hideApproval();
      if (expired) break;
      if (typeof choice !== 'string') return choice;
      await window.aicode.tools.resolve(approval.id, choice);
      if (choice === 'reject') throw new Error('用户拒绝了浏览器工具调用');
    }
  }
  try {
    var outcome = await Promise.race([waitForTool(), timeoutPromise]);
    if (outcome.error) throw outcome.error;
    var result = outcome.result;
    if (!result || result.status !== 'success' || result.dataTruncated) {
      throw new Error(result && (result.message || result.code) || '浏览器工具未完整返回结果');
    }
    var data = result.data;
    if (!data || data.ok !== true) {
      var error = data && data.error;
      throw new Error(error && (error.message || error.code) || (typeof error === 'string' ? error : '') || '浏览器操作失败，请重新打开平台页面后重试');
    }
    return data;
  } finally {
    expired = true;
    clearTimeout(timeoutTimer);
    clearTimeout(pollingTimer);
    if (pendingApproval) pendingApproval({});
    hideApproval();
    toolBusy = false;
  }
}

/* ---------- 内置浏览器打开 + 抓取登录态 ---------- */

async function openInAppBrowser(url) {
  return await execTool('browser', { action: 'navigate', url: url }, 60000);
}

function parseBrowserEvaluation(data) {
  var value = data && data.detail && data.detail.value;
  if (typeof value === 'string') {
    try { value = JSON.parse(value); } catch (error) { return null; }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
}

function sessionHost(url, meta) {
  try {
    var parsed = new URL(url);
    return parsed.protocol === 'https:' && !parsed.username && !parsed.password && (!parsed.port || parsed.port === '443') &&
      (meta.sessionHosts || []).includes(parsed.hostname.toLowerCase()) ? parsed.hostname.toLowerCase() : '';
  } catch (error) { return ''; }
}

function browserHostLabel(raw) {
  try {
    var url = new URL(raw);
    return ['https:', 'http:'].includes(url.protocol) ? url.protocol + '//' + url.hostname : '非 HTTP/HTTPS 页面';
  } catch (error) { return '未识别页面'; }
}

async function captureOne(platformId, interactive) {
  var meta = state.platforms.find(function (item) { return item.id === platformId; }) || {};
  var stage = '浏览器读取';
  showCaptureResult(platformId, '正在读取浏览器页面…', false);
  try {
    if (!meta.supportsSession) throw new Error('该平台不支持保存网页登录态。');
    var tab = await currentBrowserTab(meta);
    var selectedHost = sessionHost(tab.url, meta);
    var script = '(function(){return {url:location.href,cookie:document.cookie||""};})()';
    var output = await execTool('browser', { action: 'evaluate', tabId: tab.id, script: script }, 45000);
    stage = '页面校验';
    var captured = parseBrowserEvaluation(output);
    if (!captured || typeof captured.url !== 'string') throw new Error('浏览器脚本未返回有效的页面信息，请重新抓取。');
    if (sessionHost(captured.url, meta) !== selectedHost) throw new Error('页面已切换；当前：' + browserHostLabel(captured.url) + '。允许的 HTTPS 主机：' + (meta.sessionHosts || []).join('、'));
    stage = '读取 Cookie';
    var cookie = typeof captured.cookie === 'string' ? captured.cookie : '';
    if (!cookie) throw new Error('当前 HTTPS 页面未暴露可读取的 Cookie，可能尚未登录或使用 HttpOnly；页面脚本无法读取，可使用下方手动 Cookie/JSON 入口。');
    stage = '保存凭据';
    await invoke('tools.saveSession', { platform: platformId, cookie: cookie });
    showCaptureResult(platformId, (meta.name || platformId) + ' Cookie 已加密保存，是否为有效登录态仍需平台校验。', interactive);
    await load();
    return true;
  } catch (error) {
    showCaptureResult(platformId, '抓取失败：' + stage + '：' + (error && error.message ? error.message : error), interactive);
    return false;
  }
}

async function currentBrowserTab(meta) {
  var data = await execTool('browser', { action: 'listTabs' }, 15000);
  var detail = data.detail;
  if (!detail || !Array.isArray(detail.tabs)) throw new Error('浏览器未返回标签列表，请重新打开内置浏览器。');
  var tabs = detail.tabs;
  var active = tabs.find(function (tab) { return tab.id === detail.activeTabId; }) || tabs.find(function (tab) { return tab.active === true; });
  var matching = tabs.filter(function (tab) { return tab.id && sessionHost(tab.url, meta); });
  var selected = active && matching.includes(active) ? active : matching.length === 1 ? matching[0] : null;
  if (!selected) throw new Error('请在内置浏览器选中 ' + (meta.name || meta.id) + ' 的 HTTPS 页面。当前：' + (active ? browserHostLabel(active.url) : '未找到唯一匹配标签') + '。允许主机：' + (meta.sessionHosts || []).join('、'));
  return selected;
}

document.addEventListener('click', async function (ev) {
  var btn = ev.target.closest('button');
  if (!btn) return;
  var act = btn.getAttribute('data-act');

  if (act === 'login') {
    var lid = btn.getAttribute('data-id');
    var lurl = btn.getAttribute('data-url');
    var meta = state.platforms.filter(function (x) { return x.id === lid; })[0] || {};
    var pname = meta.name || lid;
    btn.disabled = true;
    toast('正在打开内置浏览器…');
    try {
      await openInAppBrowser(lurl);
      toast('已在内置浏览器打开 ' + pname + '。登录后再次点击「抓取登录态」，并处理宿主授权。');
    } catch (e) {
      toast('打开失败：' + (e && e.message ? e.message : e));
    }
    btn.disabled = false;
    return;
  }
  if (act === 'capture') {
    var cid = btn.getAttribute('data-id');
    btn.disabled = true;
    await captureOne(cid, true);
    btn.disabled = false;
    return;
  }

  if (act === 'open') {
    var url = btn.getAttribute('data-url');
    try { await window.aicode.ui.openUrl(url); }
    catch (e) { toast('打开失败：' + e.message); }
    return;
  }

  if (act === 'selectGen') {
    var selectedId = btn.getAttribute('data-id');
    var selectedInfo = state.platforms.find(function (item) { return item.id === selectedId; });
    if (selectedInfo && selectedInfo.canGenerate && selectedInfo.configured) {
      chooseService('video', selectedId);
      toast('已选择 ' + selectedInfo.name + ' 生成');
    }
    return;
  }

  if (act === 'save' || act === 'clear') {
    var id = btn.getAttribute('data-id');
    var input = document.getElementById('key-' + id);
    var val = act === 'clear' ? '' : (input ? input.value.trim() : '');
    if (act === 'clear' && !window.confirm('清除该平台已保存的密钥？')) return;
    if (act === 'save' && !val) { toast('请输入 Key'); return; }
    clearKeyCheck(id);
    btn.disabled = true;
    try {
      await invoke('ui.setKey', { platform: id, apiKey: val });
      toast(val ? 'Key 已保存，生成仍受余额、区域与模型权限限制' : 'Key 已清除');
      await load();
    } catch (e) { toast('保存失败：' + e.message); }
    btn.disabled = false;
    return;
  }

  if (act === 'savesess' || act === 'clearsess') {
    if (act === 'clearsess' && !window.confirm('清除此平台保存的登录信息？')) return;
    var sid = btn.getAttribute('data-id');
    var sin = document.getElementById('sess-' + sid);
    var sv = act === 'clearsess' ? '' : sin ? sin.value.trim() : '';
    if (act === 'savesess' && !sv) { toast('请先粘贴 Cookie 或 JSON（如 {"token":"…"}）'); return; }
    btn.disabled = true;
    try {
      await invoke('ui.setSession', { platform: sid, session: sv });
      showCaptureResult(sid, sv ? '登录态已手动保存，是否有效仍需平台校验。' : '', false);
      toast(sv ? '登录态已保存' : '登录态已清除');
      await load();
    } catch (e) { toast('保存失败：' + e.message); }
    btn.disabled = false;
    return;
  }

  if (act === 'test') {
    var tid = btn.getAttribute('data-id');
    var checkVersion = (keyCheckVersions[tid] || 0) + 1;
    keyCheckVersions[tid] = checkVersion;
    btn.disabled = true;
    showKeyCheck(tid, '正在检查连接…');
    try {
      var r = await invoke('ui.testKey', { platform: tid });
      if (keyCheckVersions[tid] === checkVersion) showKeyCheck(tid, keyCheckMessage(r));
    } catch (e) {
      if (keyCheckVersions[tid] === checkVersion) showKeyCheck(tid, '连接检查失败：' + e.message);
    }
    btn.disabled = false;
    return;
  }


});

document.addEventListener('input', function (ev) {
  var id = ev.target.getAttribute('id') || '';
  if (id.indexOf('key-') === 0) clearKeyCheck(id.slice(4));
});

document.getElementById('genRegion').addEventListener('change', async function () {
  var platform = document.getElementById('genPlatform').value;
  clearKeyCheck(platform);
  updateGenerationControls();
  try {
    var saved = await invoke('ui.setRegion', { platform: platform, region: this.value });
    if (platform === 'vidu') state.viduRegion = saved.region;
    else if (platform === 'wanx') state.wanxRegion = saved.region;
    else state.minimaxRegion = saved.region;
    toast((platform === 'vidu' ? 'Vidu' : platform === 'wanx' ? '通义万相' : 'MiniMax') + ' 区域已保存');
  } catch (error) { toast('保存区域失败：' + error.message); }
});

document.getElementById('saveWanxWorkspace').addEventListener('click', async function () {
  var workspaceId = document.getElementById('wanxWorkspaceId').value.trim();
  try {
    var saved = await invoke('ui.setWorkspace', {platform: 'wanx', workspaceId: workspaceId});
    state.wanxWorkspaceId = saved.configured ? workspaceId : '';
    toast('百炼业务空间 ID 已保存');
    await load();
  } catch (error) { toast('保存失败：' + error.message); }
});

