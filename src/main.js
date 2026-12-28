'use strict';

/**
 * VideoHub 运行时。
 *
 * 宿主通过 stdio NDJSON 调用 handler：
 *   tool.invoke / ui.invoke / hook.invoke
 *
 * 设计要点：
 * - 平台清单记录 API、网关与网页会话接入方式，额度仅作入口提示。
 * - 图片输入仅传入明确提供的公开 HTTPS 地址；不扫描工作区或读取本地图片。
 * - 账号凭据优先通过 AiCode 加密 secrets API 保存，并迁移旧版设置文件中的同类字段。
 */

const fs = require('fs');
const path = require('path');
const readline = require('readline');
const dns = require('dns').promises;
const net = require('net');
const https = require('https');
const crypto = require('crypto');
const { createHandlers: createJingjuHandlers } = require('./jingju.cjs');

const PLUGIN_DATA_DIR = process.env.AICODE_DATA_DIR || path.join(process.env.HOME || '/root', '.aicode-plugin-data');
const DATA_DIR = path.join(PLUGIN_DATA_DIR, 'videohub');
const LEGACY_JINGJU_DATA_DIR = process.env.AICODE_DATA_DIR
  ? path.join(path.dirname(PLUGIN_DATA_DIR), 'local.jingju-studio')
  : path.join(process.env.HOME || '/root', '.aicode', 'plugins', 'data', 'local.jingju-studio');
const SETTINGS_FILE = path.join(DATA_DIR, 'settings.json');
const MEDIA_DIR = path.join(DATA_DIR, 'videos');

/* ------------------------------------------------------------------ *
 * 平台清单
 * api: 可调用的集成适配器；officialApi 区分平台官方接口与网关/会话接口。
 * ------------------------------------------------------------------ */
