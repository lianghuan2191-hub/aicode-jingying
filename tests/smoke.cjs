'use strict';

const assert = require('node:assert/strict');
const { createProductionJob, resumeProductionJob, markProductionStep, productionPercent } = require('../src/production.js');
const {
  PRESETS,
  safeProviderConfig,
  modelListPaths,
  fetchModelListPayload,
  normalizeBaseUrl,
  normalizeApiKey,
  applySelectedMediaModel,
  fetchMediaModels,
  saveMediaSelection,
  joinUrl,
  httpJson,
  generate,
  prepareStory,
  prepareStoryRepair,
  validateStoryResponse,
  normalizeStory,
  normalizePack,
  parseJson,
  modelPrompt,
  getMediaConfig,
  saveMediaConfig,
  saveMediaProfile,
  getTextModelSelection,
  saveTextModelSelection,
  readImageAsset,
  imagePayload,
  videoPayload,
  generateImage,
  generateVideo,
  videoStatus,
  testMediaProvider
} = require('../src/main.cjs');

const novel = '雨夜里，沈岚在旧车站捡到一枚会发光的铜铃。她刚握住铜铃，广播里便传来三年前已经失踪的哥哥的声音，叫她不要回头。远处的站牌在风里摇晃，积水倒映出一个不该出现的人影。沈岚握紧铜铃，决定沿着废弃铁轨寻找声音的来源。';
const modelPack = {
  title: '铜铃巷', episodeTitle: '第一集·不要回头', episodePurpose: '让沈岚发现哥哥仍可能活着。',
  hook: '失踪哥哥的声音从空车站广播里传来。', synopsis: '沈岚在雨夜捡到铜铃。', endingHook: '站台尽头出现一个和哥哥一样的人。',
  characters: [{ name: '沈岚', appearance: '短发，深色雨衣。', styleAnchor: '深色雨衣固定。', voiceAnchor: '清冷女声。' }],
  scenes: [{ name: '旧车站', visualAnchor: '锈蚀站牌、积水月台。' }],
  items: [{ name: '铜铃', purpose: '触发广播', visualAnchor: '青铜发光。' }],
  shots: Array.from({ length: 8 }, (_, index) => ({
    duration: 5, scene: '旧车站', shotSize: index === 0 ? '全景' : '中景', action: `沈岚完成第${index + 1}个动作。`,
    dialogue: index === 3 ? [{ speaker: '沈岚', text: '哥？是你吗？', emotion: '惊疑' }] : [], voicePrompt: '清冷女声，语速偏慢。',
    camera: '缓慢推进，画面稳定。', sound: '雨声与广播声。', imagePrompt: '动态漫画画面。', videoPrompt: '抬头看向广播，镜头缓慢推进。', characters: ['沈岚']
  }))
};

