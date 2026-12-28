'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const os = require('node:os');
const crypto = require('node:crypto');
const readline = require('node:readline');
const dns = require('node:dns').promises;
const http = require('node:http');
const https = require('node:https');
const net = require('node:net');

const ROOT = path.resolve(__dirname, 'jingju-assets');
const PLUGIN_DATA_ROOT = process.env.AICODE_DATA_DIR || path.join(os.homedir(), '.aicode-plugin-data');
const DATA = path.join(PLUGIN_DATA_ROOT, 'videohub', 'jingju');
const LEGACY_DATA = process.env.AICODE_DATA_DIR
  ? path.join(path.dirname(PLUGIN_DATA_ROOT), 'local.jingju-studio')
  : path.join(os.homedir(), '.aicode', 'plugins', 'data', 'local.jingju-studio');
const MAX_JSON = 4 * 1024 * 1024;
const MAX_MEDIA = 32 * 1024 * 1024;
const clone = value => JSON.parse(JSON.stringify(value));

function productionContext(args = {}) {
  const context = {};
  for (const key of ['episode_id', 'scene_id', 'shot_id']) {
    if (args[key] === undefined) continue;
    if (typeof args[key] !== 'string') throw new Error(key + ' 必须是文本');
    const value = args[key].trim();
    if (value.length > 80 || /[\x00-\x1f\x7f]/.test(value)) throw new Error(key + ' 最多 80 个字符且不能包含控制字符');
    if (value) context[key] = value;
  }
  return context;
}
const profile = kind => ({
  id: 'p1', name: '默认配置', endpoint: '', model: '', modelsEndpoint: '', statusEndpoint: '', authHeader: 'Authorization', authPrefix: 'Bearer ', modelFilter: '', keyCursor: 0,
  requestTemplate: kind === 'image'
    ? {model: '{{model}}', prompt: '{{prompt}}', size: '{{size}}', n: '{{n}}'}
    : kind === 'audio'
      ? {model: '{{model}}', prompt: '{{prompt}}', seconds: '{{seconds}}', voice: '{{voice}}', format: '{{format}}'}
      : {model: '{{model}}', prompt: '{{prompt}}', seconds: '{{seconds}}', size: '{{size}}', first_frame: '{{source_image}}'},
  response: {url: 'data.*.url', base64: 'data.*.b64_json', taskId: 'id', status: 'status'}
});
const MAX_PROFILES = 20;
const MAX_KEYS = 20;
const PROFILE_FIELDS = ['endpoint', 'model', 'modelsEndpoint', 'statusEndpoint', 'authHeader', 'authPrefix', 'modelFilter'];
const API_KINDS = ['image', 'video', 'audio'];
const DEFAULTS = {image: {profiles: [profile('image')], activeId: 'p1', failover: false}, video: {profiles: [profile('video')], activeId: 'p1', failover: false}, audio: {profiles: [profile('audio')], activeId: 'p1', failover: false}, comfy: {baseUrl: 'http://127.0.0.1:8188'}, outputDir: 'jingju-media'};

// 旧版单接口配置迁移为多接口列表，首个接口沿用原字段。
function normalizeKind(kind, raw) {
  const base = profile(kind);
  const list = Array.isArray(raw?.profiles) && raw.profiles.length ? raw.profiles.slice(0, MAX_PROFILES) : [raw && (raw.endpoint || raw.model) ? raw : {}];
  const seen = new Set();
  const profiles = list.map((item, index) => {
    const p = adaptProfile(kind, {...base, ...item});
    let id = typeof item?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(item.id) ? item.id : 'p' + (index + 1);
    for (let n = 2; seen.has(id); n++) id = (typeof item?.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(item.id) ? item.id : 'p' + (index + 1)) + '-' + n;
    seen.add(id);
    p.id = id;
    p.name = typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 80) : '配置 ' + (index + 1);
    p.keyCursor = Number.isInteger(item?.keyCursor) && item.keyCursor >= 0 ? item.keyCursor : 0;
    return p;
  });
  const activeId = seen.has(raw?.activeId) ? raw.activeId : profiles[0].id;
  return {profiles, activeId, failover: raw?.failover === true};
}

function address(value, allowEmpty = false) {
  if (allowEmpty && value === '') return '';
  let u;
  try { u = new URL(value); } catch { throw new Error('请输入完整的 HTTP/HTTPS 地址'); }
  if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password || u.hash) throw new Error('地址仅支持 HTTP/HTTPS，不能包含账户密码或片段');
  if ([...u.searchParams.keys()].some(k => /key|token|secret|signature|auth/i.test(k))) throw new Error('请通过 API Key 字段保存凭据，不要将凭据放入接口地址');
  return value;
}

function adaptProfile(kind, input) {
  if (!input.endpoint || kind === 'audio') return input;
  const url = new URL(input.endpoint);
  if (url.hostname !== 'api.agnes-ai.cn') return input;
  const pathname = url.pathname.replace(/\/+$/, '');
  if (!['', '/v1'].includes(pathname)) return input;
  const p = {...input, endpoint: url.origin + (kind === 'image' ? '/v1/images/generations' : '/v1/videos')};
  if (kind === 'video') {
    p.model ||= 'agnes-video-2.5-flash';
    p.statusEndpoint = url.origin + '/v1/videos/{id}';
    p.requestTemplate = {model: '{{model}}', mode: 'keyframe', prompt: '{{prompt}}', seconds: '{{seconds}}', size: '{{size}}', first_frame: '{{source_image}}'};
    p.response = {url: 'metadata.url', base64: '', taskId: 'id', status: 'status'};
  } else {
    p.model ||= 'agnes-image-2.1-flash';
    p.requestTemplate = {model: '{{model}}', prompt: '{{prompt}}', size: '{{size}}', extra_body: {response_format: 'url', image: '{{image_urls}}'}};
    p.response = {url: 'data.*.url', base64: 'data.*.b64_json', taskId: 'task_id', status: 'status'};
  }
  return p;
}

function modelsAddress(p) {
  address(p.endpoint);
  const endpoint = new URL(p.endpoint);
  if (p.modelsEndpoint) {
    address(p.modelsEndpoint);
    if (new URL(p.modelsEndpoint).origin !== endpoint.origin) throw new Error('模型列表地址必须与生成接口同源');
    return p.modelsEndpoint;
  }
  const pathname = endpoint.pathname.replace(/\/+$/, '');
  if (/\/models$/.test(pathname)) return endpoint.href;
  const base = pathname.replace(/\/(images\/(generations|edits)|videos|video\/generations|audio\/(speech|generations))$/, '');
  endpoint.pathname = base !== pathname ? base + '/models' : (pathname === '' ? '/v1/models' : pathname + '/models');
  return endpoint.href;
}

function outputDirectory(value) {
  if (typeof value !== 'string' || !value.trim() || value.includes('\0') || value.split(/[\\/]/).includes('..')) throw new Error('保存目录不能为空或包含上级路径');
  return value.trim();
}

async function readLocal(name, fallback) {
  const file = path.join(DATA, name);
  try { return JSON.parse(await fs.readFile(file, 'utf8')); }
  catch (error) {
    if (error.code !== 'ENOENT') throw new Error('插件数据读取失败：' + name);
  }
  try {
    const legacy = await fs.readFile(path.join(LEGACY_DATA, name));
    const value = JSON.parse(legacy.toString('utf8'));
    await fs.mkdir(DATA, {recursive: true, mode: 0o700});
    const temp = file + '.' + crypto.randomUUID() + '.tmp';
    await fs.writeFile(temp, legacy, {mode: 0o600});
    await fs.rename(temp, file);
    return value;
  } catch (error) {
    if (error.code === 'ENOENT') return clone(fallback);
    if (error instanceof SyntaxError) throw new Error('旧版鲸剧数据无法解析；原文件未修改：' + name);
    throw new Error('旧版鲸剧数据迁移失败；原文件未修改：' + name);
  }
}

async function writeLocal(name, data) {
  await fs.mkdir(DATA, {recursive: true, mode: 0o700});
  const file = path.join(DATA, name);
  const temp = file + '.' + crypto.randomUUID() + '.tmp';
  await fs.writeFile(temp, JSON.stringify(data, null, 2), {encoding: 'utf8', mode: 0o600});
  await fs.rename(temp, file);
}

async function config() {
  const c = await readLocal('config.json', DEFAULTS);
  return {...clone(DEFAULTS), ...c, image: normalizeKind('image', c.image), video: normalizeKind('video', c.video), audio: normalizeKind('audio', c.audio), comfy: {...DEFAULTS.comfy, ...c.comfy}};
}

function findProfile(c, kind, profileId) {
  const group = c[kind];
  if (!API_KINDS.includes(kind) || !group) return null;
  const id = typeof profileId === 'string' && profileId ? profileId : group.activeId;
  return group.profiles.find(p => p.id === id) || null;
}

function valuesAt(object, selector) {
  if (!selector) return [];
  let values = [object];
  for (const key of selector.split('.')) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) return [];
    values = values.flatMap(v => {
      if (!v || typeof v !== 'object') return [];
      if (key === '*') return Array.isArray(v) ? v : Object.values(v);
      return Object.hasOwn(v, key) ? [v[key]] : [];
    });
  }
  return values.flat().filter(v => v !== undefined && v !== null);
}