const PLATFORMS = [
  {
    id: 'zhipu',
    name: '智谱 CogVideoX-Flash',
    region: '国内直连',
    register: 'https://open.bigmodel.cn/usercenter/proj-mgmt/apikeys',
    homepage: 'https://open.bigmodel.cn',
    cookieUrl: 'https://open.bigmodel.cn',
    tokenCookie: 'bigmodel_token_production',
    quota: '模型额度、价格和并发限制以智谱控制台当前说明为准',
    refresh: '以控制台规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'zhipu',
    keyHint: '在「API Keys」页创建，形如 xxxxxxxx.xxxxxxxx',
    needRealName: true,
  },
  {
    id: 'minimax',
    name: 'MiniMax H3',
    region: '国内直连 / 国际站',
    register: 'https://platform.minimaxi.com',
    homepage: 'https://platform.minimaxi.com',
    cookieUrl: 'https://platform.minimaxi.com',
    quota: 'H3 API 按量付费；可选中国区或国际区 API 端点',
    refresh: '以账户计费规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'minimax',
    keyHint: '创建 API Key，需选用按量付费 API',
    needRealName: true,
  },
  {
    id: 'vidu',
    name: 'Vidu',
    region: '国内直连',
    register: 'https://www.vidu.cn',
    homepage: 'https://www.vidu.cn',
    cookieUrl: 'https://www.vidu.cn',
    apiRegion: 'cn',
    quota: '价格和额度以 Vidu 控制台当前说明为准',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'vidu',
    keyHint: '在控制台创建 API Key（形如 vda_xxx）',
    needRealName: false,
  },
  {
    id: 'runninghub-cn',
    name: 'RunningHub 国内站',
    region: '国内直连',
    register: 'https://www.runninghub.cn',
    homepage: 'https://www.runninghub.cn',
    cookieUrl: 'https://www.runninghub.cn',
    quota: '按 API 与模型计费；具体价格以 RunningHub 控制台为准',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'runninghub',
    keyHint: 'API Key 页面创建；模型 API 需企业级-共享 Key',
    needRealName: false,
    extra: 'seedance-2.0-global/text-to-video + image-to-video',
  },
  {
    id: 'runninghub-ai',
    name: 'RunningHub 国际站',
    region: '需梯子',
    register: 'https://www.runninghub.ai',
    homepage: 'https://www.runninghub.ai',
    cookieUrl: 'https://www.runninghub.ai',
    quota: '按 API 与模型计费；具体价格以 RunningHub 控制台为准',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'runninghub',
    keyHint: 'API Key 页面创建；模型 API 需企业级-共享 Key',
    needRealName: false,
    extra: 'seedance-2.0-global/text-to-video + image-to-video',
  },
  {
    id: 'doubao',
    name: '豆包 Seedance（火山方舟）',
    region: '中国区（北京）',
    register: 'https://console.volcengine.com/ark/region:ark+cn-beijing/apiKey',
    homepage: 'https://www.volcengine.com/product/ark',
    cookieUrl: 'https://console.volcengine.com/ark',
    quota: '按模型 Token 用量计费；分辨率、时长及参考输入均影响用量',
    refresh: '当前官方模型目录与开通规则为准',
    watermark: '由 watermark 参数控制',
    api: 'doubao',
    keyHint: '火山方舟 API Key（与北京区服务一致）',
    needRealName: false,
  },
  {
    id: 'wanx',
    name: '通义万相 Wan 3.0（百炼）',
    region: '选择百炼业务空间地域',
    register: 'https://bailian.console.aliyun.com/',
    homepage: 'https://bailian.console.aliyun.com/',
    cookieUrl: 'https://bailian.console.aliyun.com/',
    quota: '按模型和输出规格计费；API Key、业务空间及模型须属于同一地域',
    refresh: '百炼当前地域模型目录与计费规则为准',
    watermark: '由接口参数控制',
    api: 'wanx',
    keyHint: '阿里云百炼 API Key（与所选业务空间地域一致）',
    needRealName: false,
  },
  {
    id: 'agnes',
    name: 'Agnes AI',
    region: '需梯子',
    register: 'https://platform.agnes-ai.com',
    homepage: 'https://platform.agnes-ai.com',
    cookieUrl: 'https://platform.agnes-ai.com',
    quota: '模型定价与促销以 Agnes 控制台当前说明为准',
    refresh: '以当前促销规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'agnes',
    keyHint: 'platform 后台创建 API Key（sk- 开头）',
    needRealName: false,
  },
  {
    id: 'jimeng',
    name: '即梦 AI 国内版',
    region: '国内直连',
    register: 'https://jimeng.jianying.com',
    homepage: 'https://jimeng.jianying.com',
    cookieUrl: 'https://jimeng.jianying.com',
    quota: '网页端额度以即梦账号与活动说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
  {
    id: 'dreamina',
    name: 'Dreamina 国际版（CapCut）',
    region: '需梯子',
    register: 'https://dreamina.capcut.com',
    homepage: 'https://dreamina.capcut.com',
    cookieUrl: 'https://dreamina.capcut.com',
    quota: '网页端额度以 Dreamina 账号与地区说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
  {
    id: 'pixverse',
    name: 'PixVerse',
    region: '需梯子',
    register: 'https://app.pixverse.ai',
    homepage: 'https://app.pixverse.ai',
    cookieUrl: 'https://app.pixverse.ai',
    quota: '网页端额度以 PixVerse 当前账号与活动说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
  {
    id: 'libtv',
    name: 'LibTV',
    region: '国内直连',
    register: 'https://www.liblib.tv',
    homepage: 'https://www.liblib.tv',
    cookieUrl: 'https://www.liblib.tv',
    aliases: ['https://libtv.ai', 'https://liblib.tv'],
    tokenCookie: 'usertoken',
    quota: '使用登录态调用网页会话接口；额度与费用以 LibTV 当前账号页面为准',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: 'libtv',
    keyHint: '内置浏览器登录后点「抓取登录态」即可，无需 API Key',
    needRealName: false,
  },
  {
    id: 'oiioii',
    name: 'OiiOii',
    region: '国内直连',
    register: 'https://www.oiioii.ai',
    homepage: 'https://www.oiioii.ai',
    cookieUrl: 'https://www.oiioii.ai',
    quota: '网页端额度以 OiiOii 当前账号与活动说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
  {
    id: 'liblib',
    name: 'LiblibAI 哩布哩布',
    region: '国内直连',
    register: 'https://www.liblib.art',
    homepage: 'https://www.liblib.art',
    cookieUrl: 'https://www.liblib.art',
    quota: '网页端额度以 LiblibAI 当前账号与活动说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
  {
    id: 'seko',
    name: 'Seko（商汤）',
    region: '国内直连',
    register: 'https://seko.sensetime.com',
    homepage: 'https://seko.sensetime.com',
    cookieUrl: 'https://seko.sensetime.com',
    quota: '网页端额度以 Seko 当前账号与活动说明为准；插件不调用私有接口',
    refresh: '以平台当前规则为准',
    watermark: '以当前模型及结果标识为准',
    api: null,
    needRealName: false,
  },
];

/* ------------------------------------------------------------------ *
 * 配置读写
 * ------------------------------------------------------------------ */
function log(msg) {
  try {
    process.stderr.write(`[videohub] ${new Date().toISOString()} ${msg}\n`);
  } catch {
    /* 忽略 */
  }
}

function ensureDirs() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  fs.mkdirSync(MEDIA_DIR, { recursive: true });
}

function readSettings() {
  if (!fs.existsSync(SETTINGS_FILE)) return null;
  let value;
  try {
    value = JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8'));
  } catch {
    throw new Error('VideoHub settings.json 无法解析；为保护旧数据，已停止写入。');
  }
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('VideoHub settings.json 结构无效；为保护旧数据，已停止写入。');
  }
  return value;
}

function writeSettings(next) {
  ensureDirs();
  const temp = SETTINGS_FILE + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(next, null, 2) + '\n', { mode: 0o600 });
  fs.renameSync(temp, SETTINGS_FILE);
}

function ensureSettings() {
  ensureDirs();
  const current = readSettings();
  if (current) return current;
  const fresh = { keys: {}, serverNode: 'cn', viduRegion: 'cn', lastPlatform: 'zhipu', wanxWorkspaceId: '', wanxRegion: 'cn-beijing' };
  writeSettings(fresh);
  return fresh;
}

function copyLegacyJingjuData(legacyDirectory = LEGACY_JINGJU_DATA_DIR, targetDirectory = path.join(DATA_DIR, 'jingju')) {
  if (!fs.existsSync(legacyDirectory)) return {copied: 0};
  const target = targetDirectory;
  const legacyHistoryPath = path.join(legacyDirectory, 'history.json');
  const legacyHistory = fs.existsSync(legacyHistoryPath) ? JSON.parse(fs.readFileSync(legacyHistoryPath, 'utf8')) : [];
  if (!Array.isArray(legacyHistory)) throw new Error('旧版鲸剧任务历史结构无效；原文件未修改。');
  const sourceConfig = path.join(legacyDirectory, 'config.json');
  const legacyConfig = fs.existsSync(sourceConfig) ? JSON.parse(fs.readFileSync(sourceConfig, 'utf8')) : null;
  if (legacyConfig !== null && (!legacyConfig || typeof legacyConfig !== 'object' || Array.isArray(legacyConfig))) {
    throw new Error('旧版鲸剧配置结构无效；原文件未修改。');
  }
  fs.mkdirSync(target, {recursive: true, mode: 0o700});
  let copied = 0;
  const copyFile = (from, to) => {
    if (!fs.existsSync(from) || fs.existsSync(to) || !fs.statSync(from).isFile()) return;
    fs.mkdirSync(path.dirname(to), {recursive: true, mode: 0o700});
    fs.copyFileSync(from, to, fs.constants.COPYFILE_EXCL);
    fs.chmodSync(to, 0o600);
    copied++;
  };
  for (const name of ['config.json', 'history.json']) copyFile(path.join(legacyDirectory, name), path.join(target, name));
  for (const record of legacyHistory) {
    if (typeof record?.id !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(record.id)) continue;
    const from = path.join(legacyDirectory, record.id + '.media.json');
    try { JSON.parse(fs.readFileSync(from, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') continue; }
    copyFile(from, path.join(target, record.id + '.media.json'));
  }
  const oldWorkflows = path.join(legacyDirectory, 'workflows');
  if (fs.existsSync(oldWorkflows)) {
    for (const name of fs.readdirSync(oldWorkflows)) {
      if (!/^[A-Za-z0-9_-]{1,64}\.json$/.test(name)) continue;
      const from = path.join(oldWorkflows, name);
      if (!fs.statSync(from).isFile()) continue;
      try { JSON.parse(fs.readFileSync(from, 'utf8')); } catch { continue; }
      copyFile(from, path.join(target, 'workflows', name));
    }
  }
  return {copied};
}

const VAULT_KEY = 'videohub.credentials.v1';
let credentialVault = null;
let credentialVaultPromise = null;
let credentialWriteQueue = Promise.resolve();
// 在途请求仍可能回显旧凭据，缓存失效不能同时丢失脱敏依据。
const credentialRedactions = new Set();

function unwrapSecret(result) {
  if (typeof result === 'string') return result;
  if (result && typeof result === 'object') {
    if (typeof result.value === 'string') return result.value;
    if (typeof result.secret === 'string') return result.secret;
  }
  return '';
}

async function ensureCredentialVault(callHost = hostCall) {
  if (credentialVault) return credentialVault;
  if (credentialVaultPromise) return credentialVaultPromise;
  credentialVaultPromise = (async () => {
    const settings = ensureSettings();
    const stored = unwrapSecret(await callHost('host.secrets.get', { key: VAULT_KEY }));
    let vault = { keys: {}, sessions: {} };
    if (stored) {
      try {
        const parsed = JSON.parse(stored);
        const validMap = value => value && typeof value === 'object' && !Array.isArray(value) && Object.values(value).every(item => typeof item === 'string');
        if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed) ||
            (parsed.keys !== undefined && !validMap(parsed.keys)) || (parsed.sessions !== undefined && !validMap(parsed.sessions))) {
          throw new Error('Invalid credential structure');
        }
        vault.keys = parsed.keys || {};
        vault.sessions = parsed.sessions || {};
      } catch {
        throw new Error('已保存的加密凭据格式无法读取；旧设置未更改。');
      }
    }
    const legacyKeys = settings.keys && typeof settings.keys === 'object' ? settings.keys : {};
    const legacySessions = settings.sessions && typeof settings.sessions === 'object' ? settings.sessions : {};
    for (const [id, value] of Object.entries(legacyKeys)) {
      if (!Object.hasOwn(vault.keys, id)) vault.keys[id] = value;
    }
    for (const [id, value] of Object.entries(legacySessions)) {
      if (!Object.hasOwn(vault.sessions, id)) vault.sessions[id] = value;
    }
    const serialized = JSON.stringify(vault);
    if (Buffer.byteLength(serialized, 'utf8') > 60000) throw new Error('登录态或 API Key 总量超过加密存储限制，旧设置未更改。');
    if (serialized !== stored) {
      try {
        await callHost('host.secrets.set', { key: VAULT_KEY, value: serialized });
        const verified = unwrapSecret(await callHost('host.secrets.get', { key: VAULT_KEY }));
        if (verified !== serialized) throw new Error('加密凭据写入校验失败');
      } catch (error) {
        try {
          const afterWrite = unwrapSecret(await callHost('host.secrets.get', { key: VAULT_KEY }));
          if (afterWrite === serialized) {
            if (Object.hasOwn(settings, 'keys') || Object.hasOwn(settings, 'sessions')) {
              const { keys, sessions, ...safeSettings } = settings;
              writeSettings(safeSettings);
            }
            credentialVault = vault;
            return vault;
          }
        } catch { /* 无法读取已写凭据时保留旧设置文件 */ }
        throw error;
      }
    }
    if (Object.hasOwn(settings, 'keys') || Object.hasOwn(settings, 'sessions')) {
      const { keys, sessions, ...safeSettings } = settings;
      writeSettings(safeSettings);
    }
    credentialVault = vault;
    return vault;
  })().catch(error => {
    credentialVaultPromise = null;
    throw error;
  });
  return credentialVaultPromise;
}

async function saveCredentialVault(next, callHost = hostCall) {
  const serialized = JSON.stringify(next);
  if (Buffer.byteLength(serialized, 'utf8') > 60000) throw new Error('凭据总量超过加密存储限制');
  try {
    await callHost('host.secrets.set', { key: VAULT_KEY, value: serialized });
    const verified = unwrapSecret(await callHost('host.secrets.get', { key: VAULT_KEY }));
    if (verified !== serialized) throw new Error('加密凭据写入校验失败');
    credentialVault = next;
    credentialVaultPromise = null;
  } catch (error) {
    credentialVault = null;
    credentialVaultPromise = null;
    throw error;
  }
}

function updateCredentialVault(update) {
  const pending = credentialWriteQueue.then(async () => {
    await ensureCredentialVault();
    const next = { keys: { ...credentialVault.keys }, sessions: { ...credentialVault.sessions } };
    update(next);
    await saveCredentialVault(next);
    return next;
  });
  credentialWriteQueue = pending.catch(() => {});
  return pending;
}

function getKey(platform) {
  const value = credentialVault && credentialVault.keys[platform];
  const key = typeof value === 'string' ? value.trim() : '';
  if (key) credentialRedactions.add(key);
  return key;
}

function getSessionRaw(platform) {
  const value = credentialVault && credentialVault.sessions[platform];
  const raw = typeof value === 'string' ? value.trim() : '';
  if (raw) credentialRedactions.add(raw);
  return raw;
}

function parseSession(platform) {
  const raw = getSessionRaw(platform);
  if (!raw) return null;
  if (raw.startsWith('{')) {
    try {
      const value = JSON.parse(raw);
      if (value && typeof value === 'object') {
        for (const secret of [value.cookie, value.token, ...Object.values(value.headers || {})]) {
          if (typeof secret === 'string' && secret) credentialRedactions.add(secret);
        }
        return value;
      }
    } catch {
      /* 当作纯 Cookie */
    }
  }
  return { cookie: raw };
}

/* ------------------------------------------------------------------ *
 * 通用 HTTP
 * ------------------------------------------------------------------ */
const MAX_JSON_BYTES = 1024 * 1024;
const MAX_VIDEO_BYTES = 128 * 1024 * 1024;

async function readLimitedText(response, limit = MAX_JSON_BYTES) {
  const reader = response.body && response.body.getReader ? response.body.getReader() : null;
  if (!reader) return '';
  const chunks = [];
  let size = 0;
  try {
    while (true) {
      const part = await reader.read();
      if (part.done) break;
      size += part.value.byteLength;
      if (size > limit) {
        await reader.cancel();
        throw new Error(`HTTP 响应超过 ${limit} 字节限制`);
      }
      chunks.push(Buffer.from(part.value));
    }
  } finally {
    reader.releaseLock();
  }
  return Buffer.concat(chunks, size).toString('utf8');
}

async function httpJson(url, { method = 'GET', headers = {}, body, timeout = 60000 } = {}) {
  const res = await fetch(url, {
    method,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
    redirect: 'manual',
    signal: AbortSignal.timeout(timeout),
  });
  const text = await readLimitedText(res);
  let json = null;
  try { json = JSON.parse(text); } catch { /* 保持 null */ }
  return { ok: res.ok, status: res.status, text, json, headers: res.headers };
}

function providerFailure(platformId, response, operation, region) {
  const json = response.json && typeof response.json === 'object' ? response.json : {};
  const error = json.error;
  const output = json.output && typeof json.output === 'object' ? json.output : {};
  const base = json.base_resp || {};
  const rawCode = error && typeof error === 'object' ? error.code ?? error.type : undefined;
  const code = rawCode ?? output.code ?? base.status_code ?? json.err_code ?? json.code ?? json.errorCode;
  const message = (typeof error === 'string' ? error : error && error.message) ||
    output.message || base.status_msg || json.message || json.msg || json.errorMessage || '';
  const failedCode = code !== undefined && code !== null && String(code) !== '' && String(code) !== '0';
  if (response.ok && !error && !failedCode) return null;
  const internalCode = String(message).match(/\((\d+)\)\s*$/);
  const providerCode = String(internalCode ? internalCode[1] : code ?? '');
  const detail = taskErrorMessage(platformId, message || (response.ok ? '平台返回业务错误' : response.text || '平台未提供错误详情'));
  const text = `${providerCode} ${detail}`;
  let reason = 'PROVIDER_ERROR';
  let guidance = '平台拒绝了请求，请根据错误详情检查账户与请求参数。';
  if (response.status === 401 || (platformId === 'doubao' && /invalidapikey|authentication|unauthorized/i.test(`${providerCode} ${text}`)) ||
      (platformId === 'wanx' && /invalidapikey|authentication|unauthorized/i.test(`${providerCode} ${text}`)) ||
      (platformId === 'zhipu' && ['1000', '1001', '1002', '1003', '1004', '1005'].includes(providerCode)) ||
      (platformId === 'minimax' && ['1004', '2049'].includes(providerCode)) ||
      (platformId.startsWith('runninghub-') && providerCode === '1602') || /invalid[_ ]?api[_ ]?key|unauthori[sz]ed|authentication[_ ]error|认证失败|无效.*(?:密钥|Key)/i.test(text)) {
    reason = 'AUTHENTICATION_FAILED';
    guidance = 'API Key 无效或不属于当前 API 区域，请核对 Key 与区域。';
  } else if ((platformId === 'minimax' && providerCode === '2068') || (platformId === 'zhipu' && providerCode === '1311') ||
      (platformId === 'vidu' && providerCode === 'ModelUnavailable') || /plan tier.*(?:not support|unsupported)|model.*(?:permission|not available)|模型.*(?:权限|未开通)/i.test(text)) {
    reason = 'MODEL_ACCESS_DENIED';
    guidance = '当前账户或套餐未开通此模型，请核对模型权限与套餐支持范围。';
  } else if ((platformId === 'minimax' && ['1008', '2053'].includes(providerCode)) ||
      (platformId === 'doubao' && /insufficient|balance|quota|余额|额度/i.test(`${providerCode} ${text}`)) ||
      (platformId === 'wanx' && /insufficient|balance|quota|余额|额度/i.test(`${providerCode} ${text}`)) ||
      (platformId === 'zhipu' && providerCode === '1113') || (platformId.startsWith('runninghub-') && providerCode === '416') ||
      (platformId === 'vidu' && providerCode === 'CreditInsufficient') || /insufficient[_ ]?(?:balance|credit)|balance.*(?:insufficient|not enough)|余额不足|积分不足|额度不足/i.test(text)) {
    reason = 'INSUFFICIENT_BALANCE';
    guidance = 'API 可用余额或积分不足，请到对应 API 控制台核对账户余额与该模型的计费额度。';
    if (platformId === 'minimax') guidance += ' MiniMax H3 按 API 账户额度计费，请确认 Key 所属区域。';
  } else if (response.status === 402 || (platformId === 'minimax' && providerCode === '2067')) {
    reason = 'BILLING_LIMIT';
    guidance = 'API 余额或套餐可用额度受限，请检查对应 API 控制台的计费状态与额度。';
  } else if (response.status === 403 || (platformId === 'zhipu' && providerCode === '1220') || (platformId === 'vidu' && providerCode === 'Forbidden')) {
    reason = 'PERMISSION_DENIED';
    guidance = '当前 Key 无此接口或模型权限，请检查账户、区域和服务开通状态。';
  } else if ((platformId === 'zhipu' && providerCode === '1301') ||
      (platformId === 'minimax' && ['1026', '1027'].includes(providerCode)) ||
      (platformId === 'vidu' && ['AuditSubmitIllegal', 'CreationPolicyViolation', 'AuditFailed'].includes(providerCode))) {
    reason = 'CONTENT_REJECTED';
    guidance = '平台内容审核未通过，请根据平台要求调整提示词或参考素材。';
  } else if ((platformId === 'vidu' && ['FieldInvalid', 'FieldLacking', 'FieldUnwanted', 'BadRequest'].includes(providerCode)) ||
      (platformId === 'zhipu' && ['1210', '1211', '1212', '1213', '1214', '1215', '1261'].includes(providerCode)) ||
      (platformId === 'minimax' && providerCode === '2013') ||
      (platformId.startsWith('runninghub-') && ['301', '433'].includes(providerCode))) {
    reason = 'INVALID_REQUEST';
    guidance = '请求参数与当前模型要求不符，请检查提示词、参考图和输出参数。';
  } else if (response.status === 429 || (platformId.startsWith('runninghub-') && providerCode === '421') ||
      (platformId === 'vidu' && ['QuotaExceeded', 'TooManyRequests', 'SystemThrottling'].includes(providerCode)) ||
      (platformId === 'minimax' && ['1002', '1045', '2045', '2056'].includes(providerCode)) || /rate[_ ]limit|too many requests|频率.*(?:超|限制)|并发.*(?:超|限制)/i.test(text)) {
    reason = 'RATE_LIMITED';
    guidance = '请求频率、并发或周期额度达到限制，请等待平台恢复后再试。';
  } else if (response.status >= 500) {
    reason = 'SERVICE_UNAVAILABLE';
    guidance = '平台服务暂时不可用，请稍后再试。';
  }
  const platform = PLATFORMS.find(item => item.id === platformId);
  const label = (platform ? platform.name : platformId) + (region ? `（${region === 'global' ? '国际区' : '中国区'}）` : '');
  const safeCode = taskErrorMessage(platformId, providerCode);
  const diagnostic = `HTTP ${response.status}` + (safeCode ? ` / ${safeCode}` : '');
  return { reason, httpStatus: response.status, providerCode: safeCode,
    message: `${label} ${operation}失败：${guidance}（${diagnostic}）${detail ? ` 平台详情：${detail}` : ''}` };
}

function createFailure(platformId, response, region) {
  const failure = providerFailure(platformId, response, '创建任务', region);
  const platform = PLATFORMS.find(item => item.id === platformId);
  const error = new Error(failure ? failure.message : `${platform.name} 创建任务失败：平台响应未包含有效任务 ID（HTTP ${response.status}）`);
  error.code = failure ? failure.reason : 'INVALID_PROVIDER_RESPONSE';
  return error;
}

function checkQueryResponse(platformId, response, region, failedTask = false) {
  const failure = providerFailure(platformId, response, '查询任务', region);
  if (failure && (!response.ok || !failedTask)) {
    const error = new Error(failure.message);
    error.code = failure.reason;
    throw error;
  }
  if (!response.json || typeof response.json !== 'object' || Array.isArray(response.json)) throw new Error('平台查询响应不是有效的 JSON 对象，请稍后重试');
}

function taskFailure(platformId, error, region) {
  const failure = providerFailure(platformId, { ok: false, status: 200, json: { error }, text: '' }, '生成任务', region);
  return { status: 'FAIL', reason: failure.reason, message: failure.message };
}

function connectionCheck(platformId, response, { region, modelList = false } = {}) {
  const failure = providerFailure(platformId, response, '检查连接', region);
  if (failure && (failure.reason !== 'PROVIDER_ERROR' || response.status !== 404)) {
    return { ok: false, status: 'FAILED', ...failure };
  }
  const platform = PLATFORMS.find(item => item.id === platformId);
  const label = platform.name + (region ? `（${region === 'global' ? '国际区' : '中国区'}）` : '');
  if (!failure && modelList && response.json && Array.isArray(response.json.data)) {
    return { ok: true, status: 'AUTHENTICATED', httpStatus: response.status,
      message: `${label} 模型目录请求成功；Key 检查通过，视频模型权限与生成额度仍未验证。` };
  }
  return { ok: null, status: 'UNVERIFIED', httpStatus: response.status,
    ...(failure ? { providerCode: failure.providerCode } : {}),
    message: `${label} 收到探测响应（HTTP ${response.status}）；此查询未验证 Key、模型权限或生成额度，请到对应 API 控制台核对。` };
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
      const mask = bits === 0 ? 0 : (0xffffffff << (32 - bits)) >>> 0;
      return ((value >>> 0) & mask) === ((start >>> 0) & mask);
    });
  }
  if (net.isIP(address) !== 6) return false;
  const ip = address.toLowerCase().split('%')[0];
  const mapped = ip.match(/^::ffff:(?:(\d+\.\d+\.\d+\.\d+)|([0-9a-f]{1,4}):([0-9a-f]{1,4}))$/);
  if (mapped) {
    if (mapped[1]) return isPublicAddress(mapped[1]);
    const high = parseInt(mapped[2], 16);
    const low = parseInt(mapped[3], 16);
    return isPublicAddress(`${high >>> 8}.${high & 255}.${low >>> 8}.${low & 255}`);
  }
  const groups = ip.split(':');
  const firstGroup = parseInt(groups[0] || '0', 16);
  const secondGroup = parseInt(groups[1] || '0', 16);
  const reserved2001 = firstGroup === 0x2001 && (secondGroup < 0x200 || ip.startsWith('2001:db8:'));
  return (firstGroup & 0xe000) === 0x2000 && !reserved2001;
}