assert.deepEqual(parseJson('```json\n{"ok":true}\n```'), { ok: true });
assert.match(modelPrompt({ novel, style: '动态漫画', ratio: '9:16', targetSeconds: 60, scope: 'opening', title: '' }), /旧车站/);
const normalized = normalizePack(modelPack, { title: '铜铃巷', style: '动态漫画', ratio: '9:16', targetSeconds: 60 });
assert.equal(normalized.shots.length, 8);
assert.equal(normalized.items[0].name, '铜铃');
assert.equal(normalized.characters[0].id, 'character-1');
assert.equal(normalized.scenes[0].id, 'scene-1');
assert.equal(normalized.items[0].id, 'item-1');
assert.equal(normalized.visualBible.locked, false);
assert.equal(normalized.shots[0].referenceAssetIds.length, 0);
assert.equal(PRESETS.seedream.imageModel, 'doubao-seedream-5-5-261028');
assert.equal(PRESETS.seedream.videoModel, 'doubao-seedance-2-6-261215');
assert.equal(PRESETS.openai.imageModel, '');
const seedreamPayload = imagePayload(safeProviderConfig({ providerId: 'seedream' }), { prompt: '雨夜车站', size: '2K' });
assert.equal(seedreamPayload.response_format, 'url');
const seedancePayload = videoPayload(safeProviderConfig({ providerId: 'seedream' }), { prompt: '雨夜镜头', seconds: 5, referenceImages: ['https://example.test/frame.jpg'] });
assert.equal(seedancePayload.content[1].type, 'image_url');
assert.equal(seedancePayload.content[1].role, 'first_frame');
assert.equal(seedancePayload.ratio, 'adaptive');
assert.throws(() => videoPayload(safeProviderConfig({ providerId: 'seedream' }), { prompt: '超长镜头', seconds: 33 }), { code: 'MEDIA_DURATION_INVALID' });
assert.throws(() => videoPayload(safeProviderConfig({ providerId: 'openai', videoModel: 'gpt-image-only' }), { prompt: 'OpenAI 图片档案不能创建视频', seconds: 5 }), { code: 'MEDIA_CAPABILITY_UNAVAILABLE' });
const job = createProductionJob(normalized, '铜铃巷', 'private-b', prefix => prefix + '-1', 100);
let failedJob = markProductionStep(job, 0, 'image', 'running');
failedJob = markProductionStep(failedJob, 0, 'image', 'done');
failedJob = markProductionStep(failedJob, 0, 'video', 'running');
failedJob = markProductionStep(failedJob, 0, 'video', 'failed', 'temporary video failure');
assert.equal(failedJob.status, 'paused');
assert.equal(failedJob.completed, 1);
assert.equal(productionPercent(failedJob), 6);
const resumedJob = resumeProductionJob(failedJob, 'private-b');
assert.equal(resumedJob.shots[0].image, 'done');
assert.equal(resumedJob.shots[0].video, 'pending');
assert.equal(resumedJob.status, 'running');
const doneJob = markProductionStep(resumedJob, 0, 'video', 'done');
assert.equal(doneJob.completed, 2);
const snapshotPack = { ...normalized, visualBible: { locked: true, imageSelection: { profileId: 'private-b', model: 'image-b' }, stylePrompt: '固定赛璐璐风格' }, shots: normalized.shots.map(shot => ({ ...shot, referenceAssetIds: ['character-1'], referenceImages: ['https://example.test/character.png'] })) };
const snapshotJob = createProductionJob(snapshotPack, '一致性测试', { image: { profileId: 'private-b', model: 'image-b' }, video: { profileId: 'private-b', model: 'video-b' } }, () => 'snapshot', 100);
assert.equal(snapshotJob.visualBible.locked, true);
assert.deepEqual(snapshotJob.shots[0].referenceAssetIds, ['character-1']);
assert.deepEqual(snapshotJob.shots[0].referenceImages, ['https://example.test/character.png']);
const partial = createProductionJob({ shots: [
  { shotNo: 1, imageAsset: { path: 'local' }, videoAsset: { status: 'queued' } },
  { shotNo: 2, videoAsset: { status: 'failed' } }
] }, '续跑', 'private-b', () => 'existing');
assert.equal(partial.completed, 2);
assert.equal(productionPercent(partial), 50);
assert.equal(partial.shots[1].video, 'pending');
assert.equal(markProductionStep(partial, 0, 'image', 'done').completed, 2);
const resumed = resumeProductionJob({ ...partial, completed: 0 }, 'default');
assert.equal(resumed.profileId, 'private-b');
assert.equal(resumed.completed, 2);
assert.equal(productionPercent(markProductionStep(markProductionStep(resumed, 1, 'image', 'done'), 1, 'video', 'done')), 100);

const calls = [];
const textState = { selection: null };
const textHost = async (method, params) => {
  calls.push({ method, params });
  if (method === 'host.model.listProviders') return { providers: [{ id: 'demo-provider' }] };
  if (method === 'host.model.listModels') return { models: [{ id: 'demo-chat', displayName: 'Demo Chat' }] };
  if (method === 'host.fs.read' && params.path === 'data://text-model.json') return { content: JSON.stringify(textState.selection || { providerId: 'demo-provider', model: 'demo-chat' }) };
  if (method === 'host.fs.write' && params.path === 'data://text-model.json') { textState.selection = JSON.parse(params.content); return { ok: true }; }
  if (method === 'host.model.create') return { handle: { id: 'handle-1' } };
  if (method === 'host.model.start') return { streamId: 'stream-1' };
  if (method === 'host.model.read') return { done: true, status: 'success', final: { content: JSON.stringify(modelPack) } };
  if (method === 'host.model.close') return { ok: true };
  throw new Error('unexpected text host method: ' + method);
};