function template(value, variables) {
  if (Array.isArray(value)) return value.map(v => template(v, variables));
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, template(v, variables)]));
  if (typeof value !== 'string') return value;
  const exact = value.match(/^\{\{([a-z_]+)\}\}$/);
  if (exact) {
    if (!Object.hasOwn(variables, exact[1])) throw new Error('未知模板变量：' + exact[1]);
    return variables[exact[1]];
  }
  return value.replace(/\{\{([a-z_]+)\}\}/g, (_, key) => {
    if (!Object.hasOwn(variables, key)) throw new Error('未知模板变量：' + key);
    return String(variables[key]);
  });
}

function omitEmptyMediaInputs(value, key = '') {
  if (Array.isArray(value)) return value.length ? value.map(item => omitEmptyMediaInputs(item)) : value;
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [name, item] of Object.entries(value)) {
    const next = omitEmptyMediaInputs(item, name);
    if ((name === 'source_image' || name === 'first_frame' || name === 'last_frame' || name === 'image_url' || name === 'image_urls' || name === 'media' || key === 'media') && (next === '' || (Array.isArray(next) && next.length === 0))) continue;
    result[name] = next;
  }
  return result;
}

async function bytes(response, limit) {
  if (Number(response.headers.get('content-length')) > limit) { await response.body?.cancel(); throw new Error('响应文件超过大小限制'); }
  let length = 0;
  const chunks = [];
  for await (const chunk of response.body || []) {
    length += chunk.length;
    if (length > limit) throw new Error('响应文件超过大小限制');
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}

function isPublicAddress(address) {
  if (net.isIP(address) === 4) {
    const parts = address.split('.').map(Number);
    const value = parts[0] * 0x1000000 + parts[1] * 0x10000 + parts[2] * 0x100 + parts[3];
    const blocked = [
      ['0.0.0.0', 8], ['10.0.0.0', 8], ['100.64.0.0', 10], ['127.0.0.0', 8],
      ['169.254.0.0', 16], ['172.16.0.0', 12], ['192.0.0.0', 24], ['192.0.2.0', 24],
      ['192.168.0.0', 16], ['198.18.0.0', 15], ['198.51.100.0', 24], ['203.0.113.0', 24],
      ['224.0.0.0', 4], ['240.0.0.0', 4],
    ];
    return !blocked.some(([base, bits]) => {
      const b = base.split('.').map(Number);
      const start = b[0] * 0x1000000 + b[1] * 0x10000 + b[2] * 0x100 + b[3];
      const mask = (0xffffffff << (32 - bits)) >>> 0;
      return ((value >>> 0) & mask) === ((start >>> 0) & mask);
    });
  }
  if (net.isIP(address) !== 6) return false;
  const ip = address.toLowerCase().split('%')[0];
  const mapped = ip.match(/^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (mapped) {
    if (mapped[1]) return isPublicAddress(mapped[1]);
    const high = parseInt(mapped[2], 16), low = parseInt(mapped[3], 16);
    return isPublicAddress(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
  }
  const groups = ip.split(':');
  const firstGroup = parseInt(groups[0] || '0', 16);
  const secondGroup = parseInt(groups[1] || '0', 16);
  return (firstGroup & 0xe000) === 0x2000 && !(firstGroup === 0x2001 && secondGroup < 0x200) && !ip.startsWith('2001:db8:');
}

async function validateMediaTarget(raw, endpoint) {
  let target, source;
  try { target = new URL(raw); source = new URL(endpoint); } catch { throw new Error('生成服务返回的媒体地址无效'); }
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('生成服务返回了不支持的媒体地址');
  const sameOrigin = target.origin === source.origin;
  if (!sameOrigin && (target.protocol !== 'https:' || net.isIP(target.hostname) || target.hostname.endsWith('.') || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(target.hostname))) throw new Error('自定义接口媒体下载只允许同源地址或公开 HTTPS 主机');
  const addresses = net.isIP(target.hostname)
    ? [{address:target.hostname, family:net.isIP(target.hostname)}]
    : await dns.lookup(target.hostname, {all:true, verbatim:true});
  if (!addresses.length || (!sameOrigin && addresses.some(item => !isPublicAddress(item.address)))) throw new Error('自定义接口媒体地址解析到非公网主机，已拒绝下载');
  return {target, addresses};
}

async function mediaRequest(raw, options, redirects = 0) {
  const {target, addresses} = await validateMediaTarget(raw, options.mediaOrigin);
  const transport = target.protocol === 'https:' ? https : http;
  return await new Promise((resolve, reject) => {
    let settled = false;
    const fail = error => { if (!settled) { settled = true; reject(error); } };
    const req = transport.request(target, {
      method:'GET',
      timeout:options.timeoutMs || 15000,
      lookup:(hostname, lookupOptions, callback) => {
        const values = lookupOptions?.all ? addresses.map(item => ({address:item.address,family:item.family})) : null;
        if (values) callback(null, values);
        else callback(null, addresses[0].address, addresses[0].family);
      },
    }, response => {
      if ([301,302,303,307,308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= 3) return fail(new Error('媒体下载重定向无效或超过 3 次'));
        let next;
        try { next = new URL(location, target).href; }
        catch { return fail(new Error('媒体下载重定向地址无效')); }
        mediaRequest(next, options, redirects + 1).then(value => { settled = true; resolve(value); }, fail);
        return;
      }
      settled = true;
      resolve({
        ok:response.statusCode >= 200 && response.statusCode < 300,
        status:response.statusCode,
        headers:{get:name => { const value = response.headers[String(name).toLowerCase()]; return Array.isArray(value) ? value.join(', ') : value ?? null; }},
        body:response,
      });
    });
    req.setTimeout?.(options.timeoutMs || 15000, () => req.destroy(new Error('媒体下载超时')));
    req.on('error', fail);
    req.end();
  });
}

async function request(url, options = {}, redirects = 0) {
  if (options.mediaOrigin) return mediaRequest(url, options);
  const target = new URL(url);
  if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password) throw new Error('不支持的网络地址');
  try {
    const response = await fetch(target, {...options, redirect: 'manual', signal: AbortSignal.timeout(options.timeoutMs || 45000)});
    if ([301, 302, 303, 307, 308].includes(response.status)) {
      await response.body?.cancel();
      if ((options.method || 'GET') !== 'GET' || redirects >= 3) throw new Error('接口发生重定向，请填写最终接口地址');
      const location = response.headers.get('location');
      if (!location) throw new Error('服务重定向缺少目标地址');
      const next = new URL(location, target);
      if (options.headers && next.origin !== target.origin) throw new Error('带认证的请求不能跨站重定向');
      return request(next.href, options, redirects + 1);
    }
    return response;
  } catch (e) {
    if (e.name === 'TimeoutError' || e.name === 'AbortError') throw new Error('请求超时；生成任务可能已提交，请先在服务商控制台确认，避免重复付费');
    if (e.message === 'fetch failed') throw new Error('无法连接服务，请检查接口地址和网络');
    throw e;
  }
}

function upstreamMessage(raw) {
  try {
    const payload = JSON.parse(raw.toString('utf8'));
    const candidate = payload?.error?.message ?? payload?.message ?? payload?.detail ?? (typeof payload?.error === 'string' ? payload.error : '');
    if (typeof candidate !== 'string') return '';
    const text = candidate.replace(/\s+/g, ' ').trim();
    return text.slice(0, 200);
  } catch { return ''; }
}

function invalidJsonRetryable(raw) {
  try {
    const payload = JSON.parse(raw.toString('utf8'));
    const code = String(payload?.code ?? payload?.error?.code ?? '');
    return code === 'invalid_json';
  } catch { return false; }
}

function redact(text, keys) {
  let out = String(text);
  for (const key of keys || []) if (typeof key === 'string' && key.length >= 8) out = out.split(key).join('***');
  return out;
}

const MEDIA_MIME = {'image/png': 'image/png', 'image/jpeg': 'image/jpeg', 'image/webp': 'image/webp', 'image/gif': 'image/gif'};

function sniffMime(buffer) {
  if (buffer.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))) return 'image/png';
  if (buffer.subarray(0, 3).equals(Buffer.from([0xff, 0xd8, 0xff]))) return 'image/jpeg';
  if (buffer.subarray(0, 4).toString() === 'GIF8') return 'image/gif';
  if (buffer.subarray(8, 12).toString() === 'WEBP') return 'image/webp';
  return '';
}

function workspacePath(value) {
  const workspace = process.env.AICODE_WORKSPACE;
  if (!workspace) throw new Error('宿主未提供工作区路径，无法读取本地参考图');
  if (path.isAbsolute(value) || value.startsWith('~/')) return value;
  const joined = path.posix.normalize(path.posix.join(workspace, value));
  if (!joined.startsWith(workspace.replace(/\/+$/, '') + '/')) throw new Error('本地参考图路径不能超出当前工作区');
  return joined;
}

async function jsonRequest(url, options = {}) {
  const response = await request(url, options);
  const raw = await bytes(response, MAX_JSON);
  if (!response.ok) throw new Error('服务返回 HTTP ' + response.status + '，请检查地址、凭据、额度和请求模板');
  try { return JSON.parse(raw.toString('utf8')); }
  catch { throw new Error('服务未返回有效 JSON，请检查接口地址'); }
}