function validateHeader(name, value) {
  if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(name) || typeof value !== 'string' || value.length > 8192 || /[\r\n]/.test(value)) {
    throw new Error(`请求头无效：${name}`);
  }
}

function setHeader(headers, name, value) {
  validateHeader(name, value);
  for (const existing of Object.keys(headers)) {
    if (existing.toLowerCase() === name.toLowerCase()) delete headers[existing];
  }
  headers[name] = value;
}

function redactCredentialText(text, secrets = []) {
  let result = String(text || '');
  for (const secret of secrets.filter(value => typeof value === 'string' && value.length >= 4)) {
    result = result.split(secret).join('[redacted]');
  }
  return result;
}

function sanitizeProviderResponse(value, depth = 0, secrets = []) {
  if (depth > 8) return '[depth limit]';
  if (typeof value === 'string') return redactCredentialText(value, secrets).slice(0, 4096);
  if (Array.isArray(value)) return value.slice(0, 100).map(item => sanitizeProviderResponse(item, depth + 1, secrets));
  if (!value || typeof value !== 'object') return value;
  const result = {};
  for (const [key, item] of Object.entries(value).slice(0, 100)) {
    result[key] = /(?:token|cookie|secret|authorization|api[_-]?key|password|session)/i.test(key)
      ? '[redacted]'
      : sanitizeProviderResponse(item, depth + 1, secrets);
  }
  return result;
}

function isAllowedSessionUrl(raw, platform) {
  let url;
  try { url = new URL(raw); } catch { return false; }
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443')) return false;
  if (net.isIP(url.hostname) || /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(url.hostname)) return false;
  const hostname = url.hostname.toLowerCase();
  if (hostname.endsWith('.')) return false;
  const platformId = typeof platform === 'string' ? platform : platform && platform.id;
  const allowed = SESSION_HOSTS[platformId] || [];
  return allowed.includes(hostname);
}

async function lookupPublicHost(hostname, timeout = 10000) {
  let timer;
  try {
    const answers = await Promise.race([
      dns.lookup(hostname, { all: true, verbatim: true }),
      new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error('平台主机 DNS 查询超时')), timeout); }),
    ]);
    if (!answers.length || answers.some(item => !isPublicAddress(item.address))) throw new Error('主机解析到非公网地址，已拒绝');
    return answers;
  } finally {
    clearTimeout(timer);
  }
}

async function resolvePublicHttpsUrl(raw, timeout = 10000) {
  let url;
  try { url = new URL(raw); } catch { throw new Error('下载地址无效'); }
  const hostname = url.hostname.toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password || (url.port && url.port !== '443') || net.isIP(hostname) || hostname.endsWith('.') ||
      /(?:^|\.)(?:localhost|local|internal|test|invalid)$/.test(hostname)) {
    throw new Error('只允许从公开 HTTPS 主机下载生成视频');
  }
  const answers = await lookupPublicHost(hostname, timeout);
  return { url, answers };
}

async function validatePublicHttpsUrl(raw) {
  try { await resolvePublicHttpsUrl(raw); return true; }
  catch { return false; }
}

async function openPublicResponse(raw, timeout, redirects = 0, signal = AbortSignal.timeout(timeout)) {
  signal.throwIfAborted();
  const { url, answers } = await resolvePublicHttpsUrl(raw, Math.min(timeout, 10000));
  signal.throwIfAborted();
  return await new Promise((resolve, reject) => {
    const req = https.get(url, {
      timeout,
      signal,
      lookup: (hostname, options, callback) => {
        const next = options && options.all
          ? answers.map(item => ({ address: item.address, family: item.family }))
          : null;
        if (next) callback(null, next);
        else callback(null, answers[0].address, answers[0].family);
      },
    }, response => {
      if ([301, 302, 303, 307, 308].includes(response.statusCode)) {
        const location = response.headers.location;
        response.resume();
        if (!location || redirects >= 3) return reject(new Error('下载重定向无效或超过 3 次'));
        let target;
        try { target = new URL(location, url).href; }
        catch { reject(new Error('下载重定向地址无效')); return; }
        openPublicResponse(target, timeout, redirects + 1, signal).then(resolve, reject);
        return;
      }
      resolve(response);
    });
    req.on('timeout', () => req.destroy(new Error('下载超时')));
    req.on('error', reject);
  });
}

async function saveVideoResponse(res, dest, maxBytes = MAX_VIDEO_BYTES) {
  if (res.statusCode < 200 || res.statusCode >= 300) {
    res.resume();
    throw new Error(`下载失败 HTTP ${res.statusCode}`);
  }
  const declared = Number(res.headers['content-length'] || 0);
  if (declared > maxBytes) {
    res.destroy();
    throw new Error(`视频文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MiB 限制`);
  }
  const contentType = String(res.headers['content-type'] || '').split(';')[0].toLowerCase();
  if (contentType.startsWith('image/')) {
    res.destroy();
    throw new Error('平台下载地址返回图片而不是视频');
  }
  const etag = res.headers.etag || null;
  const acceptRanges = res.headers['accept-ranges'];
  const lastModified = res.headers['last-modified'] || null;
  const temp = dest + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  const file = await fs.promises.open(temp, 'wx', 0o600);
  let bytes = 0;
  let prefix = Buffer.alloc(0);
  try {
    for await (const chunk of res) {
      bytes += chunk.length;
      if (bytes > maxBytes) throw new Error(`视频文件超过 ${Math.floor(maxBytes / (1024 * 1024))} MiB 限制`);
      if (prefix.length < 16) prefix = Buffer.concat([prefix, chunk.subarray(0, 16 - prefix.length)]);
      let offset = 0;
      while (offset < chunk.length) {
        const written = await file.write(chunk, offset, chunk.length - offset);
        if (!written.bytesWritten) throw new Error('视频文件写入中断');
        offset += written.bytesWritten;
      }
    }
    if (declared > 0 && bytes !== declared) throw new Error('视频下载不完整，请重试下载');
    const isMp4 = prefix.length >= 8 && prefix.toString('ascii', 4, 8) === 'ftyp';
    const isWebm = prefix.length >= 4 && prefix[0] === 0x1a && prefix[1] === 0x45 && prefix[2] === 0xdf && prefix[3] === 0xa3;
    if (bytes === 0 || (!isMp4 && !isWebm)) throw new Error('平台响应不是有效的 MP4/WebM 视频文件');
    const actualExtension = isWebm ? '.webm' : String(res.headers['content-type'] || '').toLowerCase().includes('quicktime') ? '.mov' : '.mp4';
    await file.close();
    await fs.promises.rename(temp, dest + actualExtension);
    return { path: dest + actualExtension, bytes, resumeSupported: Number.isFinite(declared) && declared > 0 && acceptRanges === 'bytes', etag, lastModified };
  } catch (error) {
    await file.close().catch(() => {});
    await fs.promises.unlink(temp).catch(() => {});
    throw error;
  }
}

async function httpDownload(url, dest, timeout = 45000) {
  const res = await openPublicResponse(url, timeout);
  return await saveVideoResponse(res, dest);
}

async function sessionHttpRequest(raw, platformId, { method, headers, body, timeout }, requestImpl = https.request) {
  if (!isAllowedSessionUrl(raw, platformId)) throw new Error('会话只会发送到该平台登记的精确 HTTPS 主机');
  const url = new URL(raw);
  const deadline = Date.now() + timeout;
  const answers = await lookupPublicHost(url.hostname, Math.min(timeout, 10000));
  if (Date.now() >= deadline) throw new Error('平台请求总时限已到，请稍后重试');
  const request = requestImpl;
  const serialized = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8');
  if (serialized && serialized.length > MAX_JSON_BYTES) throw new Error('请求体超过 1 MiB 限制');
  return await new Promise((resolve, reject) => {
    let req;
    let responseStream;
    let settled = false;
    const finish = (error, result) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (error) reject(error);
      else resolve(result);
    };
    const timer = setTimeout(() => {
      const error = new Error('平台请求总时限已到，请稍后重试');
      finish(error);
      if (responseStream) responseStream.destroy();
      if (req) req.destroy(error);
    }, Math.max(1, deadline - Date.now()));
    try {
      req = request(url, {
        method,
        headers: { ...headers, ...(serialized ? { 'Content-Length': String(serialized.length) } : {}) },
        timeout,
        lookup: (hostname, options, callback) => {
          if (options && options.all) callback(null, answers.map(item => ({address: item.address, family: item.family})));
          else callback(null, answers[0].address, answers[0].family);
        },
      }, response => {
        responseStream = response;
        if (settled) { response.destroy(); return; }
        const status = response.statusCode || 0;
        let size = 0;
        const chunks = [];
        response.on('data', chunk => {
          size += chunk.length;
          if (size > MAX_JSON_BYTES) {
            response.destroy(new Error('平台响应超过 1 MiB 限制'));
            return;
          }
          chunks.push(Buffer.from(chunk));
        });
        response.on('error', error => finish(error));
        response.on('aborted', () => finish(new Error('平台响应连接中断，请重试')));
        response.on('end', () => {
          if (settled) return;
          const text = Buffer.concat(chunks, size).toString('utf8');
          let json = null;
          try { json = JSON.parse(text); } catch { /* 非 JSON 响应按文本返回 */ }
          finish(null, {ok: status >= 200 && status < 300, status, text, json});
        });
      });
      req.on('timeout', () => req.destroy(new Error('平台请求超时')));
      req.on('error', error => finish(error));
      if (serialized) req.write(serialized);
      req.end();
    } catch (error) {
      finish(error);
    }
  });
}

/* ------------------------------------------------------------------ *
 * 各平台适配器
 * ------------------------------------------------------------------ */

// 智谱：异步任务，POST 创建 -> GET /async-result/{id}
function buildZhipuRequest({ prompt, size, withAudio, imageUrl, model }) {
  if (model && model !== 'cogvideox-flash') throw new Error('智谱当前适配仅支持 cogvideox-flash 模型');
  const text = String(prompt || '').trim();
  if (text.length > 512) throw new Error('智谱 CogVideoX-Flash 提示词上限为 512 字符');
  const allowedSizes = ['720x480', '1024x1024', '1280x960', '960x1280', '1920x1080', '1080x1920', '2048x1080', '3840x2160'];
  if (size && !allowedSizes.includes(size)) throw new Error('智谱 CogVideoX-Flash 输出尺寸不受支持');
  const body = { model: 'cogvideox-flash', prompt: text, with_audio: withAudio === true };
  if (size) body.size = size;
  if (imageUrl) {
    if (String(imageUrl).length > 7 * 1024 * 1024) throw new Error('智谱参考图 URL 或 Base64 字符串超过 7 MiB 限制');
    body.image_url = imageUrl;
  }
  return body;
}

async function zhipuCreate(options) {
  const key = getKey('zhipu');
  if (!key) throw new Error('未配置智谱 API Key，请在插件页填写（open.bigmodel.cn 创建）');
  const body = buildZhipuRequest(options);
  const r = await httpJson('https://open.bigmodel.cn/api/paas/v4/videos/generations', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body,
    timeout: options.timeout || 45000,
  });
  if (providerFailure('zhipu', r, '创建任务') || !r.json || !r.json.id) {
    throw createFailure('zhipu', r);
  }
  return { taskId: r.json.id, raw: r.json };
}

async function zhipuPoll({ taskId, timeout = 30000 }) {
  const key = getKey('zhipu');
  if (!key) throw new Error('未配置智谱 API Key');
  const r = await httpJson(
    `https://open.bigmodel.cn/api/paas/v4/async-result/${encodeURIComponent(taskId)}`,
    { headers: { Authorization: `Bearer ${key}` }, timeout },
  );
  const json = r.json || {};
  const st = String(json.task_status || 'UNKNOWN').toUpperCase();
  checkQueryResponse('zhipu', r, undefined, st === 'FAIL');
  const url = Array.isArray(json.video_result) && json.video_result[0] ? json.video_result[0].url : null;
  if (st === 'SUCCESS') {
    if (!url) throw new Error('智谱任务成功但响应未包含视频地址，请重试查询');
    return { status: 'SUCCESS', url };
  }
  if (st === 'FAIL') return taskFailure('zhipu', json.error || { code: json.code, message: json.message || '平台任务状态：FAIL' });
  if (st === 'PROCESSING') return { status: 'PROCESSING', message: st };
  throw new Error(`智谱返回未知任务状态：${st}`);
}

function doubaoModel(model) {
  const models = [
    'doubao-seedance-2-5-260628',
    'doubao-seedance-2-5-flash-261115',
    'doubao-seedance-2-0-260128',
    'doubao-seedance-2-0-fast-260128',
    'doubao-seedance-2-0-mini-260615',
  ];
  const selected = model || models[0];
  if (!models.includes(selected)) throw new Error(`豆包 Seedance 模型不受支持：${selected}`);
  return selected;
}