const mediaState = { config: null, secret: 'test-key', secrets: {}, profiles: [], files: [], directories: [] };
const mediaHost = async (method, params) => {
  if (method === 'host.fs.read' && params.path === 'data://media-profiles.json') return { content: JSON.stringify(mediaState.profiles) };
  if (method === 'host.fs.read') return { content: mediaState.config ? JSON.stringify(mediaState.config) : '{}' };
  if (method === 'host.fs.write') { if (params.path === 'data://media-config.json') mediaState.config = JSON.parse(params.content); else if (params.path === 'data://media-profiles.json') mediaState.profiles = JSON.parse(params.content); else mediaState.files.push({ path: params.path, content: params.content }); return { ok: true }; }
  if (method === 'host.fs.mkdir') { mediaState.directories.push(params.path); return { ok: true }; }
  if (method === 'host.secrets.get') return { value: params.key === 'lianghuan2191-hub.jingying.media.apiKey' && !mediaState.secrets[params.key] ? mediaState.secret : mediaState.secrets[params.key] || '' };
  if (method === 'host.secrets.set') { mediaState.secrets[params.key] = params.value; return { ok: true }; }
  if (method === 'host.secrets.delete') { delete mediaState.secrets[params.key]; mediaState.secret = ''; return { ok: true }; }
  if (method === 'host.http.request') {
    if (params.method === 'GET' && params.url.includes('task-1')) return { status: 200, body: JSON.stringify({ id: 'task-1', status: 'succeeded', content: { video_url: 'https://example.test/video.mp4' } }) };
    if (params.method === 'GET' && params.url.endsWith('/models')) return { status: 200, body: JSON.stringify({ data: [{ id: 'agnes-image-2.5-flash' }, { id: 'agnes-video-2.5-flash' }] }) };
    if (params.method === 'GET') return { status: 200, body: '{}' };
    if (params.url.includes('/images')) return { status: 200, body: JSON.stringify({ data: [{ b64_json: Buffer.alloc(1400000, 7).toString('base64') }] }) };
    if (mediaState.failNextVideo) { mediaState.failNextVideo = false; return { status: 500, body: JSON.stringify({ error: { message: 'simulated temporary failure' } }) }; }
    return { status: 200, body: JSON.stringify({ id: 'task-1', status: 'queued' }) };
  }
  throw new Error('unexpected media host method: ' + method);
};