function createHandlers(hostCall) {
  let queue = Promise.resolve();
  const serial = action => {
    const p = queue.then(action);
    queue = p.catch(() => {});
    return p;
  };
  const KEYS_SECRET = 'jingju.keys';
  async function readSecret(name) {
    const result = await hostCall('host.secrets.get', {key: name});
    return typeof result === 'string' ? result : (result?.value ?? result?.secret ?? '');
  }
  async function secret(kind) { return readSecret(kind + '.apiKey'); }
  const keySlot = (kind, profileId) => kind + ':' + profileId;
  async function keyMap() {
    const text = await readSecret(KEYS_SECRET);
    if (!text) return {};
    let parsed;
    try { parsed = JSON.parse(text); } catch { throw new Error('Key 存储已损坏，请在配置页重新填写 Key'); }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('Key 存储已损坏，请在配置页重新填写 Key');
    return parsed;
  }
  async function writeKeyMap(map) {
    const text = JSON.stringify(map);
    if (text.length > 60000) throw new Error('保存的 Key 总量超过宿主加密存储上限，请减少 Key 数量');
    await hostCall('host.secrets.set', {key: KEYS_SECRET, value: text});
  }
  async function keysOf(kind, profileId) {
    const list = (await keyMap())[keySlot(kind, profileId)];
    return Array.isArray(list) ? list.filter(k => typeof k === 'string' && k) : [];
  }
  let migratedKeys = false;
  let migratingKeys = null;
  async function ensureLegacyKeys(c) {
    if (migratedKeys) return;
    if (migratingKeys) return migratingKeys;
    migratingKeys = (async () => {
      const map = await keyMap();
      let changed = false;
      const legacyToDelete = [];
      for (const kind of ['image', 'video']) {
        const legacy = await secret(kind);
        if (!legacy) continue;
        const target = c[kind].profiles.find(p => p.endpoint) || c[kind].profiles[0];
        const slot = keySlot(kind, target.id);
        if (!Array.isArray(map[slot]) || !map[slot].length) {
          map[slot] = [legacy];
          legacyToDelete.push(kind + '.apiKey');
          changed = true;
        }
      }
      if (changed) {
        const text = JSON.stringify(map);
        if (text.length > 60000) throw new Error('保存的 Key 总量超过宿主加密存储上限，请减少 Key 数量；旧 Key 保留');
        await hostCall('host.secrets.set', {key: KEYS_SECRET, value: text});
        if (await readSecret(KEYS_SECRET) !== text) throw new Error('Key 迁移写入校验失败；旧 Key 保留');
        for (const name of legacyToDelete) {
          try { await hostCall('host.secrets.delete', {key: name}); } catch { /* 新密钥已验证，旧密钥保留在宿主加密存储 */ }
        }
      }
      migratedKeys = true;
    })();
    try { await migratingKeys; }
    finally { migratingKeys = null; }
  }
  async function publicConfig() {
    await cleanupMediaCache();
    const c = await config();
    await ensureLegacyKeys(c);
    const map = await keyMap();
    for (const kind of API_KINDS) {
      for (const p of c[kind].profiles) {
        const list = map[keySlot(kind, p.id)];
        p.keysCount = Array.isArray(list) ? list.filter(k => typeof k === 'string' && k).length : 0;
      }
      c[kind].hasKey = c[kind].profiles.some(p => p.keysCount > 0);
    }
    c.comfy.hasKey = Boolean(await secret('comfy'));
    return c;
  }
  function authHeaders(p, key) {
    if (typeof key !== 'string' || !key || /[\r\n]/.test(key)) throw new Error('API Key 格式无效，请在配置页重新填写');
    return {[p.authHeader || 'Authorization']: (p.authPrefix ?? 'Bearer ') + key};
  }
  async function comfyHeaders() {
    const key = await secret('comfy');
    return key ? authHeaders({authHeader: 'Authorization', authPrefix: 'Bearer '}, key) : {};
  }
  async function resolveMedia(value, label) {
    if (typeof value !== 'string' || !value.trim()) throw new Error(label + '不能为空');
    const text = value.trim();
    if (/^https?:\/\//i.test(text)) {
      const url = new URL(text);
      if (url.username || url.password) throw new Error(label + '地址不能包含账号密码');
      return text;
    }
    if (/^data:image\/(png|jpeg|webp|gif);base64,/i.test(text)) {
      if (text.length > 2 * 1024 * 1024) throw new Error(label + '的 data URL 超过 2MB');
      return text;
    }
    const file = workspacePath(text);
    const stat = await hostCall('host.fs.stat', {path: file});
    if (!stat.exists || stat.isDir) throw new Error(label + '文件不存在：' + text);
    if (stat.size > 512 * 1024) throw new Error(label + '本地文件 ' + Math.round(stat.size / 1024) + ' KiB，超过 512 KiB；请压缩后重试或改用可访问 URL');
    const read = await hostCall('host.fs.readBinary', {path: file});
    const buffer = Buffer.from(read.base64, 'base64');
    const mime = sniffMime(buffer);
    if (!mime) throw new Error(label + '不是受支持的图片（PNG/JPEG/WebP/GIF）');
    return 'data:' + mime + ';base64,' + read.base64;
  }
  let cacheCleaned = false;
  async function cleanupMediaCache() {
    if (cacheCleaned) return;
    cacheCleaned = true;
    try {
      const ids = new Set((await history()).map(r => r.id));
      for (const name of await fs.readdir(DATA)) {
        if (!name.endsWith('.media.json')) continue;
        if (ids.has(name.slice(0, -'.media.json'.length))) continue;
        await fs.unlink(path.join(DATA, name));
      }
    } catch { /* 缓存目录缺失或清理失败不影响主流程 */ }
  }
  async function requestWithKeys(kind, p, keys, build, pickError) {
    if (!keys.length) return request(p.endpoint, build({}));
    const start = Number.isInteger(p.keyCursor) && p.keyCursor >= 0 && p.keyCursor < keys.length ? p.keyCursor : 0;
    let last = null;
    for (let i = 0; i < keys.length; i++) {
      const index = (start + i) % keys.length;
      const response = await request(p.endpoint, build(authHeaders(p, keys[index])));
      if ([401, 403, 429].includes(response.status)) {
        await response.body?.cancel();
        last = index;
        continue;
      }
      return response;
    }
    throw pickError(keys.length, last === null ? 0 : last + 1);
  }
  async function listModels(args) {
    if (!API_KINDS.includes(args.kind)) throw new Error('接口类型无效');
    const c = await config();
    await ensureLegacyKeys(c);
    const saved = findProfile(c, args.kind, args.profileId);
    if (!saved) throw new Error('未找到该接口配置');
    const p = {...saved};
    if (args.profile !== undefined && (!args.profile || typeof args.profile !== 'object' || Array.isArray(args.profile))) throw new Error('接口配置必须是对象');
    for (const field of ['endpoint', 'modelsEndpoint', 'authHeader', 'authPrefix', 'modelFilter']) {
      const value = args.profile?.[field];
      if (value !== undefined) {
        if (typeof value !== 'string') throw new Error(field + ' 必须是文本');
        p[field] = field === 'authPrefix' ? value : value.trim();
      }
    }
    if (!p.endpoint) throw new Error('请先填写生成接口地址');
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(p.authHeader) || /^(host|content-length|connection|content-type)$/i.test(p.authHeader) || /[\r\n]/.test(p.authPrefix)) throw new Error('认证请求头配置无效');
    const url = modelsAddress(p);
    if (args.apiKey !== undefined && (typeof args.apiKey !== 'string' || /[\r\n]/.test(args.apiKey))) throw new Error('API Key 格式无效');
    const draftKey = typeof args.apiKey === 'string' ? args.apiKey.trim() : '';
    let keys = draftKey ? [draftKey] : await keysOf(args.kind, saved.id);
    if (!draftKey && keys.length && (!saved.endpoint || new URL(saved.endpoint).origin !== new URL(p.endpoint).origin)) throw new Error('服务地址已更改，请为新服务填写 Key 或先保存配置，避免发送原服务凭据');
    const response = await requestWithKeys(args.kind, {...p, endpoint: url}, keys, headers => ({headers, timeoutMs: 20000}), count => new Error('已尝试 ' + count + ' 个 Key 均被拒绝或限流，请检查 Key 与额度'));
    const raw = await bytes(response, MAX_JSON);
    if ([401, 403].includes(response.status)) throw new Error('HTTP ' + response.status + '：模型列表认证失败，请检查该接口的 API Key');
    if (response.status === 429) throw new Error('HTTP 429：模型列表请求过于频繁，请稍后再试');
    if (!response.ok) throw new Error('模型列表返回 HTTP ' + response.status + '，请检查高级选项中的模型列表地址');
    let payload;
    try { payload = JSON.parse(raw.toString('utf8')); }
    catch { throw new Error('模型列表接口未返回有效 JSON，请检查模型列表地址'); }
    const items = Array.isArray(payload) ? payload : Array.isArray(payload?.data) ? payload.data : payload?.models;
    if (!Array.isArray(items)) throw new Error('接口未返回有效模型列表，请检查模型列表地址');
    const models = new Map();
    for (const item of items) {
      const id = typeof item === 'string' ? item : item?.id ?? item?.model ?? item?.name;
      if (typeof id !== 'string' || !id.trim() || id.length > 512 || /[\u0000-\u001f]/.test(id)) continue;
      const name = typeof item?.name === 'string' && item.name.trim() ? item.name.trim().slice(0, 512) : id.trim();
      if (!models.has(id.trim())) models.set(id.trim(), {id: id.trim(), name});
    }
    let list = [...models.values()].sort((a, b) => a.id.localeCompare(b.id));
    if (p.modelFilter) list = list.filter(m => m.id.toLowerCase().includes(String(p.modelFilter).toLowerCase()));
    return {models: list, modelsEndpoint: url, filteredBy: p.modelFilter || ''};
  }
  async function history() { return readLocal('history.json', []); }
  async function store(record) {
    return serial(async () => {
      const records = await history();
      const index = records.findIndex(r => r.id === record.id);
      if (index === -1) records.unshift(record); else records[index] = record;
      await writeLocal('history.json', records.slice(0, 150));
      return record;
    });
  }
  function parseKeys(item, label) {
    if (item.clearKeys === true) return [];
    if (item.keys === undefined || item.keys === null) return null;
    const raw = Array.isArray(item.keys) ? item.keys : typeof item.keys === 'string' ? item.keys.split(/\r?\n/) : null;
    if (!raw) throw new Error(label + ' 的 Key 必须是数组或换行分隔的文本');
    if (raw.length > MAX_KEYS) throw new Error(label + ' 最多保存 ' + MAX_KEYS + ' 个 Key');
    const keys = [];
    for (const value of raw) {
      if (value === undefined || value === null) continue;
      if (typeof value !== 'string') throw new Error(label + ' 的 Key 必须是文本');
      const key = value.trim();
      if (!key) continue;
      if (key.length > 4096 || /[\r\n]/.test(key)) throw new Error(label + ' 的 Key 格式无效');
      keys.push(key);
    }
    return [...new Set(keys)];
  }
  function validateProfile(kind, item, index, existing) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw new Error('第 ' + (index + 1) + ' 个接口配置格式无效');
    const previous = existing.find(p => p.id === item.id);
    const next = previous ? {...previous} : profile(kind);
    for (const field of PROFILE_FIELDS) {
      if (item[field] === undefined) continue;
      if (typeof item[field] !== 'string') throw new Error(field + ' 必须是文本');
      next[field] = field === 'authPrefix' ? item[field] : item[field].trim();
    }
    if (item.name !== undefined) {
      if (typeof item.name !== 'string') throw new Error('配置名称必须是文本');
      next.name = item.name.trim().slice(0, 80) || '配置 ' + (index + 1);
    }
    if (!previous) next.id = typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,40}$/.test(item.id) ? item.id : 'p' + crypto.randomUUID().slice(0, 8);
    address(next.endpoint, true);
    if (next.statusEndpoint) address(next.statusEndpoint.replaceAll('{id}', 'example'));
    if (next.modelsEndpoint) modelsAddress(next);
    if (!/^[!#$%&'*+.^_`|~0-9A-Za-z-]+$/.test(next.authHeader) || /^(host|content-length|connection|content-type)$/i.test(next.authHeader) || /[\r\n]/.test(next.authPrefix)) throw new Error('认证请求头配置无效：' + next.name);
    if (item.requestTemplate !== undefined) {
      if (!item.requestTemplate || typeof item.requestTemplate !== 'object' || Array.isArray(item.requestTemplate) || JSON.stringify(item.requestTemplate).length > 60000) throw new Error('请求模板必须为 JSON 对象且不超过 60KB：' + next.name);
      template(item.requestTemplate, {model: '', prompt: '', size: '', n: 1, seconds: 5, source_image: '', image_urls: [], negative_prompt: '', seed: 0, ...(kind === 'audio' ? {text: '', voice: '', format: 'mp3'} : {})});
      next.requestTemplate = item.requestTemplate;
    }
    if (item.response !== undefined) {
      if (!item.response || typeof item.response !== 'object' || Array.isArray(item.response)) throw new Error('响应映射必须为 JSON 对象：' + next.name);
      next.response = {};
      for (const field of ['url', 'base64', 'taskId', 'status']) {
        const value = item.response[field] ?? '';
        if (typeof value !== 'string' || value.length > 200 || (value && !/^[a-zA-Z0-9_*.-]+$/.test(value))) throw new Error('响应路径无效：' + field);
        next.response[field] = value;
      }
    }
    return adaptProfile(kind, next);
  }
  async function saveConfig(args) {
    return serial(async () => {
      const c = await config();
      await ensureLegacyKeys(c);
      const map = await keyMap();
      let mapChanged = false;
      for (const kind of API_KINDS) {
        if (!args[kind]) continue;
        const input = args[kind];
        if (typeof input !== 'object' || Array.isArray(input)) throw new Error('接口配置必须是对象');
        const existing = c[kind].profiles;
        const incoming = Array.isArray(input.profiles) ? input.profiles : null;
        if (incoming && !incoming.length) throw new Error('每个类别至少保留一个接口配置');
        if (incoming && incoming.length > MAX_PROFILES) throw new Error('每个类别最多 ' + MAX_PROFILES + ' 个接口配置');
        const source = incoming || [{...existing[0], ...input}];
        const profiles = source.map((item, index) => validateProfile(kind, item, index, existing));
        const ids = new Set();
        for (const p of profiles) {
          if (ids.has(p.id)) throw new Error('接口配置 ID 重复：' + p.id);
          ids.add(p.id);
        }
        for (const [index, item] of source.entries()) {
          const keys = parseKeys(item, (profiles[index].name || '配置 ' + (index + 1)));
          if (keys === null) continue;
          const slot = keySlot(kind, profiles[index].id);
          if (!keys.length) delete map[slot];
          else map[slot] = keys;
          profiles[index].keyCursor = 0;
          mapChanged = true;
        }
        for (const p of existing) if (!ids.has(p.id)) {
          delete map[keySlot(kind, p.id)];
          mapChanged = true;
        }
        if (input.failover !== undefined && typeof input.failover !== 'boolean') throw new Error('故障转移开关必须是布尔值');
        const activeId = typeof input.activeId === 'string' && ids.has(input.activeId) ? input.activeId : profiles[0].id;
        c[kind] = {profiles, activeId, failover: input.failover === undefined ? c[kind].failover === true : input.failover === true};
      }
      if (args.comfy) {
        const baseUrl = String(args.comfy.baseUrl ?? c.comfy.baseUrl).trim().replace(/\/+$/, '');
        address(baseUrl);
        c.comfy = {baseUrl};
        if (args.comfy.apiKey !== undefined && (typeof args.comfy.apiKey !== 'string' || /[\r\n]/.test(args.comfy.apiKey))) throw new Error('ComfyUI Key 格式无效');
        if (args.comfy.apiKey?.trim()) await hostCall('host.secrets.set', {key: 'comfy.apiKey', value: args.comfy.apiKey.trim()});
      }
      if (args.outputDir !== undefined) c.outputDir = outputDirectory(args.outputDir);
      if (mapChanged) await writeKeyMap(map);
      await writeLocal('config.json', c);
      return publicConfig();
    });
  }
  async function targetDir(c, args) {
    const workspace = process.env.AICODE_WORKSPACE;
    const dir = outputDirectory(args.output_dir || c.outputDir);
    let target;
    if (path.isAbsolute(dir) || dir.startsWith('~/')) target = dir;
    else {
      if (!workspace) throw new Error('宿主未提供工作区路径，请配置绝对保存目录');
      target = path.posix.join(workspace, dir);
    }
    await hostCall('host.fs.mkdir', {path: target});
    return target;
  }
  async function saveMedia(record, buffers) {
    const workspace = process.env.AICODE_WORKSPACE || null;
    if (record.workspace !== workspace) throw new Error('工作区已切换，请回到创建任务的工作区查询');
    const files = [];
    const warnings = [];
    const deadline = Date.now() + 45000;
    const mediaHost = (method, args) => {
      const remaining = deadline - Date.now();
      if (remaining < 1000) throw new Error('本次保存时间预算不足，请通过任务查询继续保存');
      return hostCall(method, args, Math.min(10000, remaining));
    };
    for (let i = 0; i < buffers.length; i++) {
      let parts;
      try {
        if (deadline - Date.now() < 1500) throw new Error('本次保存时间预算不足，请通过任务查询继续保存');
        const {buffer, extension} = await buffers[i]();
        const file = path.posix.join(record.output_dir, record.id + '-' + (i + 1) + extension);
        if (buffer.length <= 512 * 1024) await mediaHost('host.fs.writeBinary', {path: file, base64: buffer.toString('base64')});
        else {
          // 大媒体用宿主分块写入，兼容 SSH 工作区，避免落到手机容器的同名路径。
          const partSize = 384 * 1024;
          parts = file + '.parts-' + crypto.randomUUID();
          await mediaHost('host.fs.mkdir', {path: parts});
          for (let offset = 0, n = 0; offset < buffer.length; offset += partSize, n++) {
            await mediaHost('host.fs.writeBinary', {path: parts + '/' + String(n).padStart(4, '0'), base64: buffer.subarray(offset, offset + partSize).toString('base64')});
          }
          const quote = s => "'" + s.replaceAll("'", "'\\''") + "'";
          const script = "import pathlib; p=pathlib.Path(" + JSON.stringify(parts) + ").expanduser(); target=pathlib.Path(" + JSON.stringify(file) + ").expanduser(); chunks=sorted(p.iterdir()); out=target.open('wb'); [out.write(c.read_bytes()) for c in chunks]; out.close(); [c.unlink() for c in chunks]; p.rmdir()";
          const result = await mediaHost('host.bash', {command: 'python3 -c ' + quote(script), timeout: Math.max(1, Math.min(10, Math.floor((deadline - Date.now()) / 1000)))});
          if (result.exitCode !== 0) throw new Error('大媒体写入失败，请检查工作区 Python3 环境');
        }
        files.push(file);
      } catch (e) {
        warnings.push('第 ' + (i + 1) + ' 个结果保存失败：' + e.message);
        if (parts) {
          try { await hostCall('host.fs.delete', {path: parts}, 3000); }
          catch { warnings.push('临时分片清理失败：' + parts); }
        }
      }
    }
    return {...record, files, warnings, media_complete: files.length === buffers.length};
  }
  function extension(kind, type = '', buffer, format = '') {
    if (kind === 'audio') {
      const types = {'audio/mpeg': '.mp3', 'audio/mp3': '.mp3', 'audio/wav': '.wav', 'audio/wave': '.wav', 'audio/x-wav': '.wav', 'audio/vnd.wave': '.wav', 'audio/ogg': '.ogg', 'application/ogg': '.ogg', 'audio/opus': '.opus', 'audio/flac': '.flac', 'audio/x-flac': '.flac', 'audio/aac': '.aac', 'audio/aacp': '.aac', 'audio/mp4': '.m4a', 'audio/x-m4a': '.m4a', 'audio/webm': '.webm', 'audio/pcm': '.pcm', 'audio/l16': '.pcm'};
      const mime = type.split(';')[0].trim().toLowerCase();
      if (types[mime]) return types[mime];
      if (buffer?.subarray(0, 4).toString() === 'RIFF' && buffer.subarray(8, 12).toString() === 'WAVE') return '.wav';
      if (buffer?.subarray(0, 4).toString() === 'fLaC') return '.flac';
      if (buffer?.subarray(0, 4).toString() === 'OggS') return '.ogg';
      if (buffer?.subarray(4, 8).toString() === 'ftyp') return '.m4a';
      if (buffer?.subarray(0, 3).toString() === 'ID3' || (buffer?.[0] === 0xff && (buffer[1] & 0xe0) === 0xe0 && (buffer[1] & 0x06) !== 0)) return '.mp3';
      if (buffer?.[0] === 0xff && (buffer[1] & 0xf6) === 0xf0) return '.aac';
      const formats = {mp3: '.mp3', mpeg: '.mp3', wav: '.wav', wave: '.wav', ogg: '.ogg', opus: '.opus', flac: '.flac', aac: '.aac', m4a: '.m4a', mp4: '.m4a', webm: '.webm', pcm: '.pcm'};
      return formats[String(format).toLowerCase()] || '.mp3';
    }
    const types = {'image/png': '.png', 'image/jpeg': '.jpg', 'image/webp': '.webp', 'image/gif': '.gif', 'video/mp4': '.mp4', 'video/webm': '.webm', 'video/quicktime': '.mov'};
    if (types[type.split(';')[0]]) return types[type.split(';')[0]];
    if (buffer?.subarray(0, 3).equals(Buffer.from([255, 216, 255]))) return '.jpg';
    if (buffer?.subarray(0, 4).toString() === 'GIF8') return '.gif';
    if (buffer?.subarray(8, 12).toString() === 'WEBP') return '.webp';
    return kind === 'video' ? '.mp4' : '.png';
  }
  async function applyResponse(record, payload, p) {
    const strings = key => valuesAt(payload, p.response[key]).filter(v => typeof v === 'string' && v);
    const urls = [...new Set(strings('url'))];
    for (const url of urls) {
      const u = new URL(url);
      if (!['http:', 'https:'].includes(u.protocol) || u.username || u.password) throw new Error('生成服务返回了不支持的媒体地址');
    }
    const base64 = strings('base64');
    const taskId = valuesAt(payload, p.response.taskId)[0];
    const rawState = String(valuesAt(payload, p.response.status)[0] ?? '').toLowerCase();
    const failed = ['failed', 'failure', 'error', 'cancelled', 'canceled', 'rejected'].includes(rawState);
    const completed = ['completed', 'complete', 'succeeded', 'success', 'done', 'finished'].includes(rawState);
    const status = failed ? 'failed' : urls.length || base64.length ? 'completed' : completed ? 'result_unavailable' : 'pending';
    if (!urls.length && !base64.length && taskId === undefined && !record.task_id && !failed) throw new Error('响应没有匹配的结果或任务 ID，请调整响应路径；任务可能已提交，请勿直接重复生成');
    let next = {...record, status, urls, task_id: taskId === undefined ? record.task_id : String(taskId), updated_at: new Date().toISOString()};
    if (failed) next.error = '服务报告任务失败，请在服务商控制台检查原因';
    if (status === 'result_unavailable') next.error = '任务已完成但未匹配媒体地址，请检查响应映射或从服务商控制台下载';
    if (status === 'completed' && record.save !== false && base64.length) await writeLocal(record.id + '.media.json', {urls, base64});
    await store(next);
    if (status === 'completed' && record.save !== false) {
      const buffers = urls.map(url => async () => {
        const response = await request(url, {timeoutMs: 15000, mediaOrigin: record.endpoint});
        if (!response.ok) throw new Error('媒体下载 HTTP ' + response.status);
        const buffer = await bytes(response, MAX_MEDIA);
        return {buffer, extension: extension(record.kind, response.headers.get('content-type') || '', record.kind === 'audio' ? buffer : undefined, record.format)};
      });
      buffers.push(...base64.map(encoded => async () => {
        const data = encoded.replace(/^data:[^;]+;base64,/, '');
        if (!/^[A-Za-z0-9+/\r\n]*={0,2}$/.test(data) || data.length > MAX_MEDIA * 1.4) throw new Error('返回的 Base64 数据无效或过大');
        const buffer = Buffer.from(data, 'base64');
        const mime = record.kind === 'audio' ? encoded.match(/^data:([^;]+);base64,/)?.[1] || '' : '';
        return {buffer, extension: extension(record.kind, mime, buffer, record.format)};
      }));
      next = await saveMedia(next, buffers);
      await store(next);
      if (next.media_complete) {
        try { await fs.unlink(path.join(DATA, record.id + '.media.json')); }
        catch (e) { if (e.code !== 'ENOENT') next.warnings.push('媒体缓存清理失败'); }
      }
    }
    return next;
  }
  async function rememberCursor(kind, profileId, cursor) {
    return serial(async () => {
      const c = await config();
      const p = c[kind].profiles.find(x => x.id === profileId);
      if (!p) return;
      p.keyCursor = cursor;
      await writeLocal('config.json', c);
    });
  }
  async function sendWithRotation(kind, p, build) {
    const keys = await keysOf(kind, p.id);
    // 无 Key 时按无鉴权接口调用；部分本地/自建网关不需要鉴权。
    const list = keys.length ? keys : [null];
    const start = Number.isInteger(p.keyCursor) && p.keyCursor >= 0 && p.keyCursor < list.length ? p.keyCursor : 0;
    const agnes = (() => { try { return new URL(p.endpoint).hostname === 'api.agnes-ai.cn'; } catch { return false; } })();
    let lastStatus = 0;
    for (let i = 0; i < list.length; i++) {
      const index = (start + i) % list.length;
      const key = list[index];
      const headers = key === null ? {} : authHeaders(p, key);
      for (let attempt = 0; ; attempt++) {
        const response = await request(p.endpoint, build(headers));
        if ([401, 403, 429].includes(response.status)) {
          await response.body?.cancel();
          lastStatus = response.status;
          if (list.length > 1) await rememberCursor(kind, p.id, (index + 1) % list.length);
          break;
        }
        const raw = await bytes(response, MAX_JSON);
        if (!response.ok) {
          if (response.status === 400 && attempt === 0 && agnes && invalidJsonRetryable(raw)) continue;
          const detail = redact(upstreamMessage(raw), keys);
          throw new Error('服务返回 HTTP ' + response.status + (detail ? '：' + detail : '') + '；请检查地址、凭据、模型和请求模板');
        }
        try { return JSON.parse(raw.toString('utf8')); } catch { throw new Error('服务未返回有效 JSON，请检查接口地址'); }
      }
    }
    const error = keys.length
      ? new Error('已尝试全部 ' + keys.length + ' 个 Key 均未通过（HTTP ' + lastStatus + '），请求未被受理；请检查 Key 或稍后重试')
      : new Error('接口返回 HTTP ' + lastStatus + '，该地址需要 Key 或拒绝匿名访问；请在配置页填写 Key');
    error.notSubmitted = true;
    throw error;
  }
  async function generate(kind, args) {
    const context = productionContext(args);
    if (typeof args.prompt !== 'string' || !args.prompt.trim() || args.prompt.length > 40000) throw new Error('提示词不能为空且不能超过 40000 字');
    if (args.prompt_approved !== true) throw new Error('请先获得用户对提示词的确认');
    if (kind === 'video' && args.source_image && args.source_selected !== true) throw new Error('使用源图片时必须明确声明用户已选定的源图片');
    if (args.n !== undefined && (!Number.isInteger(args.n) || args.n < 1 || args.n > 4)) throw new Error('图片数量必须为 1–4');
    if (args.seconds !== undefined && (!Number.isFinite(args.seconds) || args.seconds <= 0 || args.seconds > 120)) throw new Error('时长必须为 0–120 秒');
    if (kind === 'audio') {
      for (const field of ['model', 'size', 'voice', 'format']) {
        if (args[field] !== undefined && (typeof args[field] !== 'string' || args[field].length > 512 || /[\x00-\x1f\x7f]/.test(args[field]))) throw new Error(field + ' 必须是最多 512 个字符且不含控制字符的文本');
      }
    }
    const c = await config();
    await ensureLegacyKeys(c);
    const p = findProfile(c, kind, args.profile_id);
    if (!p) throw new Error('未找到接口配置：' + String(args.profile_id) + '；请先在配置页确认或重新选择');
    if (!p.endpoint) throw new Error('「' + p.name + '」尚未填写生成地址；请在「鲸影 → 接口」补齐，或使用已有生成插件');
    const referenceImages = args.image_urls || [];
    if (!Array.isArray(referenceImages) || referenceImages.length > 10) throw new Error('参考图最多 10 张');
    const resolvedImages = [];
    for (const item of referenceImages) resolvedImages.push(await resolveMedia(item, '参考图'));
    const sourceImage = args.source_image ? await resolveMedia(args.source_image, '源图片') : '';
    const variables = {model: args.model || p.model, prompt: args.prompt, size: args.size || (kind === 'image' ? '1024x1024' : kind === 'video' ? '720P' : ''), n: args.n ?? 1, seconds: args.seconds ?? 5, source_image: sourceImage, image_urls: resolvedImages, negative_prompt: args.negative_prompt || '', seed: args.seed ?? 0, ...(kind === 'audio' ? {text: args.prompt, voice: args.voice || '', format: args.format || 'mp3'} : {})};
    // failover 默认关闭；只有用户显式开启时，才在“请求确定未被受理”的情况下按顺序尝试其他配置。
    const candidates = [p];
    if (c[kind].failover) {
      for (const other of c[kind].profiles) {
        if (other.id !== p.id && other.endpoint) candidates.push(other);
      }
    }
    const compatibleCandidates = candidates.filter((candidate, index) => {
      const requestTemplate = JSON.stringify(candidate.requestTemplate);
      const missing = sourceImage && !requestTemplate.includes('{{source_image}}')
        ? '{{source_image}}'
        : resolvedImages.length && !requestTemplate.includes('{{image_urls}}') ? '{{image_urls}}' : '';
      if (!missing) return true;
      if (index === 0) throw new Error('接口“' + candidate.name + '”请求模板未包含 ' + missing + '，已停止提交');
      return false;
    });
    const requestBody = (candidate, model = variables.model) => {
      const result = omitEmptyMediaInputs(template(candidate.requestTemplate, {...variables, model}));
      if (kind === 'video' && result?.mode === 'keyframe' && !sourceImage) result.mode = 'text';
      return result;
    };
    const body = requestBody(p);
    const outputDir = await targetDir(c, args);
    const record = {id: crypto.randomUUID(), kind, status: 'submitting', urls: [], files: [], created_at: new Date().toISOString(), workspace: process.env.AICODE_WORKSPACE || null, endpoint: p.endpoint, profile_id: p.id, output_dir: outputDir, save: args.save !== false, model: variables.model, prompt_preview: args.prompt.slice(0, 120), mode: kind === 'audio' ? 'text-to-audio' : kind === 'video' ? (sourceImage ? 'image-to-video' : 'text-to-video') : (resolvedImages.length ? 'image-to-image' : 'text-to-image'), ...(kind === 'audio' ? {seconds: variables.seconds, voice: variables.voice, format: variables.format} : {}), ...context};
    await store(record);
    const tried = [];
    for (const [index, candidate] of compatibleCandidates.entries()) {
      const attemptBody = candidate === p ? body : requestBody(candidate, candidate.model || variables.model);
      const attemptRecord = index === 0 ? record : {...record, profile_id: candidate.id, endpoint: candidate.endpoint, failover_from: p.id};
      if (index > 0) {
        tried.push(p.name);
        await store(attemptRecord);
      }
      try {
        const payload = await sendWithRotation(kind, candidate, headers => ({method: 'POST', headers: {'Content-Type': 'application/json', ...headers}, body: JSON.stringify(attemptBody), timeoutMs: 60000}));
        const result = await applyResponse(attemptRecord, payload, candidate);
        return index > 0 ? {...result, failover: {from: tried, to: candidate.name}} : result;
      } catch (e) {
        const latest = (await history()).find(r => r.id === record.id) || attemptRecord;
        const safeToFailover = compatibleCandidates.length > index + 1 && (e.notSubmitted === true || /无法连接服务/.test(e.message));
        if (safeToFailover) continue;
        await store({...latest, status: latest.status === 'submitting' ? (e.notSubmitted ? 'failed' : 'submission_unknown') : latest.status, error: e.message});
        throw new Error(e.message + (tried.length ? '（已尝试：' + tried.concat(candidate.name).join('、') + '）' : '') + '；本地记录 ID：' + record.id);
      }
    }
    throw new Error('没有可用的接口配置；本地记录 ID：' + record.id);
  }
  const polling = new Map();
  async function taskStatus(args) {
    if (typeof args.id !== 'string') throw new Error('请输入本地任务记录 ID');
    if (args.abandon === true) {
      return serial(async () => {
        const records = await history();
        const record = records.find(r => r.id === args.id);
        if (!record) throw new Error('未找到任务记录');
        if (['completed', 'failed', 'abandoned'].includes(record.status)) return record;
        const next = {...record, status: 'abandoned', error: record.error || '已标记为放弃，不再查询', updated_at: new Date().toISOString()};
        records[records.indexOf(record)] = next;
        await writeLocal('history.json', records.slice(0, 150));
        try { await fs.unlink(path.join(DATA, record.id + '.media.json')); } catch { /* 没有缓存文件 */ }
        return next;
      });
    }
    const wait = Math.min(Math.max(Number(args.wait_seconds) || 0, 0), 90);
    const deadline = Date.now() + wait * 1000;
    for (;;) {
      const result = await pollOnce(args.id);
      if (!wait) return result;
      const done = ['completed', 'failed', 'abandoned', 'result_unavailable', 'submission_unknown'].includes(result.status) || !result.task_id;
      if (done || Date.now() + 6000 > deadline) return result;
      await new Promise(resolve => setTimeout(resolve, 4000));
    }
  }
  async function pollOnce(id) {
    if (polling.has(id)) return polling.get(id);
    const work = (async () => {
      const record = (await history()).find(r => r.id === id);
      if (!record) throw new Error('未找到任务记录');
      if (record.workspace !== (process.env.AICODE_WORKSPACE || null)) throw new Error('请回到创建任务的工作区查询');
      if (record.kind === 'comfy') {
        if (!record.task_id) return {...record, error: record.error || 'ComfyUI 未返回任务 ID，请先在队列中核实，不要重复提交'};
        return comfyHistory(record);
      }
      if (['failed', 'abandoned'].includes(record.status) || (record.status === 'completed' && (record.save === false || record.media_complete === true))) return record;
      if (record.status === 'completed' && record.media_complete !== true) {
        const cached = await readLocal(record.id + '.media.json', {urls: record.urls || [], base64: []});
        return applyResponse(record, cached, {response: {url: 'urls.*', base64: 'base64.*', taskId: '', status: ''}});
      }
      if (!record.task_id) return {...record, error: record.error || '尚未获取服务商任务 ID，请在服务商控制台核实；不要重复提交'};
      const c = await config();
      const p = findProfile(c, record.kind, record.profile_id);
      if (!p) throw new Error('生成该任务的接口配置已被删除，请先在服务商控制台确认结果，再用 task_status 无法继续查询');
      if (p.endpoint !== record.endpoint) throw new Error('生成接口已更改，请恢复原接口后查询任务');
      if (!p.statusEndpoint || !p.statusEndpoint.includes('{id}')) throw new Error('请配置包含 {id} 的任务查询地址');
      if (new URL(p.statusEndpoint).origin !== new URL(record.endpoint).origin) throw new Error('查询地址必须与生成接口同源，以免向其他服务发送凭据');
      const url = p.statusEndpoint.replaceAll('{id}', encodeURIComponent(record.task_id));
      const payload = await sendWithRotation(record.kind, {...p, endpoint: url}, headers => ({headers, timeoutMs: 30000}));
      return applyResponse(record, payload, p);
    })();
    polling.set(id, work);
    try { return await work; } finally { polling.delete(id); }
  }
  async function generateBatch(args) {
    if (!['image', 'video'].includes(args.kind)) throw new Error('kind 必须是 image 或 video');
    if (!Array.isArray(args.items) || !args.items.length) throw new Error('items 不能为空');
    if (args.items.length > 5) throw new Error('单次最多 5 个镜头；更多请分多次调用');
    if (args.prompt_approved !== true) throw new Error('请先获得用户对这一批提示词的确认');
    const batchContext = productionContext(args);
    for (const item of args.items) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) continue;
      productionContext({...batchContext, ...item});
    }
    const results = [];
    for (const [index, item] of args.items.entries()) {
      if (!item || typeof item !== 'object' || Array.isArray(item)) { results.push({index, ok: false, error: '条目必须是对象'}); continue; }
      try {
        const itemContext = {...batchContext, ...productionContext(item)};
        const record = await generate(args.kind, {...item, ...itemContext, prompt_approved: true, source_selected: item.source_selected === undefined ? args.source_selected : item.source_selected});
        results.push({index, ok: true, id: record.id, episode_id: record.episode_id || null, scene_id: record.scene_id || null, shot_id: record.shot_id || null, status: record.status, task_id: record.task_id || null, files: record.files, urls: record.urls, warnings: record.warnings || []});
      } catch (e) {
        results.push({index, ok: false, error: e.message});
      }
    }
    return {kind: args.kind, submitted: results.filter(r => r.ok).length, results};
  }
  const PROJECT_STATE = 'jingju/project-state.json';
  function projectId(value) {
    if (value === undefined || value === null || value === '' || value === 'default') return 'default';
    if (typeof value !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(value)) throw new Error('项目 ID 只能包含字母、数字、下划线或连字符，最长 64');
    return value;
  }
  async function projectFile(id = 'default') {
    const workspace = process.env.AICODE_WORKSPACE;
    if (!workspace) throw new Error('宿主未提供工作区路径');
    return id === 'default' ? path.posix.join(workspace, PROJECT_STATE) : path.posix.join(workspace, 'jingju', 'projects', id + '.json');
  }
  async function projectIndexFile() {
    const workspace = process.env.AICODE_WORKSPACE;
    if (!workspace) throw new Error('宿主未提供工作区路径');
    return path.posix.join(workspace, 'jingju', 'projects', 'index.json');
  }
  async function projectList() {
    const file = await projectIndexFile();
    let defaultTitle = '默认项目';
    try {
      const current = JSON.parse((await hostCall('host.fs.read', {path: await projectFile('default')})).content);
      if (typeof current?.project?.title === 'string' && current.project.title.trim()) defaultTitle = current.project.title.trim().slice(0, 200);
    } catch {}
    let entries = [];
    try {
      const result = await hostCall('host.fs.read', {path: file});
      const parsed = JSON.parse(result.content);
      if (Array.isArray(parsed)) entries = parsed.filter(item => item && typeof item.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(item.id));
    } catch (error) {
      if (/不是合法 JSON/.test(error.message)) throw new Error('项目列表不是合法 JSON');
    }
    return {projects: [{id:'default', title:defaultTitle}, ...entries.filter(item => item.id !== 'default').map(item => ({id:item.id, title:String(item.title || '未命名项目'), updated_at:item.updated_at || ''}))]};
  }
  async function projectGet(args = {}) {
    const id = projectId(args.projectId);
    const file = await projectFile(id);
    const template = JSON.parse(await fs.readFile(path.join(ROOT, 'templates/project-state.json'), 'utf8'));
    try {
      const read = await hostCall('host.fs.read', {path: file});
      let state;
      try { state = JSON.parse(read.content); } catch { throw new Error('项目状态文件不是合法 JSON：' + file); }
      return {path: file, exists: true, state};
    } catch (e) {
      if (/不是合法 JSON/.test(e.message)) throw e;
      return {path: file, exists: false, state: template};
    }
  }
  async function projectSet(args) {
    if (!args.state || typeof args.state !== 'object' || Array.isArray(args.state)) throw new Error('state 必须是 JSON 对象');
    const id = projectId(args.projectId);
    const state = {...args.state};
    const text = JSON.stringify(state, null, 2);
    if (text.length > 512 * 1024) throw new Error('项目状态超过 512 KB');
    const file = await projectFile(id);
    await hostCall('host.fs.mkdir', {path: path.posix.dirname(file)});
    await hostCall('host.fs.write', {path: file, content: text});
    let warning = '';
    if (id !== 'default') {
      try {
        const indexFile = await projectIndexFile();
        let index = [];
        try { const parsed = JSON.parse((await hostCall('host.fs.read', {path:indexFile})).content); if (Array.isArray(parsed)) index = parsed; } catch {}
        const entry = {id, title:String(state.project?.title || '未命名项目'), updated_at:new Date().toISOString()};
        const position = index.findIndex(item => item?.id === id);
        if (position < 0) index.push(entry); else index[position] = {...index[position], ...entry};
        await hostCall('host.fs.write', {path:indexFile, content:JSON.stringify(index, null, 2)});
      } catch (error) {
        warning = '项目已保存，但项目列表更新失败：' + error.message;
      }
    }
    return {path: file, projectId:id, saved: true, size: text.length, ...(warning ? {warning} : {})};
  }
  function workflowFileName(name) {
    if (typeof name !== 'string' || !/^[A-Za-z0-9_-]{1,64}$/.test(name)) throw new Error('工作流名称只能用字母、数字、下划线、连字符，最长 64');
    return path.join(DATA, 'workflows', name + '.json');
  }
  function validateWorkflow(workflow) {
    if (!workflow || typeof workflow !== 'object' || Array.isArray(workflow) || !Object.keys(workflow).length) throw new Error('请提供 ComfyUI API 格式工作流 JSON，不能使用画布格式');
    for (const node of Object.values(workflow)) if (!node?.class_type || !node.inputs || typeof node.inputs !== 'object') throw new Error('工作流节点必须包含 class_type 和 inputs');
    if (JSON.stringify(workflow).length > 512 * 1024) throw new Error('工作流超过 512 KB');
    return workflow;
  }
  async function workflowSave(args) {
    const file = workflowFileName(args.name);
    if (args.prompt_approved !== true) throw new Error('请先确认工作流内容');
    const workflow = validateWorkflow(args.workflow);
    await fs.mkdir(path.dirname(file), {recursive: true, mode: 0o700});
    await fs.writeFile(file, JSON.stringify(workflow, null, 2), {encoding: 'utf8', mode: 0o600});
    return {name: args.name, saved: true};
  }
  async function workflowList() {
    try {
      const names = (await fs.readdir(path.join(DATA, 'workflows'))).filter(n => n.endsWith('.json')).map(n => n.slice(0, -5));
      return {workflows: names.sort()};
    } catch (e) {
      if (e.code === 'ENOENT') return {workflows: []};
      throw new Error('工作流目录读取失败');
    }
  }
  async function workflowGet(args) {
    const file = workflowFileName(args.name);
    try {
      return {name: args.name, workflow: JSON.parse(await fs.readFile(file, 'utf8'))};
    } catch (e) {
      if (e.code === 'ENOENT') throw new Error('未找到工作流：' + args.name);
      throw new Error('工作流读取失败：' + args.name);
    }
  }
  async function comfyCheck() {
    const c = await config();
    const headers = await comfyHeaders();
    const stats = await jsonRequest(c.comfy.baseUrl + '/system_stats', {headers});
    return {ok: true, baseUrl: c.comfy.baseUrl, system: stats.system || {}, devices: stats.devices || []};
  }
  async function comfySubmit(args) {
    if (args.prompt_approved !== true) throw new Error('请先确认工作流和提示词');
    const context = productionContext(args);
    let workflow = args.workflow;
    if (!workflow && args.workflow_name) workflow = (await workflowGet({name: args.workflow_name})).workflow;
    validateWorkflow(workflow);
    const c = await config();
    const r = {id: crypto.randomUUID(), kind: 'comfy', status: 'submitting', urls: [], files: [], created_at: new Date().toISOString(), workspace: process.env.AICODE_WORKSPACE || null, endpoint: c.comfy.baseUrl, output_dir: await targetDir(c, args), save: args.save !== false, ...context};
    await store(r);
    try {
      const result = await jsonRequest(c.comfy.baseUrl + '/prompt', {method: 'POST', headers: {'Content-Type': 'application/json', ...await comfyHeaders()}, body: JSON.stringify({prompt: workflow, client_id: r.id})});
      if (!result.prompt_id) throw new Error('ComfyUI 未返回 prompt_id，请检查工作流节点');
      return store({...r, task_id: String(result.prompt_id), status: 'pending'});
    } catch (e) { await store({...r, status: 'submission_unknown', error: e.message}); throw e; }
  }
  async function comfyHistory(record) {
    if (record.status === 'failed' || (record.status === 'completed' && (record.save === false || record.media_complete === true))) return record;
    const c = await config();
    if (record.endpoint !== c.comfy.baseUrl) throw new Error('ComfyUI 地址已更改，请恢复原地址后查询');
    const headers = await comfyHeaders();
    const payload = await jsonRequest(record.endpoint + '/history/' + encodeURIComponent(record.task_id), {headers});
    const data = payload[record.task_id];
    if (!data) return record;
    if (data.status?.status_str === 'error') return store({...record, status: 'failed', error: 'ComfyUI 执行失败，请检查节点与模型'});
    if (data.status?.completed !== true && data.status?.status_str !== 'success') return record;
    const urls = [];
    let kind = 'image';
    for (const output of Object.values(data.outputs || {})) for (const field of ['images', 'gifs', 'videos']) {
      for (const item of output[field] || []) {
        if (!item.filename) continue;
        if (field !== 'images') kind = 'video';
        const query = new URLSearchParams({filename: item.filename, subfolder: item.subfolder || '', type: item.type || 'output'});
        urls.push(record.endpoint + '/view?' + query);
      }
    }
    let next = {...record, status: urls.length ? 'completed' : 'result_unavailable', urls};
    await store(next);
    if (urls.length && record.save !== false) {
      next = await saveMedia(next, urls.map(url => async () => {
        const response = await request(url, {headers, timeoutMs: 15000});
        if (!response.ok) throw new Error('ComfyUI 下载 HTTP ' + response.status);
        return {buffer: await bytes(response, MAX_MEDIA), extension: extension(kind, response.headers.get('content-type') || '')};
      }));
      await store(next);
    }
    return next;
  }
  const handlers = {
    'ui.getConfig': publicConfig,
    'ui.saveConfig': saveConfig,
    'ui.listModels': listModels,
    'ui.clearKey': async args => {
      if (args.kind === 'comfy') {
        await hostCall('host.secrets.delete', {key: 'comfy.apiKey'});
        return {cleared: true};
      }
      if (!API_KINDS.includes(args.kind)) throw new Error('凭据类型无效');
      return serial(async () => {
        const c = await config();
        const p = findProfile(c, args.kind, args.profileId);
        if (!p) throw new Error('未找到该接口配置');
        const map = await keyMap();
        delete map[keySlot(args.kind, p.id)];
        await writeKeyMap(map);
        await hostCall('host.secrets.delete', {key: args.kind + '.apiKey'});
        return {cleared: true, profileId: p.id, keysCount: 0};
      });
    },
    'ui.testConnection': async args => {
      if (args.kind === 'comfy') return {...await comfyCheck(), message: 'ComfyUI 在线'};
      if (!API_KINDS.includes(args.kind)) throw new Error('接口类型无效');
      const c = await config();
      await ensureLegacyKeys(c);
      const p = findProfile(c, args.kind, args.profileId);
      if (!p) throw new Error('未找到该接口配置');
      if (!p.endpoint) throw new Error('请先保存接口地址');
      const endpoint = new URL(p.endpoint);
      const keys = await keysOf(args.kind, p.id);
      const isAgnes = endpoint.hostname === 'api.agnes-ai.cn';
      const url = isAgnes ? endpoint.origin + '/v1/models' : p.endpoint;
      const response = await requestWithKeys(args.kind, {...p, endpoint: url}, keys, headers => (isAgnes ? {headers, timeoutMs: 20000} : {method: 'OPTIONS', headers, timeoutMs: 20000}), count => new Error('已尝试 ' + count + ' 个 Key 均被拒绝或限流，请检查 Key'));
      const raw = await bytes(response, MAX_JSON);
      if (response.status >= 500) throw new Error('HTTP ' + response.status + '：服务端错误，请稍后再试');
      if (isAgnes) {
        if (!response.ok) throw new Error('HTTP ' + response.status + (upstreamMessage(raw) ? '：' + upstreamMessage(raw) : '') + '；模型列表检查失败');
        let payload;
        try { payload = JSON.parse(raw.toString('utf8')); } catch { throw new Error('模型接口未返回有效 JSON'); }
        if (!Array.isArray(payload.data)) throw new Error('模型接口未返回有效列表，请检查地址');
        if (p.model && !payload.data.some(item => item.id === p.model)) throw new Error('认证已通过，但模型列表中没有当前所选模型，请检查模型名称');
        return {ok: true, status: 200, keysCount: keys.length, message: 'Agnes 认证与模型列表检查通过；未提交生成任务，不代表生成额度充足'};
      }
      if ([401, 403].includes(response.status)) throw new Error('HTTP ' + response.status + '：认证被拒绝，请检查 Key');
      if (response.status === 405) return {ok: null, status: response.status, keysCount: keys.length, message: '地址可达但不支持 OPTIONS；连接未完成认证，使用“加载模型列表”或实际生成进一步确认'};
      if (!response.ok) return {ok: false, status: response.status, keysCount: keys.length, message: '接口地址返回 HTTP ' + response.status + '，请检查生成路径'};
      return {ok: true, status: response.status, keysCount: keys.length, message: '地址可达（HTTP ' + response.status + '）；未提交生成任务，不代表模型权限或额度充足'};
    },
    'ui.exportConfig': async () => {
      const c = await config();
      const payload = {outputDir: c.outputDir, comfy: {baseUrl: c.comfy.baseUrl}};
      for (const kind of API_KINDS) {
        payload[kind] = {
          activeId: c[kind].activeId,
          failover: c[kind].failover === true,
          profiles: c[kind].profiles.map(p => ({...p, keyCursor: undefined, keysCount: undefined}))
        };
      }
      return {json: JSON.stringify(payload, null, 2)};
    },
    'ui.importConfig': async args => {
      if (typeof args.json !== 'string' || !args.json.trim()) throw new Error('请粘贴配置 JSON');
      if (args.json.length > 512 * 1024) throw new Error('配置 JSON 超过 512 KB');
      let parsed;
      try { parsed = JSON.parse(args.json); } catch { throw new Error('配置不是合法 JSON'); }
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('配置必须是 JSON 对象');
      const payload = {outputDir: parsed.outputDir, comfy: parsed.comfy};
      let count = 0;
      for (const kind of API_KINDS) {
        if (!parsed[kind]) continue;
        payload[kind] = {activeId: parsed[kind].activeId, failover: parsed[kind].failover === true, profiles: parsed[kind].profiles};
        count += Array.isArray(parsed[kind].profiles) ? parsed[kind].profiles.length : 0;
      }
      if (!count) throw new Error('配置里没有可导入的接口');
      const saved = await saveConfig(payload);
      return {imported: count, config: saved};
    },
    'ui.resources': async args => {
      const resources = {'guide': true, 'contracts': 'references/stage-output-contracts.md', 'project-state': 'templates/project-state.json', 'character-card': 'templates/character-card.json', 'shot-card': 'templates/shot-card.json', 'comfy-params': 'templates/comfy-params.json'};
      if (!Object.hasOwn(resources, args.name)) throw new Error('未知资源名称');
      let content = args.name === 'guide'
        ? await fs.readFile(path.join(__dirname, '../skills/jingju/SKILL.md'), 'utf8')
        : await fs.readFile(path.join(ROOT, resources[args.name]), 'utf8');
      if (args.name === 'contracts') content = content.replaceAll('image2', '图片生成');
      return {name: args.name, content};
    },
    'tools.status': async () => ({config: await publicConfig(), history: (await history()).filter(r => r.workspace === (process.env.AICODE_WORKSPACE || null)).slice(0, 30)}),
    'tools.generateImage': args => generate('image', args),
    'tools.generateVideo': args => generate('video', args),
    'tools.generateAudio': args => generate('audio', args),
    'tools.taskStatus': taskStatus,
    'tools.generateBatch': generateBatch,
    'tools.projectGet': projectGet,
    'tools.projectList': projectList,
    'tools.projectSet': projectSet,
    'tools.workflowSave': workflowSave,
    'tools.workflowList': workflowList,
    'tools.workflowGet': workflowGet,
    'tools.comfyCheck': comfyCheck,
    'tools.comfySubmit': comfySubmit
  };
  return handlers;
}