function buildDoubaoRequest({prompt, duration, size, aspect, withAudio, imageUrl, lastFrameUrl, model}) {
  const selectedModel = doubaoModel(model);
  if (lastFrameUrl && !imageUrl) throw new Error('豆包 Seedance 首尾帧生成必须同时提供首帧和尾帧');
  const text = String(prompt || '').trim();
  if (!text) throw new Error('豆包 Seedance 提示词不能为空');
  if (text.length > 20000) throw new Error('豆包 Seedance 提示词不能超过 20000 字符');
  const seconds = Number(duration === undefined ? 5 : duration);
  const maxDuration = selectedModel.includes('2-0-') ? 15 : 30;
  if (!Number.isInteger(seconds) || seconds < 4 || seconds > maxDuration) {
    throw new Error(`豆包 Seedance 当前模型时长必须为 4–${maxDuration} 秒整数`);
  }
  const resolution = String(size || '720p').toLowerCase();
  const allowedResolutions = selectedModel === 'doubao-seedance-2-5-260628'
    ? ['480p', '720p', '1080p', '4k']
    : selectedModel === 'doubao-seedance-2-5-flash-261115'
      ? ['480p', '720p']
      : selectedModel === 'doubao-seedance-2-0-260128'
        ? ['480p', '720p', '1080p', '4k']
        : ['480p', '720p'];
  if (!allowedResolutions.includes(resolution)) throw new Error(`${selectedModel} 不支持 ${resolution} 分辨率`);
  if (!imageUrl && !lastFrameUrl && aspect && !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'].includes(aspect)) {
    throw new Error('豆包 Seedance 画面比例不受支持');
  }
  const content = [{type: 'text', text}];
  if (imageUrl) content.push({type: 'image_url', image_url: {url: imageUrl}, role: 'first_frame'});
  if (lastFrameUrl) content.push({type: 'image_url', image_url: {url: lastFrameUrl}, role: 'last_frame'});
  const body = {
    model: selectedModel,
    content,
    resolution,
    ratio: imageUrl || lastFrameUrl ? 'adaptive' : aspect || '16:9',
    duration: seconds,
  };
  if (withAudio !== undefined) body.generate_audio = withAudio !== false;
  return {body, model: selectedModel, mode: imageUrl && lastFrameUrl ? 'first-last-frame' : imageUrl ? 'image-to-video' : 'text-to-video'};
}

async function doubaoCreate(options) {
  const key = getKey('doubao');
  if (!key) throw new Error('未配置火山方舟 API Key，请在插件页填写');
  const request = buildDoubaoRequest(options);
  const response = await httpJson('https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks', {
    method: 'POST',
    headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json'},
    body: request.body,
    timeout: options.timeout || 45000,
  });
  const output = response.json && response.json.output;
  const taskId = response.json && (response.json.id || output?.task_id);
  if (providerFailure('doubao', response, '创建任务') || !taskId) throw createFailure('doubao', response);
  return {taskId: String(taskId), model: request.model, mode: request.mode, raw: response.json};
}

async function doubaoPoll({taskId, timeout = 30000}) {
  const key = getKey('doubao');
  if (!key) throw new Error('未配置火山方舟 API Key');
  const response = await httpJson(`https://ark.cn-beijing.volces.com/api/v3/contents/generations/tasks/${encodeURIComponent(taskId)}`, {
    headers: {Authorization: `Bearer ${key}`}, timeout,
  });
  const json = response.json || {};
  const status = String(json.status || '').toLowerCase();
  const output = json.content || {};
  checkQueryResponse('doubao', response, undefined, ['failed', 'expired', 'cancelled', 'canceled'].includes(status));
  if (['failed', 'expired', 'cancelled', 'canceled'].includes(status)) return taskFailure('doubao', json.error || {message: `平台任务状态：${status}`});
  if (status === 'succeeded') {
    if (!output.video_url) throw new Error('豆包 Seedance 任务成功但未返回视频地址，请重试查询');
    return {status: 'SUCCESS', url: output.video_url};
  }
  if (['queued', 'running', 'processing', 'pending'].includes(status)) return {status: 'PROCESSING', message: status};
  throw new Error(`豆包 Seedance 返回未知任务状态：${status || 'empty'}`);
}

function wanxRegion(region) {
  const selected = region || ensureSettings().wanxRegion || 'cn-beijing';
  const regions = ['cn-beijing', 'ap-southeast-1', 'ap-northeast-1', 'eu-central-1', 'us-east-1', 'cn-hongkong'];
  if (!regions.includes(selected)) throw new Error('百炼地域不受支持');
  return selected;
}

function wanxWorkspaceId(value) {
  const selected = value || ensureSettings().wanxWorkspaceId || '';
  if (!/^[A-Za-z0-9_-]{1,80}$/.test(selected)) throw new Error('请在插件页填写有效的百炼业务空间 ID');
  return selected;
}

function wanxModel(model) {
  const selected = model || 'wan3.0-video';
  if (!['wan3.0-video', 'wan3.0-video-prime'].includes(selected)) throw new Error(`万相 Wan 3.0 模型不受支持：${selected}`);
  return selected;
}

function buildWanxRequest({prompt, duration, size, aspect, withAudio, imageUrl, lastFrameUrl, model}) {
  const selectedModel = wanxModel(model);
  if (lastFrameUrl && !imageUrl) throw new Error('万相首尾帧生成必须同时提供首帧和尾帧');
  const text = String(prompt || '').trim();
  if (!text) throw new Error('万相提示词不能为空');
  if (text.length > 20000) throw new Error('万相提示词不能超过 20000 字符');
  const seconds = Number(duration === undefined ? 5 : duration);
  if (!Number.isInteger(seconds) || seconds < 2 || seconds > 30) throw new Error('万相 Wan 3.0 时长必须为 2–30 秒整数');
  const resolution = String(size || '720P').toUpperCase();
  if (!['480P', '720P', '1080P'].includes(resolution)) throw new Error('万相 Wan 3.0 分辨率必须为 480P、720P 或 1080P');
  if (!imageUrl && !lastFrameUrl && aspect && !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'].includes(aspect)) {
    throw new Error('万相 Wan 3.0 画面比例不受支持');
  }
  const input = {prompt: text};
  if (imageUrl || lastFrameUrl) {
    input.media = [];
    if (imageUrl) input.media.push({type: 'first_frame', url: imageUrl});
    if (lastFrameUrl) input.media.push({type: 'last_frame', url: lastFrameUrl});
  }
  return {
    model: selectedModel,
    body: {
      model: selectedModel,
      input,
      parameters: {
        resolution,
        ratio: imageUrl || lastFrameUrl ? 'adaptive' : aspect || 'adaptive',
        duration: seconds,
        prompt_extend: true,
        ...(withAudio === undefined ? {} : {audio: withAudio !== false}),
      },
    },
    mode: imageUrl && lastFrameUrl ? 'first-last-frame' : imageUrl ? 'image-to-video' : 'text-to-video',
  };
}

function wanxApiBase(region = wanxRegion(), workspaceId) {
  return `https://${wanxWorkspaceId(workspaceId)}.${wanxRegion(region)}.maas.aliyuncs.com/api/v1`;
}

async function wanxCreate(options) {
  const key = getKey('wanx');
  if (!key) throw new Error('未配置阿里云百炼 API Key，请在插件页填写');
  const region = wanxRegion(options.region);
  const workspaceId = wanxWorkspaceId(options.workspaceId);
  const base = wanxApiBase(region, workspaceId);
  const request = buildWanxRequest(options);
  const response = await httpJson(`${base}/services/aigc/video-generation/video-synthesis`, {
    method: 'POST',
    headers: {Authorization: `Bearer ${key}`, 'Content-Type': 'application/json', 'X-DashScope-Async': 'enable'},
    body: request.body,
    timeout: options.timeout || 45000,
  });
  const output = response.json && response.json.output;
  if (providerFailure('wanx', response, '创建任务', region) || !output?.task_id) throw createFailure('wanx', response, region);
  return {taskId: String(output.task_id), model: request.model, region, workspaceId, mode: request.mode, raw: response.json};
}

async function wanxPoll({taskId, region, workspaceId, timeout = 30000}) {
  const key = getKey('wanx');
  if (!key) throw new Error('未配置阿里云百炼 API Key');
  const base = wanxApiBase(region, workspaceId);
  const response = await httpJson(`${base}/tasks/${encodeURIComponent(taskId)}`, {headers: {Authorization: `Bearer ${key}`}, timeout});
  const output = response.json && response.json.output || {};
  const status = String(output.task_status || '').toUpperCase();
  const message = output.message || output.code || `平台任务状态：${status}`;
  checkQueryResponse('wanx', response, region, ['FAILED', 'CANCELED', 'CANCELLED'].includes(status));
  if (['FAILED', 'CANCELED', 'CANCELLED'].includes(status)) return taskFailure('wanx', {code: output.code, message});
  if (status === 'SUCCEEDED') {
    if (!output.video_url) throw new Error('万相任务成功但未返回视频地址，请重试查询');
    return {status: 'SUCCESS', url: output.video_url};
  }
  if (['PENDING', 'RUNNING'].includes(status)) return {status: 'PROCESSING', message: status};
  throw new Error(`万相返回未知任务状态：${status || 'empty'}`);
}

function minimaxRegion(region) {
  const selected = region || ensureSettings().serverNode || 'cn';
  if (!['cn', 'global'].includes(selected)) throw new Error('MiniMax region 仅接受 cn 或 global');
  return selected;
}

function minimaxApiBase(region) {
  return minimaxRegion(region) === 'global' ? 'https://api.minimax.io' : 'https://api.minimax.cn';
}

function resolveMinimaxModel(model, region) {
  const selected = minimaxRegion(region);
  const models = selected === 'global'
    ? ['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max', 'MiniMax-H3-Max-Turbo', 'MiniMax-H3-MG', 'MiniMax-H3-NC']
    : ['MiniMax-H3', 'MiniMax-H3-Max'];
  const value = model || 'MiniMax-H3';
  if (!models.includes(value)) throw new Error(`MiniMax ${selected} 区不支持模型 ${value}`);
  return value;
}

// MiniMax H3 V2：多模态 content 与 task API。
function buildMinimaxRequest({ prompt, duration, size, aspect, withAudio, imageUrl, lastFrameUrl, model, region }) {
  const selectedRegion = minimaxRegion(region);
  const selectedModel = resolveMinimaxModel(model, selectedRegion);
  if (prompt.length > 7000) throw new Error('MiniMax H3 提示词上限为 7000 字符');
  const seconds = Number(duration === undefined ? 5 : duration);
  const minSeconds = ['MiniMax-H3-Max', 'MiniMax-H3-Max-Turbo'].includes(selectedModel) ? 5 : 4;
  if (!Number.isInteger(seconds) || seconds < minSeconds || seconds > 15) {
    throw new Error(`${selectedModel} 时长必须为 ${minSeconds}–15 秒整数`);
  }
  const explicitResolution = /^(480p|768p|2k)$/i.test(String(size || '').trim()) ? String(size).trim().toUpperCase() : '';
  if (size && !explicitResolution && !/^\d+x\d+$/i.test(String(size))) throw new Error('MiniMax 分辨率必须为 480P、768P、2K 或有效的宽x高');
  const dimensions = String(size || '').toLowerCase().split('x').map(Number);
  if (size && !explicitResolution && dimensions.some(value => !Number.isSafeInteger(value) || value <= 0)) throw new Error('MiniMax 输出尺寸必须为正整数');
  const longSide = dimensions.length === 2 && dimensions.every(Number.isFinite) ? Math.max(...dimensions) : 0;
  const shortSide = dimensions.length === 2 && dimensions.every(Number.isFinite) ? Math.min(...dimensions) : 0;
  const resolution = explicitResolution || (longSide >= 1920 && shortSide >= 1000 ? '2K' : selectedRegion === 'global' && longSide > 0 && longSide <= 854 ? '480P' : '768P');
  if (resolution === '480P' && selectedRegion === 'cn') throw new Error('中国区 MiniMax API 当前适配不提供 480P 档');
  if (selectedModel !== 'MiniMax-H3' && resolution === '2K') throw new Error(`${selectedModel} 不支持 2K`);
  const supportedRatios = ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'];
  if (!imageUrl && !lastFrameUrl && aspect && !supportedRatios.includes(aspect)) throw new Error('MiniMax 文生视频比例必须为 21:9、16:9、4:3、1:1、3:4 或 9:16');
  if (selectedModel === 'MiniMax-H3-Lite' && (imageUrl || lastFrameUrl) && aspect && !supportedRatios.includes(aspect)) throw new Error('MiniMax-H3-Lite 图像输入需要显式选择受支持的宽高比');
  const content = [{ type: 'text', text: prompt }];
  if (imageUrl) content.push({ type: 'image_url', image_url: { url: imageUrl }, role: 'first_frame' });
  if (lastFrameUrl) content.push({ type: 'image_url', image_url: { url: lastFrameUrl }, role: 'last_frame' });
  const body = {
    model: selectedModel,
    content,
    duration: seconds,
    resolution,
    ratio: imageUrl || lastFrameUrl ? (selectedModel === 'MiniMax-H3-Lite' ? aspect || '16:9' : 'adaptive') : aspect || '16:9',
    generate_audio: withAudio !== false,
  };
  return { body, model: selectedModel, region: selectedRegion };
}

async function minimaxCreate(options) {
  const key = getKey('minimax');
  if (!key) throw new Error('未配置 MiniMax API Key，请在插件页填写');
  const request = buildMinimaxRequest(options);
  const r = await httpJson(`${minimaxApiBase(request.region)}/v2/video_generation`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: request.body,
    timeout: options.timeout || 45000,
  });
  const j = r.json || {};
  if (providerFailure('minimax', r, '创建任务', request.region) || !j.task_id) {
    throw createFailure('minimax', r, request.region);
  }
  return { taskId: String(j.task_id), model: request.model, region: request.region, raw: j };
}

async function minimaxPoll({ taskId, region, timeout = 30000 }) {
  const key = getKey('minimax');
  if (!key) throw new Error('未配置 MiniMax API Key');
  const r = await httpJson(
    `${minimaxApiBase(region)}/v2/query/video_generation/${encodeURIComponent(taskId)}`,
    { headers: { Authorization: `Bearer ${key}` }, timeout },
  );
  const j = r.json || {};
  const task = j.task || j;
  const status = String(task.status || '').toLowerCase();
  const failed = ['failed', 'cancelled', 'canceled', 'expired'].includes(status);
  checkQueryResponse('minimax', r, region, failed);
  if (failed) return taskFailure('minimax', task.error || { message: `平台任务状态：${status}` }, region);
  if (status === 'succeeded' || status === 'success') {
    const url = task.content && task.content.url;
    if (!url) throw new Error('MiniMax 任务成功但响应未包含 content.url，请重试查询');
    return { status: 'SUCCESS', url };
  }
  if (['queued', 'running', 'processing', 'pending'].includes(status)) return { status: 'PROCESSING', message: status };
  throw new Error(`MiniMax 返回未知任务状态：${status || 'empty'}`);
}