(async () => {
  let longReads = 0;
  let longHandleClosed = false;
  const longOutput = JSON.stringify(modelPack);
  const longStreamHost = async (method, params) => {
    if (method === 'host.fs.read') return { content: JSON.stringify({ providerId: 'demo-provider', model: 'demo-chat' }) };
    if (method === 'host.model.listProviders') return { providers: [{ id: 'demo-provider' }] };
    if (method === 'host.model.listModels') return { models: ['demo-chat'] };
    if (method === 'host.model.create') return { handle: { id: 'long-handle' } };
    if (method === 'host.model.start') return { streamId: 'long-stream' };
    if (method === 'host.model.read') {
      assert.equal(params.waitMs, 20000);
      assert.equal(params.maxEvents, 128);
      longReads += 1;
      if (longReads <= 95) return { cursor: longReads, events: [], done: false };
      return { cursor: longReads, events: [{ type: 'text', text: longOutput }], done: true, status: 'success', final: {} };
    }
    if (method === 'host.model.close') { longHandleClosed = true; return { ok: true }; }
    throw new Error('unexpected long stream host method: ' + method);
  };
  const longStreamResult = await generate({ novel, title: '铜铃巷', style: '动态漫画', ratio: '9:16', targetSeconds: 60, scope: 'opening', textProviderId: 'demo-provider', textModel: 'demo-chat' }, longStreamHost);
  assert.equal(longStreamResult.episodeTitle, modelPack.episodeTitle);
  assert.equal(longReads, 96);
  assert.equal(longHandleClosed, true);
  const preparedStory = await prepareStory({ novel, textProviderId: 'demo-provider', textModel: 'demo-chat' }, textHost);
  assert.equal(preparedStory.providerId, 'demo-provider');
  assert.match(preparedStory.promptPrefix, /JSON 结构/);
  const repairRequest = prepareStoryRepair({ text: '{bad json}' });
  assert.match(repairRequest.prompt, /严格 JSON/);
  assert.equal(normalizeStory({ text: JSON.stringify(modelPack), title: '铜铃巷', style: '动态漫画', ratio: '9:16', targetSeconds: 60 }).episodeTitle, modelPack.episodeTitle);
  assert.deepEqual(validateStoryResponse({ text: '{malformed' }), { repairNeeded: true });
  const result = await generate({ novel, title: '铜铃巷', style: '动态漫画', ratio: '9:16', targetSeconds: 60, scope: 'opening' }, textHost);
  assert.equal(result.title, '铜铃巷');
  assert.ok(calls.some(call => call.method === 'host.model.start'));
  assert.ok(calls.some(call => call.method === 'host.model.close'));
  const modelCreate = calls.find(call => call.method === 'host.model.create');
  assert.equal(modelCreate.params.providerId, 'demo-provider');
  assert.equal(modelCreate.params.model, 'demo-chat');
  const selection = await saveTextModelSelection({ providerId: 'demo-provider', model: 'demo-chat' }, textHost);
  assert.equal(selection.model, 'demo-chat');
  assert.equal((await getTextModelSelection(textHost)).providerId, 'demo-provider');

  assert.equal(safeProviderConfig({ providerId: 'custom', baseUrl: 'custom.example/v1' }).baseUrl, 'https://custom.example/v1');
  assert.equal(safeProviderConfig({ providerId: 'custom', baseUrl: 'https://custom.example/v1/images/generations' }).baseUrl, 'https://custom.example/v1');
  assert.equal(normalizeBaseUrl('//custom.example/v1', '', true), 'https://custom.example/v1');
  assert.equal(normalizeBaseUrl('custom.example/v1/models', '', true), 'https://custom.example/v1');
  assert.equal(normalizeApiKey('Bearer sk-test'), 'sk-test');
  assert.equal(normalizeApiKey('Authorization: Bearer sk-test'), 'sk-test');
  assert.deepEqual(modelListPaths(safeProviderConfig({ providerId: 'custom', baseUrl: 'api.example.com' })), ['models', 'v1/models']);
  assert.deepEqual(modelListPaths(safeProviderConfig({ providerId: 'custom', baseUrl: 'api.example.com/v1' })), ['models']);
  let modelRouteCalls = [];
  const fallbackConfig = safeProviderConfig({ providerId: 'custom', baseUrl: 'api.example.com' });
  fallbackConfig.profileId = 'fallback-test';
  fallbackConfig.apiKeySet = true;
  fallbackConfig.keyOrigin = fallbackConfig.baseOrigin;
  const fallbackPayload = await fetchModelListPayload(fallbackConfig, async (method, params) => {
    if (method === 'host.secrets.get') return { value: params.key.endsWith('.origin') ? 'https://api.example.com' : 'test-key' };
    modelRouteCalls.push(params.url);
    return params.url === 'https://api.example.com/models' ? { status: 404, body: '{}' } : { status: 200, body: '{"data":[{"id":"image-test"}]}' };
  });
  assert.equal(fallbackPayload.data[0].id, 'image-test');
  assert.deepEqual(modelRouteCalls, ['https://api.example.com/models', 'https://api.example.com/v1/models']);
  assert.equal(fallbackConfig.baseUrl, 'https://api.example.com/v1');
  assert.equal(fallbackConfig.modelsPath, 'models');
  assert.equal(normalizeBaseUrl('http://api.example.com/v1', '', true), 'https://api.example.com/v1');
  assert.throws(() => safeProviderConfig({ providerId: 'custom' }), /填写供应商 Base URL/);
  assert.throws(() => safeProviderConfig({ providerId: 'seedream', baseUrl: 'https://ark.example/v1', imagePath: 'https://evil.example/steal' }), { code: 'PARAM_INVALID' });
  assert.throws(() => joinUrl(PRESETS.seedream.baseUrl, 'https://evil.example/steal'), { code: 'MEDIA_ORIGIN_MISMATCH' });
  let requestedTimeout;
  const timeoutResult = await httpJson(async (method, params) => { requestedTimeout = params.timeout; return { status: 200, body: '{}' }; }, 'https://ark.example/v1/task', 'GET', {}, undefined, 90);
  assert.equal(requestedTimeout, 60);
  assert.deepEqual(timeoutResult, {});
  await assert.rejects(() => httpJson(async () => ({ status: 200, body: '{}', truncated: true }), 'https://ark.example/v1/task', 'GET', {}, undefined, 45), { code: 'MEDIA_RESPONSE_TRUNCATED' });
  const media = await getMediaConfig(mediaHost);
  assert.equal(media.config.providerId, 'seedream');
  assert.ok(media.presets.length >= 5);
  assert.equal(media.presets.find(item => item.id === 'agnes').modelsPath, 'models');
  const agnesConfig = safeProviderConfig({ providerId: 'agnes', baseUrl: 'https://api.agnes-ai.cn/v1', imageModel: 'agnes-image-2.5-flash', videoModel: 'agnes-video-2.5-flash' });
  assert.equal(agnesConfig.providerId, 'agnes');
  const agnesImagePayload = imagePayload(agnesConfig, { prompt: 'Agnes image' });
  assert.deepEqual(agnesImagePayload.extra_body, { response_format: 'url' });
  assert.throws(() => videoPayload({ ...agnesConfig, providerId: 'agnes' }, { prompt: 'Agnes short', seconds: 3 }), { code: 'MEDIA_DURATION_INVALID' });
  assert.deepEqual(videoPayload({ ...agnesConfig, providerId: 'agnes' }, { prompt: 'Agnes video', seconds: 5 }), { model: 'agnes-video-2.5-flash', mode: 'text', prompt: 'Agnes video', seconds: 5, size: '720P' });
  assert.deepEqual(videoPayload({ ...agnesConfig, providerId: 'agnes' }, { prompt: 'Agnes keyframe', seconds: 5, referenceImages: ['https://img.example/first.png', 'https://img.example/last.png'] }), { model: 'agnes-video-2.5-flash', mode: 'keyframe', prompt: 'Agnes keyframe', seconds: 5, size: '720P', first_frame: 'https://img.example/first.png', last_frame: 'https://img.example/last.png' });
  await saveMediaConfig({ providerId: 'seedream', apiKey: 'test-key', baseUrl: PRESETS.seedream.baseUrl }, mediaHost);
  assert.equal(mediaState.secrets['lianghuan2191-hub.jingying.media.apiKeyOrigin'], new URL(PRESETS.seedream.baseUrl).origin);
  const missingSecretHost = async method => method === 'host.secrets.get' ? { value: '' } : method === 'host.http.request' ? { status: 200, body: '{}' } : { ok: true };
  assert.equal((await getMediaConfig(missingSecretHost)).config.apiKeySet, false);
  const selectedCustomModel = applySelectedMediaModel({ providerId: 'custom', imageModel: 'image-a' }, 'image', 'image-b');
  assert.equal(selectedCustomModel.imageModel, 'image-b');
  const modelsHost = async (method, params) => {
    if (method === 'host.secrets.get') return { value: params.key.endsWith('apiKeyOrigin') ? 'https://custom.example' : 'test-key' };
    if (method === 'host.fs.read' && params.path === 'data://media-config.json') return { content: JSON.stringify(safeProviderConfig({ providerId: 'custom', baseUrl: 'https://custom.example/v1', imageModel: 'image-one', videoModel: 'video-one' })) };
    if (method === 'host.fs.read' && params.path === 'data://media-profiles.json') return { content: '[]' };
    if (method === 'host.fs.read' && params.path === 'data://media-selection.json') return { content: '{}' };
    if (method === 'host.http.request') return { status: 200, body: JSON.stringify({ data: [{ id: 'image-new' }, { id: 'video-new' }, { id: 'text-only' }] }) };
    if (method === 'host.fs.write') return { ok: true };
    throw new Error('unexpected models host method: ' + method);
  };
  const fetchedImages = await fetchMediaModels({ profileId: 'default', kind: 'image' }, modelsHost);
  assert.deepEqual(fetchedImages.models, ['image-new']);
  const fetchedVideos = await fetchMediaModels({ profileId: 'default', kind: 'video' }, modelsHost);
  assert.deepEqual(fetchedVideos.models, ['video-new']);

  const tested = await testMediaProvider({ ...PRESETS.seedream }, mediaHost);
  assert.equal(tested.ok, true);
  const image = await generateImage({ prompt: '一只鲸鱼', size: '1024x1024' }, mediaHost);
  assert.equal(image.asset.type, 'image');
  assert.equal(image.asset.storage, 'chunked-base64');
  assert.equal(image.asset.chunks, 4);
  const malformedImageUrlHost = async (method, params) => method === 'host.http.request' && params.method === 'POST' ? { status: 200, body: JSON.stringify({ data: [{ url: 'file:///private/image.png' }] }) } : mediaHost(method, params);
  await assert.rejects(() => generateImage({ prompt: '拒绝本地图片 URL' }, malformedImageUrlHost), { code: 'MEDIA_PROVIDER_ERROR' });
  const deniedProviderHost = async (method, params) => method === 'host.http.request' ? { status: 403, body: JSON.stringify({ message: 'permission denied' }) } : mediaHost(method, params);
  await assert.rejects(() => generateImage({ prompt: '无权限模型' }, deniedProviderHost), { code: 'MEDIA_PROVIDER_AUTH_FAILED', status: 403 });
  const rateLimitedHost = async (method, params) => method === 'host.http.request' ? { status: 429, body: JSON.stringify({ message: 'busy' }) } : mediaHost(method, params);
  await assert.rejects(() => fetchModelListPayload({ ...safeProviderConfig({ providerId: 'seedream' }), profileId: 'default' }, rateLimitedHost), { code: 'MEDIA_PROVIDER_RATE_LIMITED', status: 429 });
  assert.ok(mediaState.directories.includes('data://assets'));
  assert.ok(mediaState.files.some(file => file.path.endsWith('.meta.json')));
  const restored = await readImageAsset({ path: image.asset.path }, async (method, params) => {
    if (method === 'host.fs.read') { const file = mediaState.files.find(item => item.path === params.path); return { content: file?.content || '' }; }
    throw new Error('unexpected asset method');
  });
  assert.equal(restored.chunks, 4);
  assert.equal(Buffer.from(restored.base64, 'base64').length, 1400000);
  let partialWrites = 0; const cleanedPartialPaths = [];
  const partialWriteHost = async (method, params) => {
    if (method === 'host.fs.read') return { content: JSON.stringify(safeProviderConfig({ providerId: 'seedream' })) };
    if (method === 'host.secrets.get') return { value: params.key.endsWith('apiKeyOrigin') ? new URL(PRESETS.seedream.baseUrl).origin : 'test-key' };
    if (method === 'host.fs.mkdir') return { ok: true };
    if (method === 'host.http.request') return { status: 200, body: JSON.stringify({ data: [{ b64_json: Buffer.alloc(700000, 3).toString('base64') }] }) };
    if (method === 'host.fs.write') { partialWrites += 1; if (partialWrites === 2) throw new Error('simulated partial file failure'); return { ok: true }; }
    if (method === 'host.fs.delete') { cleanedPartialPaths.push(params.path); return { ok: true }; }
    return mediaHost(method, params);
  };
  await assert.rejects(() => generateImage({ prompt: '半写入图片清理' }, partialWriteHost), { code: 'IMAGE_STORAGE_LIMIT' });
  assert.equal(cleanedPartialPaths.length, 2);
  assert.match(cleanedPartialPaths[0], /^data:\/\/assets\/.+\.part0000$/);
  assert.match(cleanedPartialPaths[1], /^data:\/\/assets\/.+\.meta\.json$/);
  const seedreamPayloadConfig = { ...PRESETS.seedream, providerId: 'seedream' };
  const customPayloadConfig = { ...PRESETS.custom, providerId: 'custom' };
  assert.throws(() => videoPayload(seedreamPayloadConfig, { prompt: '过短', seconds: 3 }), { code: 'MEDIA_DURATION_INVALID' });
  assert.equal(videoPayload(seedreamPayloadConfig, { prompt: '四秒', seconds: 4 }).duration, 4);
  assert.equal(videoPayload(customPayloadConfig, { prompt: '两秒', seconds: 2 }).duration, 2);
  const videoSchema = JSON.parse(require('node:fs').readFileSync(require('node:path').join(__dirname, '..', 'schemas', 'generate-video.input.json'), 'utf8'));
  assert.equal(videoSchema.properties.seconds.minimum, 2);
  assert.equal(videoSchema.properties.referenceImages.maxItems, 4);
  const video = await generateVideo({ prompt: '鲸鱼跃出海面', seconds: 5 }, mediaHost);
  assert.equal(video.task.taskId, 'task-1');
  const status = await videoStatus({ taskId: 'task-1' }, mediaHost);
  assert.equal(status.status, 'succeeded');
  assert.match(status.url, /video\.mp4/);
  const videoHost = body => async (method, params) => method === 'host.http.request' ? { status: 200, body: JSON.stringify(body) } : mediaHost(method, params);
  const url = 'https://example.test/instant.mp4';
  for (const body of [{ url }, { result: { content: { video_url: url } } }, { data: { content: { video_url: url } } }]) {
    const immediate = await generateVideo({ prompt: '即时视频' }, videoHost(body));
    assert.deepEqual(immediate.task, { status: 'succeeded', taskId: '', url });
  }
  const running = await videoStatus({ taskId: 'task-2' }, videoHost({ data: { status: 'running' } }));
  assert.equal(running.taskId, 'task-2');
  assert.equal(running.status, 'running');
  mediaState.profiles.push({ id: 'agnes-ai-cn', name: 'Agnes AI', config: safeProviderConfig({ providerId: 'agnes', baseUrl: 'https://api.agnes-ai.cn/v1', videoModel: 'agnes-video-2.5-flash' }) });
  mediaState.secrets['lianghuan2191-hub.jingying.media.profile.agnes-ai-cn'] = 'agnes-test-key';
  mediaState.secrets['lianghuan2191-hub.jingying.media.profile.agnes-ai-cn.origin'] = 'https://api.agnes-ai.cn';
  const agnesComplete = await videoStatus({ taskId: 'agnes-task', profileId: 'agnes-ai-cn' }, videoHost({ id: 'agnes-task', status: 'completed', metadata: { url: 'https://example.test/agnes.mp4' } }));
  assert.equal(agnesComplete.status, 'succeeded');
  assert.equal(agnesComplete.url, 'https://example.test/agnes.mp4');
  const completed = await videoStatus({ taskId: 'task-2' }, videoHost({ result: { status: 'completed', content: { video_url: url } } }));
  assert.equal(completed.taskId, 'task-2');
  assert.equal(completed.status, 'succeeded');
  assert.equal(completed.url, url);
  for (const body of [{ status: 'unsuccessful' }, { status: 'failed', data: { url } }, { result: { status: 'cancelled', content: { video_url: url } } }]) {
    const failed = await videoStatus({ taskId: 'task-2' }, videoHost(body));
    assert.equal(failed.taskId, 'task-2');
    assert.equal(failed.status, 'failed');
    assert.equal(failed.url, '');
    assert.equal(failed.urlExpiresInHours, null);
  }
  const rejected = await generateVideo({ prompt: '失败任务' }, videoHost({ id: 'task-3', status: 'failed', url }));
  assert.deepEqual(rejected.task, { status: 'failed', taskId: 'task-3' });
  for (const body of [{ status: 'queued' }, { status: 'failed', url }, { error: { message: '失败' }, url }, { url: {} }]) {
    await assert.rejects(() => generateVideo({ prompt: '没有有效结果' }, videoHost(body)), { code: 'MEDIA_PROVIDER_ERROR' });
  }
  await assert.rejects(() => videoStatus({ taskId: 'task-2' }, videoHost({})), { code: 'MEDIA_PROVIDER_ERROR' });

  // 画幅字段自动适配：智谱系要求具体宽×高，其他平台沿用档位；上游拒尺寸时按候选链回退
  mediaState.profiles.push({ id: 'zp-axis', name: '画幅', config: safeProviderConfig({ providerId: 'custom', baseUrl: 'https://aiapi-pro.com/v1', videoCreatePath: 'video/generations', videoStatusPath: 'video/generations/{id}', videoModel: 'cogvideox-flash' }) });
  mediaState.secrets['jy.m.zp-axis'] = 'zp-key';
  mediaState.secrets['jy.m.zp-axis.origin'] = 'https://aiapi-pro.com';
  const recordVideoHost = respond => {
    const sent = [];
    const host = async (method, params) => {
      if (method === 'host.http.request') {
        const body = params.body ? JSON.parse(params.body) : null;
        if (params.method === 'POST' && body) {
          sent.push(body);
          const custom = respond ? respond(body, sent.length) : null;
          if (custom) return custom;
        }
        return { status: 200, body: JSON.stringify({ id: 'task-9', status: 'queued' }) };
      }
      return mediaHost(method, params);
    };
    return { sent, host };
  };
  const axis = recordVideoHost();
  await generateVideo({ profileId: 'zp-axis', prompt: '自动画幅' }, axis.host);
  assert.equal(axis.sent[0].size, '1280x720');
  const explicitAxis = recordVideoHost();
  await generateVideo({ profileId: 'zp-axis', prompt: '显式画幅', size: '1920x1080' }, explicitAxis.host);
  assert.equal(explicitAxis.sent.length, 1);
  assert.equal(explicitAxis.sent[0].size, '1920x1080');
  const fallbackAxis = recordVideoHost((body, index) => index === 1 ? { status: 400, body: JSON.stringify({ error: { message: '[ZhiPu (智谱)] 不支持当前size值' } }) } : null);
  await generateVideo({ profileId: 'zp-axis', prompt: '尺寸回退' }, fallbackAxis.host);
  assert.deepEqual(fallbackAxis.sent.map(item => item.size), ['1280x720', '1920x1080']);
  const rejectHost = recordVideoHost(() => ({ status: 400, body: JSON.stringify({ error: { message: '提示词违规' } }) }));
  await assert.rejects(() => generateVideo({ profileId: 'zp-axis', prompt: '非尺寸错误' }, rejectHost.host), { code: 'MEDIA_PROVIDER_ERROR' });
  assert.equal(rejectHost.sent.length, 1);

  const profile = { providerId: 'seedream', id: 'private-b', name: '私人 B', apiKey: 'profile-b-key' };
  const writes = [];
  const profileHost = (read, exists) => async (method, params) => {
    if (method === 'host.fs.read' && params.path === 'data://media-profiles.json') return read();
    if (method === 'host.fs.stat') return { exists };
    if (method === 'host.fs.write' || method === 'host.secrets.set') writes.push(method);
    return mediaHost(method, params);
  };
  const unreadable = () => { throw new Error('read failed'); };
  await assert.rejects(() => saveMediaProfile({ ...profile, id: ' default ' }, profileHost(unreadable, false)), { code: 'PARAM_INVALID' });
  for (const exists of [true, undefined]) {
    await assert.rejects(() => saveMediaProfile(profile, profileHost(unreadable, exists)), { code: 'MEDIA_PROFILE_READ_FAILED' });
  }
  for (const content of ['', '{', '{}', '[null]', '[{"id":"bad","name":"错误"}]']) {
    await assert.rejects(() => saveMediaProfile(profile, profileHost(() => ({ content }), true)), { code: 'MEDIA_PROFILE_INVALID' });
  }
  await assert.rejects(() => saveMediaProfile(profile, profileHost(() => ({ content: '[]', truncated: true }), true)), { code: 'MEDIA_PROFILE_INVALID' });
  assert.deepEqual(writes, []);
  const saved = await saveMediaProfile({ ...profile, apiKey: 'Bearer profile-b-key' }, profileHost(unreadable, false));
  assert.equal(saved.apiKeySet, true);
  assert.equal(mediaState.secrets['jy.m.private-b'], 'profile-b-key');
  assert.equal(saved.config.apiKeySet, true);
  assert.equal(saved.config.keyOrigin, new URL(PRESETS.seedream.baseUrl).origin);
  assert.equal(JSON.stringify(mediaState.profiles).includes(profile.apiKey), false);
  const noKey = await saveMediaProfile({ providerId: 'custom', id: 'private-c', name: '私人 C', baseUrl: 'custom.example/v1' }, mediaHost);
  assert.equal(noKey.apiKeySet, false);
  assert.equal(noKey.config.keyOrigin, '');
  const changed = await saveMediaProfile({ ...profile, apiKey: '', baseUrl: 'https://other.example/v1' }, mediaHost);
  assert.equal(changed.apiKeySet, false);
  assert.equal(changed.config.apiKeySet, false);
  assert.equal(changed.config.keyOrigin, saved.config.keyOrigin);
  const restoredProfile = await saveMediaProfile({ ...profile, apiKey: '' }, mediaHost);
  assert.equal(restoredProfile.apiKeySet, true);
  assert.deepEqual(mediaState.profiles.map(item => item.id).sort(), ['private-b', 'private-c']);
  const profileRead = await getMediaConfig(mediaHost);
  assert.equal(profileRead.profiles.find(item => item.id === 'private-b').config.apiKeySet, true);
  assert.equal(profileRead.profiles.find(item => item.id === 'private-b').config.profileId, 'private-b');
  const mediaSelection = await saveMediaSelection({ kind: 'image', profileId: 'private-b', model: 'image-b' }, mediaHost);
  assert.equal(mediaSelection.selection.image.profileId, 'private-b');
  mediaState.config = null;
  const profileImage = await generateImage({ profileId: 'private-b', prompt: '私人档案图片' }, mediaHost);
  assert.equal(profileImage.provider, 'seedream');
  mediaState.failNextVideo = true;
  await assert.rejects(() => generateVideo({ profileId: 'private-b', prompt: '失败模拟' }, mediaHost), /simulated temporary failure/);
  const resumedVideo = await generateVideo({ profileId: 'private-b', prompt: '断点恢复' }, mediaHost);
  assert.equal(resumedVideo.task.taskId, 'task-1');
  assert.equal(mediaState.secrets['jy.m.private-b'], 'profile-b-key');
  mediaState.config = { ...safeProviderConfig({ providerId: 'seedream', baseUrl: 'https://other.example/v1' }) };
  const requestCount = calls.filter(call => call.method === 'host.http.request').length;
  await assert.rejects(() => generateImage({ prompt: '跨域请求' }, mediaHost), { code: 'MEDIA_ORIGIN_MISMATCH' });
  assert.equal(calls.filter(call => call.method === 'host.http.request').length, requestCount);
  console.log('smoke ok');
})().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