function serve() {
  let sequence = 0;
  const pending = new Map();
  const send = value => process.stdout.write(JSON.stringify(value) + '\n');
  const hostCall = (method, params, timeoutMs = 15000) => new Promise((resolve, reject) => {
    const id = 'host-' + (++sequence);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('宿主调用超时：' + method)); }, timeoutMs);
    pending.set(id, {resolve, reject, timer});
    send({jsonrpc: '2.0', id, method, params});
  });
  const handlers = createHandlers(hostCall);
  const input = readline.createInterface({input: process.stdin, crlfDelay: Infinity});
  input.on('line', line => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (!message || typeof message !== 'object') return;
    if (!message.method) {
      const p = pending.get(message.id);
      if (p) { clearTimeout(p.timer); pending.delete(message.id); message.error ? p.reject(new Error('宿主接口失败：' + (message.error.code || 'UNKNOWN'))) : p.resolve(message.result); }
      return;
    }
    if (message.id === undefined) return;
    Promise.resolve().then(() => {
      const handler = message.params?.handler;
      const allowed = message.method === 'ui.invoke' || (message.method === 'tool.invoke' && handler?.startsWith('tools.'));
      if (!allowed || !Object.hasOwn(handlers, handler)) throw new Error('未知调用或 handler');
      return handlers[handler](message.params?.args || {});
    }).then(result => send({jsonrpc: '2.0', id: message.id, result}), e => send({jsonrpc: '2.0', id: message.id, error: {code: 'PLUGIN_ERROR', message: e.message}}));
  });
  input.on('close', () => { for (const p of pending.values()) { clearTimeout(p.timer); p.reject(new Error('宿主连接已关闭')); } pending.clear(); });
}

module.exports = {createHandlers, valuesAt, template, address, adaptProfile, modelsAddress, normalizeKind};
if (require.main === module) serve();