// Vidu Q3：官方异步 text2video / img2video / start-end2video。
function viduRegion(region) {
  const selected = region || ensureSettings().viduRegion || 'cn';
  if (!['cn', 'global'].includes(selected)) throw new Error('Vidu region 仅接受 cn 或 global');
  return selected;
}

function viduApiBase(region) {
  return viduRegion(region) === 'global' ? 'https://api.vidu.com' : 'https://api.vidu.cn';
}

function buildViduRequest({ prompt, duration, size, aspect, withAudio, imageUrl, lastFrameUrl, model, region }) {
  if (prompt.length > 20000) throw new Error('Vidu Q3 提示词上限为 20000 字符');
  const selectedModel = model || 'viduq3-turbo';
  if (!['viduq3-pro', 'viduq3-pro-fast', 'viduq3-turbo'].includes(selectedModel)) throw new Error('Vidu Q3 模型不受支持');
  const seconds = Number(duration === undefined ? 5 : duration);
  if (!Number.isInteger(seconds) || seconds < 1 || seconds > 16) throw new Error('Vidu Q3 时长必须为 1–16 秒整数');
  if (!imageUrl && !lastFrameUrl && aspect && !['16:9', '9:16', '1:1', '4:3', '3:4'].includes(aspect)) throw new Error('Vidu Q3 画面比例不受支持');
  if (selectedModel === 'viduq3-turbo' && !imageUrl && !lastFrameUrl && prompt.length > 5000) throw new Error('Vidu Q3 Turbo 文生视频提示词上限为 5000 字符');
  if (selectedModel === 'viduq3-pro-fast' && (!imageUrl || lastFrameUrl)) throw new Error('Vidu Q3 Pro Fast 仅支持单张首帧图生视频');
  const body = { model: selectedModel, prompt, duration: seconds, audio: withAudio !== false };
  const hasFirst = Boolean(imageUrl);
  const hasLast = Boolean(lastFrameUrl);
  let endpoint = 'text2video';
  if (hasFirst && hasLast) {
    endpoint = 'start-end2video';
    body.images = [imageUrl, lastFrameUrl];
  } else if (hasFirst || hasLast) {
    endpoint = 'img2video';
    body.images = [imageUrl || lastFrameUrl];
  } else {
    body.aspect_ratio = aspect || '16:9';
  }
  const resolution = String(size || '720p').toLowerCase();
  if (!['540p', '720p', '1080p'].includes(resolution)) throw new Error('Vidu Q3 分辨率必须为 540p、720p 或 1080p');
  if (selectedModel === 'viduq3-pro-fast' && resolution === '540p') throw new Error('Vidu Q3 Pro Fast 仅支持 720p 或 1080p');
  body.resolution = resolution;
  return { endpoint, body, model: selectedModel, region: viduRegion(region) };
}

async function viduCreate(options) {
  const key = getKey('vidu');
  if (!key) throw new Error('未配置 Vidu API Key，请在插件页填写');
  const request = buildViduRequest(options);
  const r = await httpJson(`${viduApiBase(request.region)}/ent/v2/${request.endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Token ${key}`, 'Content-Type': 'application/json' },
    body: request.body,
    timeout: options.timeout || 45000,
  });
  const j = r.json || {};
  if (providerFailure('vidu', r, '创建任务', request.region) || !j.task_id) throw createFailure('vidu', r, request.region);
  return { taskId: String(j.task_id), model: request.model, region: request.region, mode: request.body.images && request.body.images.length > 1 ? 'first-last-frame' : request.body.images ? 'image-to-video' : 'text-to-video', raw: j };
}

async function viduPoll({ taskId, region, timeout = 30000 }) {
  const key = getKey('vidu');
  if (!key) throw new Error('未配置 Vidu API Key');
  const r = await httpJson(`${viduApiBase(region)}/ent/v2/tasks/${encodeURIComponent(taskId)}/creations`, {
    headers: { Authorization: `Token ${key}` }, timeout,
  });
  const j = r.json || {};
  const status = String(j.state || j.status || '').toLowerCase();
  const failed = ['failed', 'failure', 'error', 'cancelled', 'canceled'].includes(status);
  checkQueryResponse('vidu', r, region, failed);
  if (failed) return taskFailure('vidu', j.error || { code: j.err_code, message: j.message || `平台任务状态：${status}` }, region);
  const creations = j.creations || j.data || [];
  const url = Array.isArray(creations) && creations[0] ? creations[0].url : null;
  if (['success', 'succeeded', 'completed'].includes(status)) {
    if (!url) throw new Error('Vidu 任务成功但响应未包含成片 URL，请重试查询');
    return { status: 'SUCCESS', url };
  }
  if (['created', 'queueing', 'processing', 'running', 'pending'].includes(status)) return { status: 'PROCESSING', message: status };
  throw new Error(`Vidu 返回未知任务状态：${status || 'empty'}`);
}

// RunningHub Seedance 2.0：文字和首/尾帧使用不同网关 endpoint。
function buildRunninghubRequest({ prompt, size, duration, aspect, withAudio, imageUrl, lastFrameUrl, model }, platformId) {
  if (model && model !== 'seedance-2.0-global') throw new Error('RunningHub 当前适配仅支持 seedance-2.0-global 模型');
  if (prompt.length > 20480) throw new Error('RunningHub Seedance 提示词上限为 20480 字符');
  const seconds = Number(duration === undefined ? 5 : duration);
  if (!Number.isInteger(seconds) || seconds < 4 || seconds > 15) throw new Error('RunningHub Seedance 时长必须为 4–15 秒整数');
  const resolution = String(size || '720p').toLowerCase();
  if (!['480p', '720p', '1080p'].includes(resolution)) throw new Error('RunningHub Seedance 分辨率必须为 480p、720p 或 1080p');
  const hasFrames = Boolean(imageUrl || lastFrameUrl);
  if (!hasFrames && aspect && !['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'].includes(aspect)) throw new Error('RunningHub Seedance 画面比例不受支持');
  const endpoint = hasFrames
    ? 'bytedance/seedance-2.0-global/image-to-video'
    : 'bytedance/seedance-2.0-global/text-to-video';
  const body = {
    prompt,
    duration: String(seconds),
    resolution,
    generateAudio: withAudio !== false,
    ratio: hasFrames ? 'adaptive' : aspect || '16:9',
  };
  if (imageUrl) body.firstFrameUrl = imageUrl;
  if (lastFrameUrl) body.lastFrameUrl = lastFrameUrl;
  const host = platformId === 'runninghub-ai' ? 'https://www.runninghub.ai' : 'https://www.runninghub.cn';
  return { host, endpoint, body };
}

async function runninghubCreate(options, platformId) {
  const key = getKey(platformId);
  if (!key) throw new Error(`未配置 ${platformId} 的 API Key`);
  const request = buildRunninghubRequest(options, platformId);
  const r = await httpJson(`${request.host}/openapi/v2/${request.endpoint}`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: request.body,
    timeout: options.timeout || 45000,
  });
  const j = r.json || {};
  const taskId = j.taskId || j.task_id || (j.data && j.data.taskId);
  if (['FAILED', 'FAIL', 'ERROR', 'CANCEL', 'CANCELLED'].includes(String(j.status || '').toUpperCase()) && r.ok) {
    throw new Error(taskFailure(platformId, { code: j.errorCode, message: j.errorMessage || `平台任务状态：${j.status}` }).message);
  }
  if (providerFailure(platformId, r, '创建任务') || !taskId) {
    throw createFailure(platformId, r);
  }
  return { taskId: String(taskId), model: 'seedance-2.0-global', raw: j };
}

async function runninghubPoll({ taskId, timeout = 30000 }, platformId) {
  const key = getKey(platformId);
  if (!key) throw new Error(`未配置 ${platformId} 的 API Key`);
  const host = platformId === 'runninghub-ai' ? 'https://www.runninghub.ai' : 'https://www.runninghub.cn';
  const r = await httpJson(`${host}/openapi/v2/query`, {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body: { taskId },
    timeout,
  });
  const j = r.json || {};
  const source = j.data && typeof j.data === 'object' && !Array.isArray(j.data) ? j.data : j;
  const st = String(source.status || '').toUpperCase();
  const failed = ['FAILED', 'FAIL', 'ERROR', 'CANCEL', 'CANCELLED', 'CANCELED'].includes(st);
  checkQueryResponse(platformId, r, undefined, failed);
  if (failed) return taskFailure(platformId, { code: source.errorCode || source.code, message: source.errorMessage || source.msg || `平台任务状态：${st}` });
  if (['CREATE', 'CREATED', 'RUNNING', 'QUEUED', 'PENDING', 'PROCESSING'].includes(st)) return { status: 'PROCESSING', message: st };
  const results = source.results || [];
  const video = Array.isArray(results) ? results.find(item => item && typeof item === 'object' &&
    (!item.outputType || ['mp4', 'webm', 'mov', 'video'].includes(String(item.outputType).toLowerCase()))) : null;
  const url = video && (video.url || video.fileUrl || video.outputUrl);
  if (['SUCCESS', 'SUCCEEDED', 'COMPLETED'].includes(st)) {
    if (!url) throw new Error('RunningHub 任务成功但响应未包含成片 URL，请重试查询');
    return { status: 'SUCCESS', url };
  }
  throw new Error(`RunningHub 返回未知任务状态：${st}`);
}

// Agnes：POST /v1/videos -> GET /agnesapi
async function agnesCreate({ prompt, duration = 5, size, aspect, imageUrl, lastFrameUrl, model, timeout = 45000 }) {
  if (model && model !== 'agnes-video-2.5-flash') throw new Error('Agnes 当前适配仅支持 agnes-video-2.5-flash 模型');
  const key = getKey('agnes');
  if (!key) throw new Error('未配置 Agnes API Key，请在插件页填写');
  const seconds = Number(duration);
  if (!Number.isInteger(seconds) || seconds < 4 || seconds > 12) throw new Error('Agnes Video 2.5 Flash 时长必须为 4–12 秒整数');
  if (size && size !== '720P') throw new Error('Agnes Video 2.5 Flash 固定输出 720P');
  if (!imageUrl && !lastFrameUrl && aspect && !['21:9','16:9','4:3','1:1','3:4','9:16'].includes(aspect)) throw new Error('Agnes 宽高比不受支持');
  const sec = String(seconds);
  const tier = size && size.includes('1080') ? '1080P' : '720P';
  const body = {
    model: 'agnes-video-2.5-flash',
    prompt: String(prompt),
    seconds: sec,
    mode: imageUrl || lastFrameUrl ? 'keyframe' : 'text',
    size: tier === '1080P' ? '720P' : tier,
  };
  if (imageUrl) body.first_frame = imageUrl;
  if (lastFrameUrl) body.last_frame = lastFrameUrl;
  if (!imageUrl && !lastFrameUrl) body.aspect_ratio = aspect || '16:9';
  const r = await httpJson('https://apihub.agnes-ai.com/v1/videos', {
    method: 'POST',
    headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
    body,
    timeout,
  });
  const j = r.json || {};
  const source = j.data && typeof j.data === 'object' ? j.data : j;
  const vid = source.video_id || source.id || source.task_id;
  if (providerFailure('agnes', r, '创建任务') || !vid) {
    throw createFailure('agnes', r);
  }
  return { taskId: String(vid), model: body.model, raw: j };
}

function normalizeAgnesTask(payload) {
  const data = payload && typeof payload === 'object' ? payload : {};
  const source = data.data && typeof data.data === 'object' && !Array.isArray(data.data) ? data.data : data;
  const status = String(source.status || source.state || data.status || data.state || '').toLowerCase();
  const rawProgress = source.progress ?? data.progress;
  const numericProgress = rawProgress === undefined || rawProgress === null ? NaN : Number(rawProgress);
  const progress = Number.isFinite(numericProgress)
    ? Math.max(0, Math.min(100, Math.round(numericProgress <= 1 ? numericProgress * 100 : numericProgress))) : undefined;
  if (['failed', 'error', 'cancelled', 'canceled'].includes(status)) {
    return taskFailure('agnes', source.error || { code: source.code, message: source.message || `平台任务状态：${status}` });
  }
  if (['queued', 'in_progress', 'processing', 'running', 'pending'].includes(status)) {
    return { status: 'PROCESSING', message: status, progress };
  }
  const candidates = [source.url, source.video_url, source.videoUrl, source.metadata && source.metadata.url,
    data.url, data.video_url, data.videoUrl, data.metadata && data.metadata.url];
  for (const item of [source.output, source.videos, data.data]) {
    if (Array.isArray(item) && item[0]) candidates.push(typeof item[0] === 'string' ? item[0] : item[0].url || item[0].video_url);
  }
  const url = candidates.find(value => typeof value === 'string' && value.trim());
  if (['completed', 'succeeded', 'success'].includes(status) || (!status && url)) {
    if (!url) throw new Error('Agnes 任务完成但响应未包含视频地址');
    return { status: 'SUCCESS', url };
  }
  throw new Error(`Agnes 返回未知任务状态：${status || 'empty'}`);
}

async function agnesPoll({ taskId, model, timeout = 30000 }) {
  const key = getKey('agnes');
  if (!key) throw new Error('未配置 Agnes API Key');
  const m = model || 'agnes-video-2.5-flash';
  const q = new URLSearchParams({ video_id: taskId, model_name: m });
  const r = await httpJson(`https://apihub.agnes-ai.com/agnesapi?${q}`, {
    headers: { Authorization: `Bearer ${key}` },
    timeout,
  });
  const source = r.json && r.json.data && typeof r.json.data === 'object' && !Array.isArray(r.json.data) ? r.json.data : r.json || {};
  checkQueryResponse('agnes', r, undefined, ['failed', 'error', 'cancelled', 'canceled'].includes(String(source.status || source.state || '').toLowerCase()));
  return normalizeAgnesTask(r.json);
}

/* ------------------------------------------------------------------ *
 * LibTV 适配器（直调 generation API，实测协议）
 * ------------------------------------------------------------------ */
const LIBTV_PROJECT_ID = '8021f351056141f69ddeb906d5b0e0c1';

function libtvAuth(parsed) {
  const headers = {
    token: parsed.token || '',
    Accept: 'application/json',
    Origin: 'https://www.liblib.tv',
    Referer: 'https://www.liblib.tv/',
    'User-Agent': 'Mozilla/5.0 (Linux; Android 14) AppleWebKit/537.36 Chrome/131.0.0.0 Mobile Safari/537.36',
  };
  if (parsed.cookie) headers.Cookie = parsed.cookie;
  return headers;
}

async function libtvCreate({ prompt, duration = 2, aspect, size, model, withAudio, timeout = 45000 }) {
  const parsed = parseSession('libtv');
  if (!parsed || (!parsed.token && !parsed.cookie)) {
    throw new Error('LibTV 未保存登录态：请先「内置浏览器登录」→「抓取登录态」');
  }
  if (prompt.length > 2000) throw new Error('LibTV 提示词上限为 2000 字符');
  if (!Number.isInteger(Number(duration)) || Number(duration) < 1 || Number(duration) > 16) throw new Error('LibTV 时长必须为 1–16 秒整数');
  if (aspect && !['16:9', '9:16', '1:1'].includes(aspect)) throw new Error('LibTV 当前适配画面比例仅支持 16:9、9:16 或 1:1');
  if (size && !['480P', '720P'].includes(size)) throw new Error('LibTV 当前适配分辨率仅支持 480P 或 720P');
  if (model && model !== 'wanx3.0') throw new Error('LibTV 当前适配仅支持 wanx3.0 模型');
  const headers = libtvAuth(parsed);
  headers['Content-Type'] = 'application/json';
  const body = {
    params: {
      model: model || 'wanx3.0',
      modeType: 'text2video',
      count: 1,
      prompt,
      ratio: aspect || '16:9',
      resolution: size || '480P',
      duration: Number(duration),
      enableSound: withAudio === false ? 'off' : 'on',
      extendPrompt: 1,
      template: [], textList: [], imageList: [],
      imageLabelList: [], videoList: [], audioList: [],
      portraitGridRetry: 0, infiniteSwitch: 0,
    },
    metadata: {
      node_id: 'v-' + Math.random().toString(36).slice(2, 12),
      project_id: LIBTV_PROJECT_ID,
    },
    provider: 'Wan',
    model: model || 'wanx3.0',
    taskType: 'video',
    requestId: Math.random().toString(36).slice(2, 18).padEnd(16, '0'),
  };
  const r = await sessionHttpRequest('https://www.liblib.tv/api/task/generation/create', 'libtv', {
    method: 'POST', headers, body, timeout,
  });
  const j = r.json || {};
  if (providerFailure('libtv', r, '创建任务') || j.code !== 0 || !(j.data && j.data.taskId)) {
    throw createFailure('libtv', r);
  }
  return { taskId: String(j.data.taskId), power: j.data.power, raw: j };
}

async function libtvPoll({ taskId, timeout = 30000 }) {
  const parsed = parseSession('libtv');
  if (!parsed) throw new Error('LibTV 未保存登录态');
  const headers = libtvAuth(parsed);
  const r = await sessionHttpRequest('https://www.liblib.tv/api/task/generation/list', 'libtv', {
    method: 'GET', headers, timeout,
  });
  checkQueryResponse('libtv', r);
  const tasks = r.json.data && r.json.data.tasks;
  if (!Array.isArray(tasks)) throw new Error('LibTV 查询响应未包含任务列表，请重试查询');
  const t = tasks.find(x => x && String(x.taskId) === String(taskId));
  if (!t) throw new Error('LibTV 当前任务列表中未找到该任务，请在平台核对任务 ID 后重试查询');
  if (Number(t.status) === 2) {
    let res = t.taskResult;
    if (typeof res === 'string') { try { res = JSON.parse(res); } catch { res = null; } }
    const video = res && Array.isArray(res.videos) ? res.videos[0] : null;
    if (video && video.previewPath) return { status: 'SUCCESS', url: new URL(video.previewPath, 'https://www.liblib.tv').href };
    throw new Error('LibTV 任务成功但响应未包含视频 URL，请重试查询');
  }
  if (Number(t.status) === 3 || Number(t.status) === 4) return taskFailure('libtv', { code: t.errorCode, message: t.errorMessage || t.message || `平台任务状态：${t.status}` });
  if ([0, 1].includes(Number(t.status))) return { status: 'PROCESSING', message: String(t.status) };
  throw new Error('LibTV 返回未知任务状态，请在平台核对后重试查询');
}

function pollingAdapterFor(platformId) {
  const platform = PLATFORMS.find(item => item.id === platformId);
  if (!platform || !platform.api) throw new Error(`平台 ${platformId} 不支持 API 查询`);
  if (['zhipu', 'minimax', 'vidu', 'runninghub', 'agnes', 'libtv', 'doubao', 'wanx'].includes(platform.api)) return platform.api;
  throw new Error(`平台 ${platformId} 的轮询适配器未实现`);
}

async function pollPlatform(platformId, taskId, metadata = {}, timeout = 30000) {
  const platform = PLATFORMS.find(item => item.id === platformId);
  const adapter = pollingAdapterFor(platformId);
  if (adapter === 'zhipu') return await zhipuPoll({ taskId, timeout });
  if (adapter === 'minimax') return await minimaxPoll({ taskId, region: metadata.region, timeout });
  if (adapter === 'vidu') return await viduPoll({ taskId, region: metadata.region, timeout });
  if (adapter === 'runninghub') return await runninghubPoll({ taskId, timeout }, platformId);
  if (adapter === 'agnes') return await agnesPoll({ taskId, model: metadata.model, timeout });
  if (adapter === 'libtv') return await libtvPoll({ taskId, timeout });
  if (adapter === 'doubao') return await doubaoPoll({taskId, timeout});
  if (adapter === 'wanx') return await wanxPoll({taskId, region: metadata.region, workspaceId: metadata.workspaceId, timeout});
  throw new Error(`平台 ${platform.name} 的轮询适配器未实现`);
}

async function libtvBalance(parsed) {
  const headers = libtvAuth(parsed);
  const r = await sessionHttpRequest('https://api2.liblib.art/api/www/member/account?isApp=false', 'libtv', {
    headers, timeout: 20000,
  });
  const attr = (r.json && r.json.data && r.json.data.attr) || {};
  return {
    ok: r.ok && (r.json && r.json.code) === 0,
    platform: 'libtv',
    libtvUsablePower: attr.libtvUsablePower ?? null,
    libtvTotalPower: attr.libtvTotalPower ?? null,
    totalPower: attr.totalPower ?? null,
    usablePower: attr.usablePower ?? null,
    freeUsablePower: attr.freeUsablePower ?? null,
    memberName: (r.json && r.json.data && r.json.data.name) || null,
  };
}

/* ------------------------------------------------------------------ *
 * 任务表（跨调用保存，供 poll 续查）
 * ------------------------------------------------------------------ */
function tasksFile() {
  return path.join(DATA_DIR, 'tasks.json');
}

function validateTaskId(value) {
  const taskId = String(value || '');
  if (!/^[A-Za-z0-9_.-]{1,160}$/.test(taskId)) throw new Error('平台任务 ID 格式无效');
  return taskId;
}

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

function readTasks() {
  const file = tasksFile();
  if (!fs.existsSync(file)) return {};
  let value;
  try { value = JSON.parse(fs.readFileSync(file, 'utf8')); }
  catch { throw new Error('VideoHub tasks.json 无法解析；为保护旧任务记录，已停止写入。'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) ||
      Object.values(value).some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new Error('VideoHub tasks.json 结构无效；为保护旧任务记录，已停止写入。');
  }
  return value;
}

function saveTask(id, info) {
  ensureDirs();
  const all = readTasks();
  const key = `${info.platform}:${id}`;
  all[key] = { ...info, updatedAt: Date.now() };
  const keys = Object.keys(all);
  if (keys.length > 200) {
    const finished = keys.filter(k => k !== key && ['SUCCESS', 'FAIL'].includes(all[k].status))
      .sort((a, b) => (all[a].updatedAt || all[a].createdAt) - (all[b].updatedAt || all[b].createdAt));
    finished.slice(0, keys.length - 200).forEach(k => delete all[k]);
  }
  const file = tasksFile();
  const temp = file + '.' + crypto.randomBytes(8).toString('hex') + '.tmp';
  fs.writeFileSync(temp, JSON.stringify(all, null, 2) + '\n', {mode:0o600});
  fs.renameSync(temp, file);
}

/* ------------------------------------------------------------------ *
 * handler 实现
 * ------------------------------------------------------------------ */
const OFFICIAL_API_IDS = new Set(['zhipu', 'minimax', 'vidu', 'agnes', 'doubao', 'wanx']);
const SESSION_HOSTS = {
  zhipu: ['open.bigmodel.cn'],
  minimax: ['platform.minimaxi.com', 'platform.minimax.io', 'platform.minimax.cn', 'www.minimax.io', 'www.minimax.cn', 'api.minimaxi.com', 'api.minimax.io', 'api.minimax.cn'],
  vidu: ['www.vidu.cn', 'www.vidu.com', 'platform.vidu.cn', 'platform.vidu.com', 'api.vidu.cn', 'api.vidu.com'],
  'runninghub-cn': ['www.runninghub.cn'],
  'runninghub-ai': ['www.runninghub.ai'],
  agnes: ['platform.agnes-ai.com', 'apihub.agnes-ai.com'],
  jimeng: ['jimeng.jianying.com'],
  dreamina: ['dreamina.capcut.com'],
  pixverse: ['app.pixverse.ai'],
  libtv: ['www.liblib.tv', 'libtv.ai', 'liblib.tv', 'api2.liblib.art'],
  oiioii: ['www.oiioii.ai'],
  liblib: ['www.liblib.art'],
  seko: ['seko.sensetime.com'],
};

function platformView(p) {
  const isApi = Boolean(p.api);
  const parsed = p.api === 'libtv' ? parseSession(p.id) : null;
  const keyConfigured = isApi && p.api !== 'libtv' ? Boolean(getKey(p.id)) : false;
  const sessionConfigured = Boolean(getSessionRaw(p.id));
  const configured = p.api === 'libtv' ? Boolean(parsed && (parsed.token || parsed.cookie)) : keyConfigured;
  const integrationType = !p.api ? 'web' : p.api === 'libtv' ? 'web-session' : p.api === 'runninghub' ? 'gateway' : 'official-api';
  const modes = {
    zhipu: ['text-to-video', 'image-to-video'],
    minimax: ['text-to-video', 'image-to-video', 'first-last-frame'],
    vidu: ['text-to-video', 'image-to-video', 'first-last-frame'],
    runninghub: ['text-to-video', 'image-to-video', 'first-last-frame'],
    agnes: ['text-to-video', 'image-to-video', 'first-last-frame'],
    doubao: ['text-to-video', 'image-to-video', 'first-last-frame'],
    wanx: ['text-to-video', 'image-to-video', 'first-last-frame'],
  };
  return {
    id: p.id,
    name: p.name,
    region: p.region,
    quota: p.quota,
    refresh: p.refresh,
    watermark: p.watermark,
    register: p.register,
    homepage: p.homepage,
    cookieUrl: p.cookieUrl || p.homepage,
    tokenCookie: p.tokenCookie || '',
    aliases: p.aliases || [],
    api: p.api,
    integrationType,
    officialApi: OFFICIAL_API_IDS.has(p.id),
    requiresApiKey: ['zhipu', 'minimax', 'vidu', 'agnes', 'runninghub', 'doubao', 'wanx'].includes(p.api),
    regionOptions: p.api === 'wanx' ? ['cn-beijing', 'ap-southeast-1', 'ap-northeast-1', 'eu-central-1', 'us-east-1', 'cn-hongkong'] : [],
    workspaceIdRequired: p.api === 'wanx',
    sessionHosts: SESSION_HOSTS[p.id] || [],
    capabilities: {
      modes: modes[p.api] || (p.api === 'zhipu' ? ['text-to-video', 'image-to-video'] : isApi ? ['text-to-video'] : []),
      modelSelection: ['minimax', 'vidu', 'doubao', 'wanx'].includes(p.api),
      frameInputs: ['zhipu', 'minimax', 'vidu', 'runninghub', 'agnes', 'doubao', 'wanx'].includes(p.api),
      audioControl: ['zhipu', 'minimax', 'vidu', 'runninghub', 'libtv', 'doubao', 'wanx'].includes(p.api),
      keyframeInputs: ['minimax', 'vidu', 'runninghub', 'agnes', 'doubao', 'wanx'].includes(p.api),
    },
    canGenerate: isApi,
    configured,
    keyConfigured,
    sessionConfigured,
    sessionSummary: (() => {
      const ps = parseSession(p.id);
      if (!ps) return '';
      const ck = ps.cookie ? String(ps.cookie).length : 0;
      const lk = ps.localStorage ? Object.keys(ps.localStorage).length : 0;
      return `cookie ${ck} 字符` + (lk ? ` / localStorage ${lk} 项` : '');
    })(),
    supportsSession: Boolean(SESSION_HOSTS[p.id] && SESSION_HOSTS[p.id].length),
    needRealName: Boolean(p.needRealName),
    keyHint: p.keyHint || '',
    extra: p.extra || null,
  };
}

const pollRequests = new Map();

function taskResult(record, extra = {}) {
  return {
    ok: !['FAIL', 'POLL_ERROR', 'DOWNLOAD_ERROR'].includes(record.status),
    platform: record.platform,
    taskId: record.taskId,
    status: record.status,
    ...(record.progress === undefined ? {} : { progress: record.progress }),
    ...(record.reason ? { reason: record.reason } : {}),
    ...(record.message ? { message: record.message } : {}),
    ...(record.status === 'SUCCESS' ? { path: record.path, bytes: record.bytes, files: [record.path] } : {}),
    ...extra,
  };
}

function taskErrorMessage(platform, error) {
  const session = parseSession(platform) || {};
  return redactCredentialText(String(error && error.message || error), [getKey(platform), getSessionRaw(platform), session.cookie, session.token,
    ...Object.values(session.headers || {}), ...credentialRedactions]).slice(0, 500);
}

async function pollKnownTask(known, waitSeconds) {
  const { platform: id, taskId } = known;
  if (known.status === 'SUCCESS' && known.path && fs.existsSync(known.path) && fs.statSync(known.path).size > 0) {
    return taskResult(known, { cached: true });
  }
  if (known.status === 'FAIL') return taskResult(known, { cached: true });
  await ensureCredentialVault();
  // 页面 invoke 上限为 60 秒，查询和下载共用 50 秒预算。
  const deadline = Date.now() + 50000;
  const pollDeadline = Date.now() + Math.min(waitSeconds * 1000, 45000);
  let last = known.url && !known.refreshUrl && ['DOWNLOAD_ERROR', 'DOWNLOADING'].includes(known.status)
    ? { status: 'SUCCESS', url: known.url } : null;
  while (true) {
    if (!last) {
      try {
        last = await pollPlatform(id, taskId, known, Math.max(1, Math.min(15000, deadline - Date.now())));
      } catch (error) {
        const record = { ...known, status: 'POLL_ERROR', reason: error.code || 'QUERY_FAILED', message: taskErrorMessage(id, error) };
        saveTask(taskId, record);
        return taskResult(record, { retryable: true });
      }
    }
    if (last.status === 'SUCCESS' && last.url) {
      const ready = { ...known, status: 'DOWNLOADING', reason: undefined, url: last.url, message: '', progress: 100, refreshUrl: false };
      saveTask(taskId, ready);
      try {
        const dl = await httpDownload(last.url, path.join(MEDIA_DIR, `${id}-${taskId}`), Math.max(1, deadline - Date.now()));
        const record = { ...ready, status: 'SUCCESS', path: dl.path, bytes: dl.bytes };
        saveTask(taskId, record);
        return taskResult(record, { url: last.url });
      } catch (error) {
        const record = { ...ready, status: 'DOWNLOAD_ERROR', refreshUrl: true, message: taskErrorMessage(id, error) };
        saveTask(taskId, record);
        return taskResult(record, { retryable: true });
      }
    }
    if (last.status === 'FAIL') {
      const record = { ...known, status: 'FAIL', reason: last.reason, message: taskErrorMessage(id, last.message || '平台生成失败') };
      saveTask(taskId, record);
      return taskResult(record);
    }
    known = { ...known, status: 'PROCESSING', reason: undefined, progress: last.progress, message: last.message || '仍在生成，继续 poll 即可。' };
    saveTask(taskId, known);
    if (Date.now() + 5000 >= pollDeadline) return taskResult(known);
    await new Promise(resolve => setTimeout(resolve, 5000));
    last = null;
  }
}

const jingjuHandlers = createJingjuHandlers(hostCall);
let jingjuDataMigrated = false;
function withJingjuMigration(handler) {
  return async args => {
    if (!jingjuDataMigrated) {
      copyLegacyJingjuData();
      jingjuDataMigrated = true;
    }
    return handler(args || {});
  };
}
const jingjuUiHandlers = Object.fromEntries(
  Object.entries(jingjuHandlers).filter(([name]) => name.startsWith('ui.'))
    .map(([name, implementation]) => [`jingju.${name}`, withJingjuMigration(implementation)]),
);

const handlers = {
  ...Object.fromEntries(Object.entries(jingjuHandlers).filter(([name]) => name.startsWith('tools.'))
    .map(([name, implementation]) => [`jingju.${name}`, withJingjuMigration(implementation)])),
  ...jingjuUiHandlers,
  'hooks.boot': async () => {
    await ensureCredentialVault();
    if (!jingjuDataMigrated) {
      copyLegacyJingjuData();
      jingjuDataMigrated = true;
    }
    return { ok: true };
  },

  'tools.platforms': async (args = {}) => {
    await ensureCredentialVault();
    let list = PLATFORMS.map(platformView);
    if (args.onlyConfigured) list = list.filter((p) => p.configured);
    return {
      total: list.length,
      callableAdapters: list.filter((p) => p.canGenerate).length,
      officialApi: list.filter((p) => p.officialApi).length,
      gateways: list.filter((p) => p.integrationType === 'gateway').length,
      sessionAdapters: list.filter((p) => p.integrationType === 'web-session').length,
      webOnly: list.filter((p) => p.integrationType === 'web').length,
      configured: list.filter((p) => p.configured).length,
      platforms: list,
    };
  },

  'tools.setKey': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    if (!known.api) throw new Error(`${known.name} 没有公开 API，只能在网页端使用`);
    const key = String(args.apiKey || '').trim();
    await updateCredentialVault(next => {
      if (key) next.keys[id] = key;
      else delete next.keys[id];
    });
    return { ok: true, platform: id, configured: Boolean(key) };
  },

  'tools.generate': async (args = {}) => {
    const context = productionContext(args);
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const p = PLATFORMS.find((x) => x.id === id);
    if (!p) throw new Error(`未知平台：${id}`);
    if (!p.api) {
      return {
        ok: false,
        platform: id,
        reason: 'NO_PUBLIC_API',
        message: `${p.name} 未提供公开生成 API，无法从插件直接调用。请打开注册/登录入口在网页端生成。`,
        register: p.register,
        quota: p.quota,
      };
    }
    readTasks();
    fs.accessSync(DATA_DIR, fs.constants.W_OK);
    const prompt = String(args.prompt || '').trim();
    if (!prompt) throw new Error('prompt 不能为空');
    if (prompt.length > 20000) throw new Error('prompt 不能超过 20000 字符');
    const deadline = Date.now() + 45000;
    const imageUrl = String(args.imageUrl || '').trim();
    const lastFrameUrl = String(args.lastFrameUrl || '').trim();
    if ((imageUrl || lastFrameUrl) && !['zhipu', 'minimax', 'vidu', 'runninghub', 'agnes', 'doubao', 'wanx'].includes(p.api)) {
      throw new Error(`${p.name} 的当前插件适配不支持参考帧。`);
    }
    if (lastFrameUrl && p.api === 'zhipu') throw new Error('智谱 CogVideoX-Flash 适配仅支持单张图片输入。');
    if (lastFrameUrl && !imageUrl && ['vidu', 'runninghub', 'wanx', 'doubao'].includes(p.api)) {
      throw new Error(`${p.name} 的首尾帧模式需要同时提供 imageUrl 与 lastFrameUrl。`);
    }
    for (const image of [imageUrl, lastFrameUrl].filter(Boolean)) {
      await resolvePublicHttpsUrl(image, Math.max(1, Math.min(10000, deadline - Date.now())));
    }
    const timeout = deadline - Date.now();
    if (timeout <= 0) throw new Error('参考图片校验超时，尚未提交生成任务');

    const opts = {
      timeout,
      prompt, size: args.size, duration: args.duration, aspect: args.aspect,
      withAudio: args.withAudio, imageUrl, lastFrameUrl, model: args.model, region: args.region, workspaceId: args.workspaceId,
    };
    let created;
    if (p.api === 'zhipu') created = await zhipuCreate(opts);
    else if (p.api === 'minimax') created = await minimaxCreate(opts);
    else if (p.api === 'vidu') created = await viduCreate(opts);
    else if (p.api === 'runninghub') created = await runninghubCreate(opts, p.id);
    else if (p.api === 'agnes') created = await agnesCreate(opts);
    else if (p.api === 'doubao') created = await doubaoCreate(opts);
    else if (p.api === 'wanx') created = await wanxCreate(opts);
    else if (p.api === 'libtv') created = await libtvCreate(opts);
    else throw new Error(`平台 ${id} 的适配器未实现`);

    const taskId = validateTaskId(created.taskId);
    const rec = {
      platform: id,
      taskId,
      model: created.model || args.model || null,
      region: created.region || (p.api === 'minimax' ? minimaxRegion(args.region) : p.api === 'vidu' ? viduRegion(args.region) : p.api === 'wanx' ? wanxRegion(args.region) : null),
      workspaceId: created.workspaceId || args.workspaceId || null,
      prompt,
      ...context,
      mode: created.mode || (imageUrl && lastFrameUrl ? 'first-last-frame' : (imageUrl || lastFrameUrl) ? 'image-to-video' : 'text-to-video'),
      createdAt: Date.now(),
      status: 'PROCESSING',
    };
    try {
      saveTask(taskId, rec);
    } catch (error) {
      return { ok: false, status: 'RECORD_ERROR', platform: id, platformName: p.name, taskId,
        message: `平台任务已创建（taskId: ${taskId}），但本地记录保存失败：${taskErrorMessage(id, error)}。请保留任务 ID 并在平台查询，不要重复提交生成。` };
    }

    return {
      ok: true,
      platform: id,
      platformName: p.name,
      taskId,
      status: 'PROCESSING',
      mode: rec.mode,
      model: rec.model,
      ...context,
      message: '生成任务已创建；使用 poll 工具查询同一个 taskId，不要重新提交任务。',
    };
  },

  'tools.poll': async (args = {}) => {
    const id = String(args.platform || '').trim();
    const taskId = validateTaskId(args.taskId);
    const p = PLATFORMS.find((x) => x.id === id);
    if (!p || !p.api) throw new Error(`平台 ${id} 不支持 API 查询`);
    const key = `${id}:${taskId}`;
    const known = readTasks()[key];
    if (!known || known.platform !== id) throw new Error('未找到属于该平台的本地任务记录');
    const waitSeconds = args.waitSeconds === undefined ? 45 : Number(args.waitSeconds);
    if (!Number.isInteger(waitSeconds) || waitSeconds < 0 || waitSeconds > 60) throw new Error('waitSeconds 必须为 0–60 秒整数');
    if (pollRequests.has(key)) return await pollRequests.get(key);
    const pending = pollKnownTask(known, waitSeconds);
    pollRequests.set(key, pending);
    try { return await pending; }
    finally { pollRequests.delete(key); }
  },

  /* 页面调用 */
  'ui.state': async () => {
    await ensureCredentialVault();
    return {
      platforms: PLATFORMS.map(platformView),
      minimaxRegion: minimaxRegion(),
      viduRegion: viduRegion(),
      wanxRegion: wanxRegion(),
      wanxWorkspaceId: ensureSettings().wanxWorkspaceId || '',
      dataDir: DATA_DIR,
      mediaDir: MEDIA_DIR,
      tasks: Object.values(readTasks()).sort((a, b) => {
        const active = task => !['SUCCESS', 'FAIL'].includes(task.status);
        return Number(active(b)) - Number(active(a)) || (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt);
      }),
    };
  },

  'ui.setKey': async (args = {}) => handlers['tools.setKey'](args),

  'ui.setWorkspace': async (args = {}) => {
    if (args.platform !== 'wanx') throw new Error('只支持设置通义万相业务空间 ID');
    const workspaceId = wanxWorkspaceId(args.workspaceId);
    const settings = ensureSettings();
    writeSettings({...settings, wanxWorkspaceId: workspaceId});
    return {ok: true, configured: true};
  },

  'ui.setRegion': async (args = {}) => {
    await ensureCredentialVault();
    const platform = String(args.platform || 'minimax');
    const region = platform === 'vidu' ? viduRegion(args.region) : platform === 'minimax' ? minimaxRegion(args.region) : platform === 'wanx' ? wanxRegion(args.region) : null;
    if (!region) throw new Error('只支持配置 MiniMax、Vidu 或通义万相 API 区域');
    const settings = ensureSettings();
    const updated = platform === 'vidu' ? { ...settings, viduRegion: region }
      : platform === 'wanx' ? { ...settings, wanxRegion: region }
      : { ...settings, serverNode: region };
    writeSettings(updated);
    return { ok: true, platform, region };
  },

  'ui.testKey': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const p = PLATFORMS.find((x) => x.id === id);
    if (!p || !p.api) throw new Error('该平台不支持 API');
    const key = getKey(id);
    if (!key) return { ok: false, status: 'FAILED', reason: 'KEY_NOT_CONFIGURED', message: '尚未保存 API Key，请先保存再检查连接。' };

    try {
      if (p.api === 'zhipu') {
        const r = await httpJson('https://open.bigmodel.cn/api/paas/v4/models', {
          headers: { Authorization: `Bearer ${key}` },
          timeout: 20000,
        });
        return connectionCheck(id, r, { modelList: true });
      }
      if (p.api === 'minimax') {
        const region = minimaxRegion();
        const r = await httpJson(`${minimaxApiBase(region)}/v2/query/video_generation/ping`, {
          headers: { Authorization: `Bearer ${key}` },
          timeout: 20000,
        });
        return connectionCheck(id, r, { region });
      }
      if (p.api === 'vidu') {
        const region = viduRegion();
        const r = await httpJson(`${viduApiBase(region)}/ent/v2/tasks/ping/creations`, {
          headers: { Authorization: `Token ${key}` },
          timeout: 20000,
        });
        return connectionCheck(id, r, { region });
      }
      if (p.api === 'runninghub') {
        const host = id === 'runninghub-ai' ? 'https://www.runninghub.ai' : 'https://www.runninghub.cn';
        const r = await httpJson(`${host}/openapi/v2/query`, {
          method: 'POST',
          headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
          body: { taskId: 'ping' },
          timeout: 20000,
        });
        return connectionCheck(id, r);
      }
      if (p.api === 'agnes') {
        const r = await httpJson('https://apihub.agnes-ai.com/v1/models', {
          headers: { Authorization: `Bearer ${key}` },
          timeout: 20000,
        });
        return connectionCheck(id, r, { modelList: true });
      }
      if (p.api === 'wanx') {
        wanxWorkspaceId();
        return {ok: null, status: 'UNVERIFIED', message: '已校验业务空间 ID 格式；百炼视频生成需要真实任务请求验证，未提交探测任务。'};
      }
      if (p.api === 'doubao') return {ok: null, status: 'UNVERIFIED', message: '火山方舟视频任务接口不支持无副作用鉴权探测；未提交探测任务。'};
      return { ok: null, status: 'UNVERIFIED', message: '该平台尚无可用的连接检查，生成额度未验证。' };
    } catch (e) {
      return { ok: false, status: 'FAILED', reason: 'CONNECTION_ERROR', message: taskErrorMessage(id, e) };
    }
  },

  // AI 在内置浏览器 evaluate 抓到登录态后，通过这个工具写入插件
  'tools.saveSession': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    if (!SESSION_HOSTS[id] || !SESSION_HOSTS[id].length) throw new Error(`${known.name} 未配置网页登录态适配`);
    const cookie = String(args.cookie || '').trim();
    let token = String(args.token || '').trim();
    // 不少站点把登录 JWT 直接放在 cookie 里（如智谱的 bigmodel_token_production），
    // 这种只要提取出来就能当 Bearer 用，不用再让用户手动找。
    if (!token && cookie && known.tokenCookie) {
      for (const kv of cookie.split(';')) {
        const t = kv.trim();
        if (t.startsWith(known.tokenCookie + '=')) {
          token = t.slice(known.tokenCookie.length + 1);
          break;
        }
      }
    }
    if (/[\r\n]/.test(cookie) || /[\r\n]/.test(token)) throw new Error('登录态 cookie/token 必须为单行字符串');
    const headers = args.headers === undefined ? null : args.headers;
    if (headers !== null) {
      if (typeof headers !== 'object' || Array.isArray(headers)) throw new Error('登录态 headers 必须为对象');
      for (const [name, value] of Object.entries(headers)) validateHeader(name, value);
    }
    const ls = args.localStorage && typeof args.localStorage === 'object' ? args.localStorage : null;
    if (!cookie && !token && (!headers || !Object.keys(headers).length)) {
      throw new Error('至少提供非空的 cookie / token / headers 之一');
    }
    const payload = {};
    if (cookie) payload.cookie = cookie;
    if (token) payload.token = token;
    if (headers) payload.headers = headers;
    if (ls) payload.localStorage = ls;

    const serialized = JSON.stringify(payload);
    if (Buffer.byteLength(serialized, 'utf8') > 30000) throw new Error('登录态超过 30 KiB 限制');
    await updateCredentialVault(next => { next.sessions[id] = serialized; });
    return {
      ok: true,
      platform: id,
      platformName: known.name,
      saved: {
        cookieChars: cookie.length,
        tokenChars: token.length,
        headerKeys: headers ? Object.keys(headers) : [],
        localStorageKeys: ls ? Object.keys(ls) : [],
      },
      next: 'useRequest',
      hint: '登录态已保存，可用 request 工具带该平台 id 重放其接口。',
    };
  },

  'ui.captureHint': async (args = {}) => {
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    return {
      ok: true,
      platform: id,
      platformName: known.name,
      register: known.register,
      message: `请在内置浏览器登录 ${known.name}，再回插件页点击该平台的「抓取登录态」。`,
      howTo: [
        '1. 点平台卡片上的「登录（内置浏览器）」，在内置浏览器完成登录',
        '2. 回到插件页，点击同一平台的「抓取登录态」并处理浏览器工具授权',
        '3. 插件校验浏览器页面后读取可访问的 Cookie，交给宿主加密保存',
        '4. HttpOnly Cookie 无法由页面脚本读取；可在插件页手动保存 Cookie 或 token JSON',
      ],
    };
  },

  /** 查余额：LibTV 走 member/account 的 attr 字段。 */
  'tools.balance': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    const parsed = parseSession(id);
    if (!parsed) throw new Error(`未为 ${known.name} 保存登录态`);

    if (id === 'libtv') return await libtvBalance(parsed);
    throw new Error(`${known.name} 暂不支持余额查询`);
  },

  'ui.setSession': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    if (!SESSION_HOSTS[id] || !SESSION_HOSTS[id].length) throw new Error(`${known.name} 未配置网页登录态适配`);
    const val = String(args.session || '').trim();
    if (Buffer.byteLength(val, 'utf8') > 30000) throw new Error('登录态超过 30 KiB 限制');
    if (val) {
      let payload;
      if (val.startsWith('{')) {
        try { payload = JSON.parse(val); }
        catch { throw new Error('登录态 JSON 无法解析，请提供 Cookie 或包含 token/cookie 的 JSON 对象'); }
        if (!payload || typeof payload !== 'object' || Array.isArray(payload)) throw new Error('登录态必须为 JSON 对象');
        for (const name of ['cookie', 'token']) {
          if (payload[name] !== undefined && (typeof payload[name] !== 'string' || /[\r\n]/.test(payload[name]))) throw new Error(`登录态 ${name} 必须为单行字符串`);
        }
        if (payload.headers !== undefined) {
          if (!payload.headers || typeof payload.headers !== 'object' || Array.isArray(payload.headers)) throw new Error('登录态 headers 必须为对象');
          for (const [name, value] of Object.entries(payload.headers)) validateHeader(name, value);
        }
      } else {
        if (/[\r\n]/.test(val)) throw new Error('Cookie 必须为单行字符串');
        payload = { cookie: val };
      }
      await handlers['tools.saveSession']({ ...payload, platform: id });
    } else {
      await updateCredentialVault(next => { delete next.sessions[id]; });
    }
    return { ok: true, platform: id, configured: Boolean(val) };
  },

  // 用保存的 Cookie / Token 重放指定平台的一次请求（供高级用户对接网页端内部接口）
  'tools.request': async (args = {}) => {
    await ensureCredentialVault();
    const id = String(args.platform || '').trim();
    const known = PLATFORMS.find((p) => p.id === id);
    if (!known) throw new Error(`未知平台：${id}`);
    if (!SESSION_HOSTS[id] || !SESSION_HOSTS[id].length) throw new Error(`${known.name} 未配置网页登录态适配`);
    const url = String(args.url || '').trim();
    if (!isAllowedSessionUrl(url, known)) throw new Error('会话只会发送到该平台清单中的 HTTPS 主机');
    const parsed = parseSession(id);
    if (!parsed) throw new Error(`未为 ${known.name} 保存登录态，请先在内置浏览器登录后抓取`);

    const headers = {};
    const customHeaderNames = new Set(Object.keys(args.headers || {}).map(name => name.toLowerCase()));
    if (customHeaderNames.has('authorization') || customHeaderNames.has('cookie')) throw new Error('请求头不能覆盖由插件保护的平台凭据。');
    const suppliedHeaders = { ...(parsed.headers || {}), ...(args.headers || {}) };
    const forbiddenHeaders = new Set(['host', 'content-length', 'connection', 'transfer-encoding', 'proxy-authorization', 'cookie2']);
    for (const name of Object.keys(args.headers || {})) {
      const lower = name.toLowerCase();
      if (forbiddenHeaders.has(lower) || lower === 'authorization' || lower === 'cookie') throw new Error(`请求头不允许显式覆盖凭据或传输头：${name}`);
    }
    for (const [name, value] of Object.entries(suppliedHeaders)) {
      const lower = name.toLowerCase();
      if (!/^[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(name) || forbiddenHeaders.has(lower) ||
          typeof value !== 'string' || value.length > 8192 || /[\r\n]/.test(value)) {
        throw new Error(`请求头无效或不允许：${name}`);
      }
      setHeader(headers, name, value);
    }
    const authMode = String(args.authMode || 'cookie');
    if (!['cookie', 'bearer', 'token'].includes(authMode)) throw new Error('authMode 仅支持 cookie、bearer 或 token');
    const tokenVal = parsed.token || '';
    const cookieVal = parsed.cookie || '';
    if ((authMode === 'bearer' || authMode === 'token') && !tokenVal) throw new Error('Bearer/Token 认证需要登录态 JSON 中独立的 token 字段；不能使用整段 Cookie 代替');
    if (authMode === 'bearer') setHeader(headers, 'Authorization', `Bearer ${tokenVal}`);
    else if (authMode === 'token') setHeader(headers, 'Authorization', `Token ${tokenVal}`);
    else if (cookieVal) setHeader(headers, 'Cookie', cookieVal);
    if (authMode === 'cookie' && tokenVal) setHeader(headers, 'Authorization', `Bearer ${tokenVal}`);

    const method = String(args.method || 'GET').toUpperCase();
    if (method !== 'GET') throw new Error('登录态重放仅允许 GET 请求');
    const timeout = Math.min(Math.max(Number(args.timeout) || 20000, 1000), 30000);
    const r = await sessionHttpRequest(url, id, {
      method: 'GET',
      headers,
      timeout,
    });
    const sessionSecrets = [cookieVal, tokenVal, getSessionRaw(id), ...Object.values(parsed.headers || {})];
    return {
      ok: r.ok,
      status: r.status,
      json: r.json ? sanitizeProviderResponse(r.json, 0, sessionSecrets) : undefined,
      text: r.json ? undefined : redactCredentialText(r.text, sessionSecrets).slice(0, 4000),
    };
  },

  'ui.generate': async (args = {}) => handlers['tools.generate'](args),
  'ui.poll': async (args = {}) => handlers['tools.poll']({ ...args, waitSeconds: 0 }),
};

/* ------------------------------------------------------------------ *
 * NDJSON 协议
 * ------------------------------------------------------------------ */
function send(obj) {
  process.stdout.write(JSON.stringify(obj) + '\n');
}

/* ------------------------------------------------------------------ *
 * 宿主 API 调用（进程侧）
 *
 * 进程与宿主共用一条 NDJSON 通道：发 host.* 请求带自增 id，
 * 宿主回同 id 的 result/error。页面那套 window.aicode 在进程里不存在，
 * 必须走这里。
 * ------------------------------------------------------------------ */
let hostCallSeq = 100000;
const hostPending = new Map();

function hostCall(method, params, timeoutMs = 60000) {
  return new Promise((resolve, reject) => {
    const id = hostCallSeq++;
    const timer = setTimeout(() => {
      if (hostPending.has(id)) {
        hostPending.delete(id);
        reject(new Error(`host call timeout: ${method}`));
      }
    }, timeoutMs);
    hostPending.set(id, {
      resolve: (v) => { clearTimeout(timer); resolve(v); },
      reject: (e) => { clearTimeout(timer); reject(e); },
    });
    send({ jsonrpc: '2.0', id, method, params: params || {} });
  });
}

/** 处理宿主回来的响应（有 id、无 method）。 */
function handleHostResponse(msg) {
  const entry = hostPending.get(msg.id);
  if (!entry) return;
  hostPending.delete(msg.id);
  if (msg.error) {
    const err = new Error(msg.error.message || 'host error');
    err.code = msg.error.code || 'HOST_ERROR';
    entry.reject(err);
  } else {
    entry.resolve(msg.result === undefined ? null : msg.result);
  }
}

function handle(id, method, params) {
  if (method !== 'tool.invoke' && method !== 'hook.invoke' && method !== 'ui.invoke') {
    send({ jsonrpc: '2.0', id, error: { code: 'METHOD_UNKNOWN', message: method } });
    return;
  }
  const key = params.handler;
  if (typeof key !== 'string') {
    send({jsonrpc: '2.0', id, error: {code: 'HANDLER_NOT_FOUND', message: 'missing handler'}});
    return;
  }
  const allowedHandler = key.startsWith('jingju.')
    ? (method === 'ui.invoke' || (method === 'tool.invoke' && key.startsWith('jingju.tools.')))
    : method === 'ui.invoke' || (method === 'hook.invoke' && key.startsWith('hooks.')) ||
      (method === 'tool.invoke' && key.startsWith('tools.'));
  const fn = allowedHandler ? handlers[key] : null;
  if (!fn) {
    send({ jsonrpc: '2.0', id, error: { code: 'HANDLER_NOT_FOUND', message: key } });
    return;
  }
  Promise.resolve()
    .then(() => fn(params.args || {}))
    .then((result) => send({ jsonrpc: '2.0', id, result: result === undefined ? null : result }))
    .catch((err) =>
      send({
        jsonrpc: '2.0',
        id,
        error: { code: 'PLUGIN_ERROR', message: String((err && err.message) || err) },
      }),
    );
}

if (require.main === module) {
  readline.createInterface({ input: process.stdin }).on('line', (line) => {
    if (!line.trim()) return;
    let msg;
    try { msg = JSON.parse(line); } catch { return; }
    if (msg.id !== undefined && !msg.method) {
      handleHostResponse(msg);
      return;
    }
    if (msg.method && msg.id !== undefined) handle(msg.id, msg.method, msg.params || {});
  });
  process.on('SIGTERM', () => process.exit(0));
  process.on('SIGINT', () => process.exit(0));
  ensureSettings();
} else {
  module.exports = {
    PLATFORMS,
    handlers,
    pollPlatform,
    pollingAdapterFor,
    ensureCredentialVault,
    saveCredentialVault,
    resetCredentialCache() { credentialVault = null; credentialVaultPromise = null; credentialWriteQueue = Promise.resolve(); },
    resolvePublicHttpsUrl,
    validatePublicHttpsUrl,
    sessionHttpRequest,
    buildMinimaxRequest,
    buildViduRequest,
    buildRunninghubRequest,
    isAllowedSessionUrl,
    setHeader,
    sanitizeProviderResponse,
    redactCredentialText,
    isPublicAddress,
    SESSION_HOSTS,
    MAX_JSON_BYTES,
    MAX_VIDEO_BYTES,
    saveVideoResponse,
    minimaxRegion,
    viduRegion,
    resolveMinimaxModel,
    buildZhipuRequest,
    buildDoubaoRequest,
    buildWanxRequest,
    doubaoModel,
    wanxModel,
    wanxRegion,
    wanxWorkspaceId,
    normalizeAgnesTask,
    copyLegacyJingjuData,
    saveTask,
    platformView,
    validateTaskId,
  };
}
