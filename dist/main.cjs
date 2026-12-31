'use strict';

const fs = require('node:fs');
const path = require('node:path');
const readline = require('node:readline');

const ROOT = path.resolve(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(ROOT, 'plugin.json'), 'utf8'));
const MEDIA_CONFIG_PATH = 'data://media-config.json';
const MEDIA_SECRET_KEY = manifest.id + '.media.apiKey';
const MEDIA_SECRET_ORIGIN_KEY = manifest.id + '.media.apiKeyOrigin';
// AiCode 宿主只接受不超过 63 字符的密钥名，超限报 invalid secret key；档案 ID 最长 48 字符，
// 加上前缀与 .origin 后仍留有余量。
const PROFILE_SECRET_PREFIX = 'jy.m.';
const LEGACY_PROFILE_SECRET_PREFIX = manifest.id + '.media.profile.';
const PROFILE_ID_PATTERN = /^[A-Za-z0-9_-]{1,48}$/;
const MEDIA_PROFILES_PATH = 'data://media-profiles.json';
const MEDIA_SELECTION_PATH = 'data://media-selection.json';
const TEXT_MODEL_SELECTION_PATH = 'data://text-model.json';

const PRESETS = {
  seedream: {
    id: 'seedream',
    name: '豆包 / 火山方舟',
    kind: '官方 API Key',
    baseUrl: 'https://ark.cn-beijing.volces.com/api/v3',
    imagePath: '/images/generations',
    videoCreatePath: '/contents/generations/tasks',
    videoStatusPath: '/contents/generations/tasks/{id}',
    imageModel: 'doubao-seedream-5-5-261028',
    videoModel: 'doubao-seedance-2-6-261215',
    capabilities: ['文生图', '图生图', '文生视频', '图生视频'],
    consoleUrl: 'https://console.volcengine.com/ark/region:ark+cn-beijing/endpoint'
  },
  openai: {
    id: 'openai',
    name: 'OpenAI 图片',
    kind: '官方 API Key',
    baseUrl: 'https://api.openai.com/v1',
    imagePath: '/images/generations',
    videoCreatePath: '',
    videoStatusPath: '',
    imageModel: '',
    videoModel: '',
    capabilities: ['可配置兼容图片接口'],
    consoleUrl: 'https://platform.openai.com/api-keys'
  },
  muse: {
    id: 'muse',
    name: 'Muse 兼容接口（需核对文档）',
    kind: '用户确认的 API 配置',
    baseUrl: 'https://api.meta.ai/v1',
    imagePath: '/images/generations',
    videoCreatePath: '/videos',
    videoStatusPath: '/videos/{id}',
    imageModel: '',
    videoModel: '',
    capabilities: ['按账户实际 API 配置'],
    consoleUrl: 'https://dev.meta.ai/'
  },
  custom: {
    id: 'custom',
    name: '自定义兼容接口',
    kind: '用户配置',
    baseUrl: '',
    modelsPath: 'models',
    imagePath: 'images/generations',
    videoCreatePath: 'videos',
    videoStatusPath: 'videos/{id}',
    imageModel: '',
    videoModel: '',
    capabilities: ['自定义能力'],
    consoleUrl: ''
  },
  agnes: {
    id: 'agnes',
    name: 'Agnes AI',
    kind: 'Agnes API Key',
    baseUrl: 'https://api.agnes-ai.cn/v1',
    modelsPath: 'models',
    imagePath: 'images/generations',
    videoCreatePath: 'videos',
    videoStatusPath: 'videos/{id}',
    imageModel: 'agnes-image-2.5-flash',
    videoModel: 'agnes-video-2.5-flash',
    imageModels: ['agnes-image-2.1-flash', 'agnes-image-2.5-flash'],
    videoModels: ['agnes-video-2.5', 'agnes-video-2.5-flash'],
    capabilities: ['文生图', '文生视频', '首尾帧视频'],
    consoleUrl: 'https://api.agnes-ai.cn'
  }
};

function fail(message, code = 'PARAM_INVALID') {
  const error = new Error(message);
  error.code = code;
  throw error;
}

function stringArg(value, label, max, fallback = '') {
  if (value === undefined || value === null) return fallback;
  if (typeof value !== 'string' || value.length > max) fail(label + '应为不超过 ' + max + ' 字符的文本');
  return value.trim();
}

function requiredText(value, label, max) {
  const result = stringArg(value, label, max);
  if (!result) fail(label + '不能为空');
  return result;
}

function numberArg(value, fallback, allowed) {
  const number = Number(value ?? fallback);
  if (!Number.isInteger(number) || !allowed.includes(number)) fail('targetSeconds 只接受 ' + allowed.join('、') + ' 秒');
  return number;
}

function cleanText(value, fallback = '') {
  if (typeof value === 'string') return value.trim();
  if (value === undefined || value === null) return fallback;
  return String(value).trim();
}

function arrayOf(value) {
  return Array.isArray(value) ? value : [];
}

function jsonObject(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('模型没有返回 JSON 对象', 'MODEL_OUTPUT_INVALID');
  return value;
}

function validateStoryResponse(args) {
  if (args.contentTruncated === true) fail('模型响应超过可整理大小限制，请缩短章节或减少单次生成内容。', 'MODEL_OUTPUT_INVALID');
  const text = requiredText(args.text, 'text', 262144);
  const input = {
    title: stringArg(args.title, 'title', 120),
    style: stringArg(args.style, 'style', 200, '动态漫画 · 电影感'),
    ratio: args.ratio === '16:9' ? '16:9' : '9:16',
    targetSeconds: numberArg(args.targetSeconds, 60, [60, 90, 120])
  };
  try {
    return normalizePack(parseJson(text), input);
  } catch (error) {
    if (error.code === 'MODEL_OUTPUT_INVALID') return { repairNeeded: true };
    throw error;
  }
}

function parseJson(text) {
  const source = cleanText(text);
  const fenced = source.match(/```(?:json)?\s*([\s\S]*?)```/i);
  const candidates = fenced ? [fenced[1]] : [source];
  const start = source.indexOf('{');
  const end = source.lastIndexOf('}');
  if (start >= 0 && end > start) candidates.push(source.slice(start, end + 1));
  for (const candidate of candidates) {
    try { return jsonObject(JSON.parse(candidate)); } catch { /* 尝试下一个有限候选 */ }
  }
  fail('模型返回的内容不是可解析的 JSON，请重试；原始输出已被丢弃。', 'MODEL_OUTPUT_INVALID');
}

function normalizeLine(line) {
  if (typeof line === 'string') return { speaker: '角色', text: line.trim(), emotion: '自然' };
  if (!line || typeof line !== 'object') return null;
  const text = cleanText(line.text || line.dialogue || line.content);
  if (!text) return null;
  return { speaker: cleanText(line.speaker || line.name, '角色'), text, emotion: cleanText(line.emotion, '自然') };
}

function normalizeReferenceImage(value) {
  if (!value) return null;
  if (typeof value === 'string') return { url: /^https?:\/\//i.test(value.trim()) ? value.trim() : '', path: value.startsWith('data://') ? value : '', storage: value.startsWith('data://') ? 'local' : 'url', createdAt: 0, expiresAt: null };
  if (typeof value !== 'object') return null;
  const url = cleanText(value.url);
  const path = cleanText(value.path);
  return { url: /^https?:\/\//i.test(url) ? url : '', path: path.startsWith('data://') ? path : '', storage: value.storage === 'chunked-base64' || path.startsWith('data://') ? 'local' : 'url', mimeType: cleanText(value.mimeType, 'image/png'), profileId: cleanText(value.profileId), model: cleanText(value.model), createdAt: Number(value.createdAt) || 0, expiresAt: value.expiresAt || null };
}

function normalizeAssetBase(value, type, index, fallbackAnchor) {
  const item = value && typeof value === 'object' ? value : { name: value };
  const referenceImage = normalizeReferenceImage(item.referenceImage || item.imageAsset || item.referenceImageUrl);
  return { id: cleanText(item.id, `${type}-${index + 1}`), name: cleanText(item.name, type + (index + 1)), referencePrompt: cleanText(item.referencePrompt || item.imagePrompt, ''), referenceImages: [...new Set(arrayOf(item.referenceImages).map(value => normalizeReferenceImage(value)?.url).filter(Boolean))], referenceImage, referenceLocked: item.referenceLocked !== false && Boolean(referenceImage?.url || referenceImage?.path), imageGeneration: item.imageGeneration && typeof item.imageGeneration === 'object' ? item.imageGeneration : null, ...fallbackAnchor };
}

function normalizeCharacter(item, index) {
  const value = item && typeof item === 'object' ? item : { name: item };
  return normalizeAssetBase(value, 'character', index, {
    role: cleanText(value.role || value.identity, '关键角色'), appearance: cleanText(value.appearance || value.look, '外观沿用原文设定，保持跨镜一致。'), styleAnchor: cleanText(value.styleAnchor || value.visualAnchor, '固定发型、服装主色与标志性特征。'), voiceAnchor: cleanText(value.voiceAnchor || value.voice, '声线稳定，情绪随剧情变化。')
  });
}

function normalizeScene(item, index) {
  const value = item && typeof item === 'object' ? item : { name: item };
  return normalizeAssetBase(value, 'scene', index, {
    time: cleanText(value.time || value.timeOfDay, '按原文'), place: cleanText(value.place || value.location, '按原文'), visualAnchor: cleanText(value.visualAnchor || value.description, '固定主要空间结构、光线方向与色调。')
  });
}

function normalizeItem(item, index) {
  const value = item && typeof item === 'object' ? item : { name: item };
  return normalizeAssetBase(value, 'item', index, {
    purpose: cleanText(value.purpose || value.role, '推动本集行动或提供视觉识别。'), visualAnchor: cleanText(value.visualAnchor || value.description, '形状、材质、颜色和朝向固定。')
  });
}

function normalizeShot(shot, index) {
  const item = shot && typeof shot === 'object' ? shot : {};
  const dialogue = arrayOf(item.dialogue || item.lines || item.dialogues).map(normalizeLine).filter(Boolean);
  return {
    shotNo: index + 1,
    duration: Math.max(2, Math.min(15, Math.round(Number(item.duration) || 5))),
    scene: cleanText(item.scene || item.sceneName, '未命名场景'),
    shotSize: cleanText(item.shotSize || item.scale || item.framing, '中景'),
    action: cleanText(item.action || item.description || item.visual, '人物在场景中完成本镜头动作。'),
    dialogue,
    voicePrompt: cleanText(item.voicePrompt || item.voice || item.dubbingPrompt, '对白清晰，语速自然，情绪贴合当前动作。'),
    camera: cleanText(item.camera || item.movement || item.cameraMovement, '缓慢推进，画面稳定。'),
    sound: cleanText(item.sound || item.soundscape || item.audio, '保留场景环境声，对白优先。'),
    transition: cleanText(item.transition, index === 0 ? '冷开场' : '自然切'),
    imagePrompt: cleanText(item.imagePrompt || item.framePrompt || item.visualPrompt, '动态漫画画面，角色、场景和光线保持连续。'),
    videoPrompt: cleanText(item.videoPrompt || item.motionPrompt, '角色动作连贯，镜头运动单一明确，画面稳定流畅。'),
    characters: arrayOf(item.characters || item.characterNames).map(value => cleanText(value)).filter(Boolean),
    items: arrayOf(item.items || item.itemNames || item.props).map(value => cleanText(value)).filter(Boolean),
    referenceAssetIds: arrayOf(item.referenceAssetIds || item.assetIds).map(value => cleanText(value)).filter(Boolean),
    referenceImages: arrayOf(item.referenceImages || item.references).map(value => cleanText(value)).filter(Boolean),
    referenceSnapshot: arrayOf(item.referenceSnapshot).map(value => cleanText(value)).filter(value => /^https?:\/\//i.test(value)).slice(0, 4),
    imageGeneration: item.imageGeneration && typeof item.imageGeneration === 'object' ? item.imageGeneration : null,
    videoGeneration: item.videoGeneration && typeof item.videoGeneration === 'object' ? item.videoGeneration : null,
    continuity: cleanText(item.continuity || item.handoff, '承接上一镜的服装、道具、光线与位置。'),
    imageAsset: item.imageAsset && typeof item.imageAsset === 'object' ? item.imageAsset : null,
    videoAsset: item.videoAsset && typeof item.videoAsset === 'object' ? item.videoAsset : null,
    productionState: item.productionState && typeof item.productionState === 'object' ? item.productionState : { image: item.imageAsset ? 'done' : 'pending', video: item.videoAsset ? 'done' : 'pending' }
  };
}

function normalizeVisualBible(value, input) {
  const bible = value && typeof value === 'object' ? value : {};
  return { stylePrompt: cleanText(bible.stylePrompt, `${input.style || '动态漫画'}，画面风格统一，角色与场景造型稳定。`), imageSelection: bible.imageSelection && typeof bible.imageSelection === 'object' ? { profileId: cleanText(bible.imageSelection.profileId), model: cleanText(bible.imageSelection.model) } : null, locked: bible.locked === true, lockedAt: Number(bible.lockedAt) || 0, notes: cleanText(bible.notes) };
}

function normalizePack(raw, input) {
  const shots = arrayOf(raw.shots || raw.storyboard || raw.storyboards).map(normalizeShot);
  if (!shots.length) fail('模型没有生成分镜，请重试；未保存不完整结果。', 'MODEL_OUTPUT_INVALID');
  const characters = arrayOf(raw.characters || raw.cast).map(normalizeCharacter);
  const scenes = arrayOf(raw.scenes || raw.locations).map(normalizeScene);
  const items = arrayOf(raw.items || raw.props || raw.objects).map(normalizeItem);
  const totalSeconds = shots.reduce((sum, shot) => sum + shot.duration, 0);
  return {
    schemaVersion: 2,
    title: cleanText(raw.title, input.title || '未命名作品'),
    episodeTitle: cleanText(raw.episodeTitle || raw.episode, '第一集 · 开端'),
    episodePurpose: cleanText(raw.episodePurpose || raw.purpose, '让观众认识主角并立刻进入核心冲突。'),
    hook: cleanText(raw.hook || raw.openingHook, '开场即出现一个必须马上解决的问题。'),
    synopsis: cleanText(raw.synopsis || raw.summary, '本集从原文开篇提炼主要事件，保留人物动机与因果。'),
    endingHook: cleanText(raw.endingHook || raw.cliffhanger, '在关键答案揭晓前停住，推动下一集。'),
    style: input.style,
    ratio: input.ratio,
    targetSeconds: input.targetSeconds,
    estimatedSeconds: totalSeconds,
    visualBible: normalizeVisualBible(raw.visualBible, input),
    characters,
    scenes,
    items,
    shots,
    productionNotes: arrayOf(raw.productionNotes || raw.notes).map(value => cleanText(value)).filter(Boolean).slice(0, 8),
    checkpoints: [
      '确认角色外观锚点和声音锚点后再批量生成镜头。',
      '先检查第 1 镜和相邻镜的服装、道具、光线、位置是否连续。',
      '生成图片或视频前，把当前镜头的参考素材控制在本镜相关角色与场景。'
    ]
  };
}

function modelPrompt(input) {
  const scope = input.scope === 'overview' ? '先用极短总览理解全书，再只落地开篇第一集。不要生成全书分镜。' : '只落地小说开篇或用户提供章节的第一集。';
  const expected = Math.max(8, Math.min(18, Math.round(input.targetSeconds / 7)));
  return `你是鲸影的总编剧与分镜导演。${scope}
目标：把下面的小说内容改造成一集适合动态漫画/动画制作的结构化生产包。目标画幅：${input.ratio}；画风：${input.style}；目标时长：约${input.targetSeconds}秒；建议${expected}个镜头。

硬性要求：
1. 只使用原文能支持的人物、地点、事件和关系；不确定的设定写成“待确认”，不要臆造关键事实。
2. 前3秒有冲突、问题或反差；结尾必须留下具体悬念。每镜 2–15 秒，一个镜头只安排一个主要运镜。
3. 台词短而能说出口。把原文叙述优先转成画面动作、表情或道具，不要把整段小说变成旁白；需要声音时才写对白。
4. 角色、场景和道具都要给出可复用锚点；分镜 imagePrompt 直呼角色名，videoPrompt 只写通用动作和画面，不写模型/接口名称。
5. 配音提示要写声线、情绪、语速或停顿；声音说明分成对白优先、环境声、配乐层次。不要写“已生成”。
6. 只返回一个 JSON 对象，不要 Markdown，不要解释文字。shots 至少8项。

JSON 结构：
{
  "title":"作品名", "episodeTitle":"第一集标题", "episodePurpose":"本集任务", "hook":"开场钩子", "synopsis":"本集梗概", "endingHook":"结尾钩子",
  "characters":[{"name":"","role":"","appearance":"","styleAnchor":"","voiceAnchor":"","referencePrompt":"中文角色参考图提示词"}],
  "scenes":[{"name":"","time":"","place":"","visualAnchor":"","referencePrompt":"中文场景参考图提示词"}],
  "items":[{"name":"","purpose":"","visualAnchor":"","referencePrompt":"中文道具参考图提示词"}],
  "shots":[{"duration":5,"scene":"","shotSize":"远景/全景/中景/近景/特写","action":"可拍的动作和表情","dialogue":[{"speaker":"","text":"","emotion":""}],"voicePrompt":"","camera":"一个主要运镜","sound":"环境声与配乐层次","transition":"冷开场/自然切/叠化/悬念停顿","imagePrompt":"中文静帧画面提示，包含角色、场景、光线、构图和${input.ratio}","videoPrompt":"中文视频动作提示，包含连续动作、镜头运动和稳定性","characters":["本镜出现的角色"],"referenceImages":[],"continuity":"与上一镜如何承接"}],
  "productionNotes":["少量制作提醒"]
}

小说内容：
${input.novel}`;
}

function modelCandidates(models) {
  return arrayOf(models).map(item => {
    if (typeof item === 'string') return { id: item, raw: item };
    if (!item || typeof item !== 'object') return null;
    return { id: cleanText(item.id || item.model || item.name), raw: item };
  }).filter(item => item && item.id && !/(embedding|rerank|whisper|tts|image|video|moderation)/i.test(item.id));
}

async function listTextModels(hostCall) {
  const providerResult = await hostCall('host.model.listProviders', {});
  const providers = [];
  for (const item of arrayOf(providerResult?.providers)) {
    const providerId = cleanText(item?.id || item?.providerId || item);
    if (!providerId) continue;
    try {
      const modelResult = await hostCall('host.model.listModels', { providerId });
      const models = modelCandidates(modelResult?.models).map(model => ({
        id: model.id,
        name: cleanText(model.raw?.displayName || model.raw?.name, model.id),
        contextTokens: model.raw?.contextTokens || model.raw?.contextWindow || null
      }));
      if (models.length) providers.push({ id: providerId, name: cleanText(item?.name || item?.displayName, providerId), models });
    } catch { /* 跳过已停用或不可读的供应商 */ }
  }
  return { providers };
}

async function getTextModelSelection(hostCall) {
  try {
    const result = await hostCall('host.fs.read', { path: TEXT_MODEL_SELECTION_PATH });
    const selection = JSON.parse(result?.content || '{}');
    return { providerId: cleanText(selection.providerId), model: cleanText(selection.model) };
  } catch {
    return { providerId: '', model: '' };
  }
}

async function saveTextModelSelection(args, hostCall) {
  const providerId = requiredText(args.providerId, 'providerId', 200);
  const model = requiredText(args.model, 'model', 200);
  const available = await listTextModels(hostCall);
  const provider = available.providers.find(item => item.id === providerId);
  if (!provider || !provider.models.some(item => item.id === model)) fail('该文本模型当前不可用，请刷新列表再选择。', 'MODEL_NOT_AVAILABLE');
  await hostCall('host.fs.write', { path: TEXT_MODEL_SELECTION_PATH, content: JSON.stringify({ providerId, model }) });
  return { providerId, model, message: '工作区文本模型已保存。' };
}

async function chooseModel(hostCall, requested = {}) {
  const stored = await getTextModelSelection(hostCall);
  const providerId = stringArg(requested.providerId, 'providerId', 200, stored.providerId);
  const model = stringArg(requested.model, 'model', 200, stored.model);
  if (!providerId || !model) fail('请在鲸影“文本模型”设置中选择一个已配置模型；不会自动改用列表中的第一个模型。', 'MODEL_SELECTION_REQUIRED');
  const available = await listTextModels(hostCall);
  const provider = available.providers.find(item => item.id === providerId);
  if (!provider || !provider.models.some(item => item.id === model)) fail('所选文本模型已不可用，请刷新模型列表后重新选择。', 'MODEL_NOT_AVAILABLE');
  return { providerId, model };
}

async function readStream(hostCall, streamId) {
  let cursor;
  let streamedText = '';
  for (;;) {
    const result = await hostCall('host.model.read', { streamId, cursor, maxEvents: 128, waitMs: 20000 });
    if (result?.error) fail(result.error.message || '模型请求失败', result.error.code || 'MODEL_ERROR');
    for (const event of arrayOf(result?.events)) {
      if (event?.type === 'text' && typeof event.text === 'string') streamedText += event.text;
    }
    cursor = result?.cursor;
    if (!result?.done) continue;
    if (result.status && result.status !== 'success') fail(result.error?.message || '模型没有完成请求', result.error?.code || 'MODEL_ERROR');
    return cleanText(result.final?.content || streamedText);
  }
}

async function requestModel(hostCall, selected, messages, systemPrompt) {
  const created = await hostCall('host.model.create', { providerId: selected.providerId, model: selected.model, name: '鲸影', systemPrompt });
  const handle = created?.handle;
  const handleId = typeof handle === 'string' ? handle : handle?.id || handle?.handleId;
  if (!handleId) fail('模型句柄创建失败，请检查提供商配置。', 'MODEL_ERROR');
  try {
    const started = await hostCall('host.model.start', { handleId, messages, params: { maxOutputTokens: 14000 } });
    if (!started?.streamId) fail('模型没有返回流式任务。', 'MODEL_ERROR');
    return await readStream(hostCall, started.streamId);
  } finally {
    await hostCall('host.model.close', { handleId }).catch(() => undefined);
  }
}

function storyInput(args) {
  const novel = requiredText(args.novel, 'novel', 100000);
  if (novel.length < 80) fail('请至少导入 80 个字符的小说正文，内容太短无法拆出漫剧。');
  return {
    novel,
    title: stringArg(args.title, 'title', 120),
    style: stringArg(args.style, 'style', 200, '动态漫画 · 电影感'),
    ratio: args.ratio === '16:9' ? '16:9' : '9:16',
    targetSeconds: numberArg(args.targetSeconds, 60, [60, 90, 120]),
    scope: args.scope === 'overview' ? 'overview' : 'opening'
  };
}

async function prepareStory(args, hostCall) {
  const input = storyInput(args);
  const selected = await chooseModel(hostCall, { providerId: args.textProviderId, model: args.textModel });
  const systemPrompt = '你是鲸影。只输出用户要求的 JSON，不输出 Markdown 围栏或说明。保持原文事实，优先可拍动作与短台词。';
  return {
    ...selected,
    systemPrompt,
    promptPrefix: modelPrompt({ ...input, novel: '' }),
    title: input.title,
    style: input.style,
    ratio: input.ratio,
    targetSeconds: input.targetSeconds
  };
}

function prepareStoryRepair(args) {
  const text = requiredText(args.text, 'text', 262144);
  return {
    systemPrompt: '你是鲸影。只输出用户要求的 JSON，不输出 Markdown 围栏或说明。保持原文事实，优先可拍动作与短台词。',
    prompt: `请把下面的模型输出修复为严格 JSON。只能输出 JSON，不要 Markdown。必须包含 title、episodeTitle、episodePurpose、hook、synopsis、endingHook、characters、scenes、items、shots、productionNotes；shots 至少8项。不要补充原文没有的关键事实。\n\n原输出：\n${text.slice(0, 120000)}`
  };
}

function normalizeStory(args) {
  const result = validateStoryResponse(args);
  if (result.repairNeeded) fail('模型没有返回可解析的故事 JSON。', 'MODEL_OUTPUT_INVALID');
  return result;
}

async function generate(args, hostCall) {
  const prepared = await prepareStory(args, hostCall);
  const novel = requiredText(args.novel, 'novel', 100000);
  const input = { title: prepared.title, style: prepared.style, ratio: prepared.ratio, targetSeconds: prepared.targetSeconds };
  let output = await requestModel(hostCall, prepared, [{ role: 'user', content: prepared.promptPrefix + novel }], prepared.systemPrompt);
  try { return normalizePack(parseJson(output), input); } catch (error) {
    if (error.code !== 'MODEL_OUTPUT_INVALID') throw error;
    const repair = `请把下面的模型输出修复为严格 JSON。只能输出 JSON，不要 Markdown。必须包含 title、episodeTitle、episodePurpose、hook、synopsis、endingHook、characters、scenes、items、shots、productionNotes；shots 至少8项。不要补充原文没有的关键事实。\n\n原输出：\n${output.slice(0, 120000)}`;
    output = await requestModel(hostCall, prepared, [{ role: 'user', content: repair }], prepared.systemPrompt);
    return normalizePack(parseJson(output), input);
  }
}

async function readConfig(hostCall, profileId = '') {
  if (profileId && profileId !== 'default') {
    const result = await hostCall('host.fs.read', { path: MEDIA_PROFILES_PATH });
    const profiles = arrayOf(JSON.parse(result?.content || '[]'));
    const profile = profiles.find(item => item?.id === profileId);
    if (!profile) fail('未找到媒体平台档案：' + profileId, 'MEDIA_PROFILE_NOT_FOUND');
    if (!profile.config || typeof profile.config !== 'object') fail('媒体平台档案配置损坏：' + profileId, 'MEDIA_PROFILE_INVALID');
    const config = safeProviderConfig(profile.config);
    const key = await readProfileSecret(hostCall, profileId);
    const origin = await readProfileSecret(hostCall, profileId, '.origin');
    return { ...config, profileId, keyOrigin: origin, apiKeySet: Boolean(key) && origin === config.baseOrigin };
  }
  try {
    const result = await hostCall('host.fs.read', { path: MEDIA_CONFIG_PATH });
    const parsed = JSON.parse(result?.content || '{}');
    const config = safeProviderConfig({ ...parsed, providerId: parsed.providerId || parsed.id || 'seedream' });
    const key = await readSecret(hostCall, MEDIA_SECRET_KEY);
    const origin = await readSecret(hostCall, MEDIA_SECRET_ORIGIN_KEY);
    return { ...config, profileId: 'default', keyOrigin: origin, apiKeySet: Boolean(key) && origin === config.baseOrigin };
  } catch {
    return { ...safeProviderConfig({ providerId: 'seedream' }), profileId: 'default', keyOrigin: '', apiKeySet: false };
  }
}

async function readSecret(hostCall, key = MEDIA_SECRET_KEY) {
  try {
    const result = await hostCall('host.secrets.get', { key });
    const value = typeof result === 'string' ? result : result?.value ?? result?.secret ?? '';
    return typeof value === 'string' ? value.trim() : '';
  } catch {
    return '';
  }
}

function profileSecretKey(profileId, suffix = '') {
  return PROFILE_SECRET_PREFIX + profileId + suffix;
}

async function readProfileSecret(hostCall, profileId, suffix = '') {
  const stored = await readSecret(hostCall, profileSecretKey(profileId, suffix));
  if (stored) return stored;
  return readSecret(hostCall, LEGACY_PROFILE_SECRET_PREFIX + profileId + suffix);
}

function normalizeApiKey(value) {
  if (typeof value !== 'string') return '';
  return value.trim().replace(/^['\"]|['\"]$/g, '').replace(/^(?:authorization\s*:\s*)?bearer\s+/i, '').trim();
}

function normalizeBaseUrl(value, presetBase = '', custom = false) {
  let input = typeof value === 'string' ? value.trim() : '';
  if (!input && !custom) input = presetBase;
  if (!input) fail('请填写供应商 Base URL，例如 https://api.example.com/v1。');
  if (input.startsWith('//')) input = 'https:' + input;
  else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = 'https://' + input;
  let url;
  try { url = new URL(input); } catch { fail('Base URL 格式无法识别，请填写域名或完整 URL。'); }
  if (!['http:', 'https:'].includes(url.protocol)) fail('Base URL 只支持 HTTP 或 HTTPS。');
  if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'https:';
  if (url.username || url.password) fail('请勿把账号或密码写入 URL。');
  if (url.search || url.hash) fail('Base URL 不要带查询参数或片段；如有专用路径请放入端点路径。');
  url.pathname = url.pathname.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '');
  const endpointSuffixes = ['/contents/generations/tasks/{id}', '/contents/generations/tasks', '/images/generations', '/chat/completions', '/videos/{id}', '/videos', '/models'];
  const endpoint = endpointSuffixes.find(suffix => url.pathname.toLowerCase().endsWith(suffix));
  if (endpoint) url.pathname = url.pathname.slice(0, -endpoint.length);
  return url.toString().replace(/\/$/, '');
}

function modelIdList(value, fallback = '') {
  const models = arrayOf(value).map(item => cleanText(item)).filter(Boolean).slice(0, 200);
  if (fallback && !models.includes(fallback)) models.unshift(fallback);
  return [...new Set(models)];
}

function safeProviderConfig(args) {
  const requestedId = args.providerId || args.id;
  let preset = PRESETS[requestedId] || PRESETS.custom;
  if (requestedId === 'custom' && (() => { try { return new URL(normalizeBaseUrl(args.baseUrl, '', true)).origin === 'https://api.agnes-ai.cn'; } catch { return false; } })()) preset = PRESETS.agnes;
  const imageModel = stringArg(args.imageModel, 'imageModel', 200, preset.imageModel);
  const videoModel = stringArg(args.videoModel, 'videoModel', 200, preset.videoModel);
  const config = {
    ...preset,
    providerId: preset.id,
    baseUrl: normalizeBaseUrl(stringArg(args.baseUrl, 'baseUrl', 4096, ''), preset.baseUrl, preset.id === 'custom'),
    modelsPath: stringArg(args.modelsPath, 'modelsPath', 300, 'models'),
    imagePath: stringArg(args.imagePath, 'imagePath', 300, preset.imagePath),
    videoCreatePath: stringArg(args.videoCreatePath, 'videoCreatePath', 300, preset.videoCreatePath),
    videoStatusPath: stringArg(args.videoStatusPath, 'videoStatusPath', 300, preset.videoStatusPath),
    imageModel,
    videoModel,
    imageModels: modelIdList(args.imageModels, imageModel),
    videoModels: modelIdList(args.videoModels, videoModel)
  };
  const base = new URL(config.baseUrl);
  for (const [key, value] of [['modelsPath', config.modelsPath], ['imagePath', config.imagePath], ['videoCreatePath', config.videoCreatePath], ['videoStatusPath', config.videoStatusPath]]) {
    if (value && (/^[a-z][a-z0-9+.-]*:/i.test(value) || value.startsWith('//') || value.includes('\\') || value.split('/').includes('..'))) fail(key + ' 必须是安全的相对路径');
  }
  return { ...config, baseOrigin: base.origin };
}

async function getMediaConfig(hostCall) {
  const config = await readConfig(hostCall);
  let profiles = [];
  try {
    const stored = await hostCall('host.fs.read', { path: MEDIA_PROFILES_PATH });
    profiles = arrayOf(JSON.parse(stored?.content || '[]')).map(item => ({ id: cleanText(item.id), name: cleanText(item.name), config: item.config && typeof item.config === 'object' ? item.config : {} })).filter(item => item.id && item.name);
  } catch { profiles = []; }
  profiles = await Promise.all(profiles.map(async profile => {
    if (profile.id === 'default') return { ...profile, config: { ...profile.config, ...config, apiKeySet: config.apiKeySet } };
    try {
      const resolved = await readConfig(hostCall, profile.id);
      return { ...profile, config: { ...profile.config, ...resolved, profileId: profile.id, apiKeySet: resolved.apiKeySet } };
    } catch {
      return { ...profile, config: { ...profile.config, profileId: profile.id, apiKeySet: false } };
    }
  }));
  if (!profiles.some(item => item.id === 'default')) profiles.unshift({ id: 'default', name: '默认平台', config: { ...config, apiKeySet: config.apiKeySet } });
  const presets = Object.values(PRESETS).map(({ id, name, kind, baseUrl, modelsPath, imagePath, videoCreatePath, videoStatusPath, imageModel, videoModel, imageModels, videoModels, capabilities, consoleUrl }) => ({ id, name, kind, baseUrl, modelsPath, imagePath, videoCreatePath, videoStatusPath, imageModel, videoModel, imageModels, videoModels, capabilities, consoleUrl }));
  const selection = await readMediaSelection(hostCall, profiles);
  return { config, profiles, presets, selection };
}

function mediaProfileById(profiles, id) {
  return profiles.find(item => item.id === id) || null;
}

async function readMediaSelection(hostCall, profiles) {
  let stored = {};
  try { stored = JSON.parse((await hostCall('host.fs.read', { path: MEDIA_SELECTION_PATH }))?.content || '{}'); } catch { stored = {}; }
  const choose = kind => {
    const field = kind + 'Model';
    const pathField = kind === 'image' ? 'imagePath' : 'videoCreatePath';
    const entries = profiles.map(profile => ({ profileId: profile.id, model: cleanText(profile.config?.[field] || arrayOf(profile.config?.[kind + 'Models'])[0]), apiKeySet: profile.config?.apiKeySet === true, hasPath: Boolean(profile.config?.[pathField]), supported: kind === 'image' || profile.config?.providerId !== 'openai' })).filter(item => item.model);
    const candidate = stored[kind];
    if (candidate?.profileId && candidate?.model) {
      const match = entries.find(item => item.profileId === candidate.profileId && item.model === candidate.model);
      if (match) return { profileId: match.profileId, model: match.model };
    }
    const selected = entries.find(item => item.apiKeySet && item.hasPath && item.supported) || entries.find(item => item.apiKeySet && item.supported) || entries[0];
    return selected ? { profileId: selected.profileId, model: selected.model } : { profileId: 'default', model: '' };
  };
  return { image: choose('image'), video: choose('video') };
}

function applySelectedMediaModel(config, kind, requestedModel) {
  const field = kind + 'Model';
  const model = stringArg(requestedModel, 'model', 200, config[field]);
  if (!model) fail('当前媒体供应商还没有配置模型 ID。', 'MEDIA_MODEL_NOT_CONFIGURED');
  return { ...config, [field]: model };
}

async function saveMediaSelection(args, hostCall) {
  const kind = args.kind;
  if (!['image', 'video'].includes(kind)) fail('媒体类型只支持 image 或 video。');
  const profileId = requiredText(args.profileId, 'profileId', 80);
  const model = requiredText(args.model, 'model', 200);
  const provider = await getMediaConfig(hostCall);
  const profile = mediaProfileById(provider.profiles, profileId);
  if (!profile) fail('找不到媒体供应商档案，请刷新后再试。', 'MEDIA_PROFILE_NOT_FOUND');
  if (kind === 'image' && !profile.config.imagePath) fail('该供应商没有配置图片接口。', 'MEDIA_CAPABILITY_UNAVAILABLE');
  if (kind === 'video' && (!profile.config.videoCreatePath || profile.config.providerId === 'openai')) fail('该供应商没有配置视频接口。', 'MEDIA_CAPABILITY_UNAVAILABLE');
  const modelField = kind + 'Model';
  const modelsField = kind + 'Models';
  const updatedConfig = { ...profile.config, [modelField]: model, [modelsField]: modelIdList(profile.config?.[modelsField], model) };
  if (profileId === 'default') {
    const config = safeProviderConfig({ ...updatedConfig, providerId: updatedConfig.providerId || updatedConfig.id || 'seedream' });
    await hostCall('host.fs.write', { path: MEDIA_CONFIG_PATH, content: JSON.stringify(config, null, 2) });
  } else {
    const profiles = await readProfilesForSave(hostCall);
    const entry = mediaProfileById(profiles, profileId);
    if (!entry) fail('找不到媒体供应商档案。', 'MEDIA_PROFILE_NOT_FOUND');
    entry.config = updatedConfig;
    await hostCall('host.fs.write', { path: MEDIA_PROFILES_PATH, content: JSON.stringify(profiles, null, 2) });
  }
  const selection = { ...provider.selection, [kind]: { profileId, model } };
  await hostCall('host.fs.write', { path: MEDIA_SELECTION_PATH, content: JSON.stringify(selection, null, 2) });
  return { kind, profileId, model, selection, message: (kind === 'image' ? '图片' : '视频') + '供应商与模型已保存。' };
}

function classifyMediaModel(item) {
  const id = cleanText(typeof item === 'string' ? item : item?.id || item?.model || item?.name);
  if (!id) return null;
  const metadata = typeof item === 'object' && item ? JSON.stringify([item.type, item.task, item.capability, item.capabilities, item.modality, item.output_modalities]) : '';
  const value = (id + ' ' + metadata).toLowerCase();
  if (/embedding|rerank|moderation|whisper|tts|speech|audio|transcri/.test(value)) return null;
  if (/seedance|sora|veo|kling|runway|wanx.?video|video.?generation|text.?to.?video/.test(value)) return { id, kind: 'video' };
  if (/seedream|dall.?e|gpt.?image|imagen|flux|stable.?diffusion|qwen.?image|image.?generation|text.?to.?image/.test(value)) return { id, kind: 'image' };
  if (/video/.test(value)) return { id, kind: 'video' };
  if (/image|image_url/.test(value)) return { id, kind: 'image' };
  return null;
}

function modelListPaths(config) {
  const configured = config.modelsPath || 'models';
  const paths = [configured];
  const basePath = new URL(config.baseUrl).pathname.replace(/\/$/, '');
  if (configured === 'models' && !/(?:^|\/)v\d+$/i.test(basePath)) paths.push('v1/models');
  return [...new Set(paths)];
}

async function fetchModelListPayload(config, hostCall) {
  const headers = await mediaHeaders(hostCall, config);
  const paths = modelListPaths(config);
  let lastError;
  for (const [index, endpoint] of paths.entries()) {
    try {
      const payload = await httpJson(hostCall, joinUrl(config.baseUrl, endpoint), 'GET', headers, undefined, 20);
      if (endpoint === 'v1/models') {
        config.baseUrl = joinUrl(config.baseUrl, 'v1');
        config.modelsPath = 'models';
      }
      return payload;
    } catch (error) {
      lastError = error;
      if (![404, 405].includes(error.status) || index === paths.length - 1) throw error;
    }
  }
  throw lastError;
}

async function fetchMediaModels(args, hostCall) {
  const profileId = requiredText(args.profileId, 'profileId', 80);
  const kind = args.kind;
  if (!['image', 'video'].includes(kind)) fail('媒体类型只支持 image 或 video。');
  const config = await readConfig(hostCall, profileId);
  if (!config.modelsPath) fail('该供应商没有配置模型列表路径。', 'MEDIA_MODELS_PATH_MISSING');
  const payload = await fetchModelListPayload(config, hostCall);
  const list = Array.isArray(payload) ? payload : arrayOf(payload.data || payload.models || payload.items);
  const identified = list.map(classifyMediaModel).filter(item => item?.kind === kind);
  const models = [...new Set(identified.map(item => item.id))];
  const field = kind + 'Models';
  if (profileId === 'default') {
    const next = { ...config, [field]: modelIdList(models, config[kind + 'Model']) };
    await hostCall('host.fs.write', { path: MEDIA_CONFIG_PATH, content: JSON.stringify(next, null, 2) });
  } else {
    const profiles = await readProfilesForSave(hostCall);
    const profile = mediaProfileById(profiles, profileId);
    if (!profile) fail('找不到媒体供应商档案。', 'MEDIA_PROFILE_NOT_FOUND');
    profile.config = { ...profile.config, baseUrl: config.baseUrl, modelsPath: config.modelsPath, [field]: modelIdList(models, profile.config?.[kind + 'Model']) };
    await hostCall('host.fs.write', { path: MEDIA_PROFILES_PATH, content: JSON.stringify(profiles, null, 2) });
  }
  return { profileId, kind, models, total: list.length, identified: models.length, message: models.length ? `发现 ${models.length} 个候选${kind === 'image' ? '图片' : '视频'}模型，请确认后选择。` : '接口可访问，但未自动识别到该类型模型；可手动填写模型 ID。' };
}

async function readImageAsset(args, hostCall) {
  const assetPath = requiredText(args.path, 'path', 4096);
  const metadata = JSON.parse((await hostCall('host.fs.read', { path: assetPath + '.meta.json' }))?.content || '{}');
  const chunks = [];
  for (let index = 0; index < Number(metadata.chunks || 0); index += 1) {
    const part = await hostCall('host.fs.read', { path: assetPath + '.part' + String(index).padStart(4, '0') });
    chunks.push(cleanText(part?.content));
  }
  return { mimeType: metadata.mimeType || 'image/png', base64: chunks.join(''), chunks: chunks.length };
}

async function readProfilesForSave(hostCall) {
  let stored;
  try {
    stored = await hostCall('host.fs.read', { path: MEDIA_PROFILES_PATH });
  } catch {
    const stat = await hostCall('host.fs.stat', { path: MEDIA_PROFILES_PATH }).catch(() => null);
    if (stat?.exists === false) return [];
    fail('媒体平台档案读取失败，未覆盖已有档案。', 'MEDIA_PROFILE_READ_FAILED');
  }
  let profiles;
  try { profiles = typeof stored?.content === 'string' ? JSON.parse(stored.content) : null; } catch { profiles = null; }
  if (stored?.truncated || !Array.isArray(profiles) || profiles.some(item =>
    typeof item?.id !== 'string' || !item.id.trim() || typeof item.name !== 'string' || !item.name.trim() ||
    !item.config || typeof item.config !== 'object' || Array.isArray(item.config))) {
    fail('媒体平台档案内容损坏，未覆盖已有档案。', 'MEDIA_PROFILE_INVALID');
  }
  return profiles;
}

async function saveMediaProfile(args, hostCall) {
  const id = requiredText(args.id, 'id', 80);
  if (id === 'default') fail('default 为默认平台保留，请使用其他档案 ID。');
  if (!PROFILE_ID_PATTERN.test(id)) fail('供应商档案 ID 只能包含字母、数字、下划线和连字符，最多 48 字符。');
  const name = requiredText(args.name, 'name', 120);
  const config = safeProviderConfig(args.config && typeof args.config === 'object' ? { ...args.config, providerId: args.providerId || args.config.providerId } : args);
  const apiKey = normalizeApiKey(stringArg(args.apiKey, 'apiKey', 64000));
  const profiles = (await readProfilesForSave(hostCall)).filter(item => item.id !== id);
  if (apiKey) {
    await hostCall('host.secrets.set', { key: profileSecretKey(id), value: apiKey });
    await hostCall('host.secrets.set', { key: profileSecretKey(id, '.origin'), value: config.baseOrigin });
  }
  profiles.push({ id, name, config: { ...config, profileId: id } });
  await hostCall('host.fs.write', { path: MEDIA_PROFILES_PATH, content: JSON.stringify(profiles, null, 2) });
  const savedKey = await readProfileSecret(hostCall, id);
  const keyOrigin = await readProfileSecret(hostCall, id, '.origin');
  const apiKeySet = Boolean(savedKey) && keyOrigin === config.baseOrigin;
  return { id, name, config: { ...config, profileId: id, keyOrigin, apiKeySet }, apiKeySet };
}

async function saveMediaConfig(args, hostCall) {
  const config = safeProviderConfig(args);
  const apiKey = normalizeApiKey(stringArg(args.apiKey, 'apiKey', 64000));
  if (apiKey) {
    await hostCall('host.secrets.set', { key: MEDIA_SECRET_KEY, value: apiKey });
    await hostCall('host.secrets.set', { key: MEDIA_SECRET_ORIGIN_KEY, value: config.baseOrigin });
  }
  if (args.clearApiKey === true) {
    await hostCall('host.secrets.delete', { key: MEDIA_SECRET_KEY });
    await hostCall('host.secrets.delete', { key: MEDIA_SECRET_ORIGIN_KEY });
  }
  await hostCall('host.fs.write', { path: MEDIA_CONFIG_PATH, content: JSON.stringify(config, null, 2) });
  const savedKey = await readSecret(hostCall);
  const keyOrigin = await readSecret(hostCall, MEDIA_SECRET_ORIGIN_KEY);
  return { config: { ...config, keyOrigin, apiKeySet: Boolean(savedKey) && keyOrigin === config.baseOrigin }, message: savedKey && keyOrigin !== config.baseOrigin ? 'Base URL 已保存，但旧 API Key 绑定其他域名；请重新输入并保存该平台 Key 后再生成。' : '平台配置已保存；API Key 保存在 AiCode 加密存储中。' };
}

function joinUrl(base, endpoint) {
  const resolved = new URL(endpoint.replace(/^\//, ''), base.replace(/\/$/, '') + '/');
  const origin = new URL(base).origin;
  if (resolved.origin !== origin) fail('接口路径不得跳转到另一个平台域名。', 'MEDIA_ORIGIN_MISMATCH');
  return resolved.toString();
}

function responseBody(response) {
  if (response && typeof response.body === 'object') return response.body;
  const body = cleanText(response?.body, '');
  if (!body) return {};
  try { return JSON.parse(body); } catch { return { raw: body }; }
}

async function mediaHeaders(hostCall, config) {
  const isProfile = Boolean(config.profileId) && config.profileId !== 'default';
  const apiKey = normalizeApiKey(isProfile ? await readProfileSecret(hostCall, config.profileId) : await readSecret(hostCall, MEDIA_SECRET_KEY));
  if (!apiKey) fail('所选媒体档案没有已保存的 API Key。', 'MEDIA_KEY_MISSING');
  const originRecord = isProfile ? await readProfileSecret(hostCall, config.profileId, '.origin') : await readSecret(hostCall, MEDIA_SECRET_ORIGIN_KEY);
  if (!originRecord) fail('旧媒体档案尚未记录 Key 的绑定域名。请重新输入并保存 API Key。', 'MEDIA_KEY_ORIGIN_UNBOUND');
  if (originRecord !== config.baseOrigin) fail('平台 Base URL 已变更。为防止 Key 被发往新域名，请重新输入并保存 API Key。', 'MEDIA_ORIGIN_MISMATCH');
  return { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json', Accept: 'application/json' };
}

async function httpJson(hostCall, url, method, headers, body, timeout = 45) {
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  if (serialized && Buffer.byteLength(serialized, 'utf8') > 900 * 1024) fail('媒体请求超过 AiCode HTTP 请求体安全上限；请减少参考图或改用公网 URL。', 'MEDIA_REQUEST_TOO_LARGE');
  const response = await hostCall('host.http.request', { url, method, headers, body: serialized, timeout: Math.max(1, Math.min(60, timeout)) });
  if (response?.truncated) fail('媒体平台响应超过 AiCode 1 MiB 响应上限；请切换 URL 输出或降低结果大小。', 'MEDIA_RESPONSE_TRUNCATED');
  const payload = responseBody(response);
  const status = Number(response?.status || 0);
  if (status === 0) fail('网络连接失败或平台没有返回 HTTP 状态。请检查网络、代理和 Base URL。', 'MEDIA_NETWORK_ERROR');
  if (status >= 400) {
    const detail = cleanText(payload?.error?.message || payload?.message || payload?.raw, '上游接口返回错误');
    const detailText = detail.slice(0, 600);
    const messages = {
      400: '请求格式不符合平台要求。', 401: 'API Key 无效或已过期，请检查密钥。', 403: '当前 Key 没有该模型或接口的权限。',
      404: '接口或模型路径不存在，请检查 Base URL 与端点路径。', 408: '平台请求超时，请稍后重试。', 413: '请求内容过大，请减少参考图。',
      429: '平台限流或额度不足，请等待限流窗口结束后再试。', 500: '平台内部错误，请稍后重试。', 502: '平台网关暂时不可用。', 503: '平台服务暂不可用，请稍后重试。', 504: '平台处理超时；先查询任务状态，避免重复提交。'
    };
    const error = new Error((messages[status] || `平台返回 HTTP ${status}。`) + (detailText ? ` 详情：${detailText}` : ''));
    error.code = status === 401 || status === 403 ? 'MEDIA_PROVIDER_AUTH_FAILED' : status === 429 ? 'MEDIA_PROVIDER_RATE_LIMITED' : 'MEDIA_PROVIDER_ERROR';
    error.status = status;
    throw error;
  }
  return payload;
}

function firstObject(body) {
  return body?.data?.[0] || body?.output?.[0] || body?.result?.[0] || body?.data || body?.output || body?.result || body;
}

function extractImage(body) {
  const item = firstObject(body);
  const rawUrl = cleanText(item?.url || item?.image_url?.url || item?.image_url || body?.url);
  const url = /^https?:\/\//i.test(rawUrl) ? rawUrl : '';
  const base64 = cleanText(item?.b64_json || item?.b64 || item?.base64 || body?.b64_json || body?.base64);
  if (!url && !base64) fail(rawUrl ? '图片接口返回了不可访问的地址；只支持 HTTP(S) 图片 URL 或 Base64。' : '图片接口没有返回图片 URL 或 Base64。', 'MEDIA_PROVIDER_ERROR');
  return { type: 'image', url, base64, mimeType: cleanText(item?.mime_type || item?.mimeType, 'image/png'), expiresInHours: url ? 24 : null };
}

function extractTask(body, requestedTaskId = '') {
  const item = body?.data || body?.task || body?.result || body;
  const returnedId = cleanText(item?.id || item?.task_id || item?.taskId || body?.id || body?.task_id || body?.taskId);
  const taskId = requestedTaskId || returnedId;
  const videoUrl = item?.video_url || item?.content?.video_url || item?.metadata?.url || item?.url || body?.video_url || body?.content?.video_url || body?.metadata?.url || body?.url;
  const url = typeof videoUrl === 'string' ? videoUrl.trim() : '';
  const status = cleanText(item?.status || body?.status).toLowerCase();
  const failed = /fail|error|cancel|expired|unsuccess/i;
  if (item?.error || body?.error || failed.test(status) || failed.test(body?.status)) {
    if (!taskId) fail('视频平台返回任务失败。', 'MEDIA_PROVIDER_ERROR');
    return { status: 'failed', taskId };
  }
  if (url) return { status: 'succeeded', url, taskId };
  if (!returnedId && !(requestedTaskId && status)) fail('视频接口没有返回任务编号或有效状态。', 'MEDIA_PROVIDER_ERROR');
  return { status: status || 'queued', taskId };
}

function imagePayload(config, args) {
  const prompt = requiredText(args.prompt, 'prompt', 12000);
  const refs = arrayOf(args.referenceImages).filter(Boolean);
  const payload = { model: config.imageModel, prompt };
  if (config.providerId === 'agnes') {
    payload.size = stringArg(args.size, 'size', 32, '1024x768');
    payload.extra_body = { response_format: 'url' };
    if (refs.length) payload.extra_body.image = refs;
  } else if (config.providerId === 'seedream') {
    payload.size = stringArg(args.size, 'size', 32, '2K');
    payload.response_format = 'url';
    payload.watermark = args.watermark === true;
    if (refs.length) payload.image = refs.length === 1 ? refs[0] : refs;
  } else if (config.providerId === 'openai') {
    if (refs.length) fail('当前 OpenAI 图片预设只接入文生图；请使用支持图生图的自定义接口。', 'MEDIA_CAPABILITY_UNAVAILABLE');
    payload.size = stringArg(args.size, 'size', 32, '1024x1024');
    payload.quality = stringArg(args.quality, 'quality', 32, 'auto');
    payload.output_format = 'png';
  } else if (config.providerId === 'muse') {
    payload.size = stringArg(args.size, 'size', 32, '1K');
    if (refs.length) fail('Meta Muse 图生图请求需使用官方 edits 端点，当前预设仅开放文生图。', 'MEDIA_CAPABILITY_UNAVAILABLE');
  } else {
    payload.size = stringArg(args.size, 'size', 32, '1024x1024');
    if (refs.length) payload.reference_images = refs;
  }
  return payload;
}

// 不同平台对画幅字段的要求不一致：智谱系要求具体宽×高，多数聚合站接受 720p 这类档位。
// 这里按平台与模型推断首选值，并保留候选链供上游拒绝时回退。
const AXIS_SIZE_MODEL = /^(cogvideo|cogvideox|glm-?video)/i;
function prefersAxisSize(config) {
  if (AXIS_SIZE_MODEL.test(String(config.videoModel || ''))) return true;
  let host = String(config.baseOrigin || '');
  try { host = new URL(host).hostname; } catch { /* 保留原字符串再匹配 */ }
  return /(^|\.)aiapi-pro\.com$/i.test(host);
}
function videoSizeCandidates(config) {
  if (config.providerId === 'agnes') return ['720P', '1280x720', '1920x1080'];
  if (prefersAxisSize(config)) return ['1280x720', '1920x1080', '1080x1920', '1024x1024'];
  return ['720p', '720P', '1280x720', '1024x1024'];
}
function defaultVideoSize(config) {
  return videoSizeCandidates(config)[0];
}

function videoPayload(config, args) {
  const prompt = requiredText(args.prompt, 'prompt', 12000);
  const refs = arrayOf(args.referenceImages).filter(Boolean);
  const seconds = Number(args.seconds) || 5;
  if (refs.some(ref => typeof ref === 'string' && ref.startsWith('data://'))) fail('视频参考图必须是平台可访问的公网 URL 或 data URL；本地插件素材不会被静默上传。请先在所用平台的图片素材区导入参考图。', 'MEDIA_REFERENCE_NOT_PUBLIC');
  if (config.providerId === 'agnes' || config.baseOrigin === 'https://api.agnes-ai.cn') {
    if (seconds < 4 || seconds > 12) fail('Agnes 视频时长支持 4–12 秒；请调整镜头长度。', 'MEDIA_DURATION_INVALID');
    if (refs.length > 4) fail('Agnes 视频最多支持 4 张参考图片。', 'MEDIA_REFERENCE_LIMIT');
    const payload = { model: config.videoModel, mode: refs.length ? 'keyframe' : 'text', prompt, seconds, size: defaultVideoSize(config) };
    if (refs.length) {
      payload.first_frame = refs[0];
      if (refs[1]) payload.last_frame = refs[1];
    }
    return payload;
  }
  if (config.providerId === 'seedream') {
    if (seconds < 4 || seconds > 30) fail('Seedance 视频时长支持 4–30 秒；请调整镜头长度。', 'MEDIA_DURATION_INVALID');
    if (refs.length > 30) fail('Seedance 2.6 最多支持 30 张参考图片。', 'MEDIA_REFERENCE_LIMIT');
    const content = [{ type: 'text', text: prompt }];
    if (refs.length === 1) content.push({ type: 'image_url', image_url: { url: refs[0] }, role: 'first_frame' });
    else refs.forEach((url, index) => content.push({ type: 'image_url', image_url: { url }, role: index === 0 ? 'first_frame' : index === 1 ? 'last_frame' : 'reference_image' }));
    return { model: config.videoModel, content, duration: seconds, resolution: stringArg(args.size, 'size', 32, defaultVideoSize(config)), ratio: 'adaptive', generate_audio: true, watermark: args.watermark === true };
  }
  if (config.providerId === 'openai') fail('当前 OpenAI 图片预设不提供视频能力；请切换到支持视频的媒体档案。', 'MEDIA_CAPABILITY_UNAVAILABLE');
  if (config.providerId === 'muse') return { model: config.videoModel, prompt, reference_images: refs, duration: seconds };
  return { model: config.videoModel, prompt, reference_images: refs, duration: seconds, size: stringArg(args.size, 'size', 32, defaultVideoSize(config)) };
}

async function generateImage(args, hostCall) {
  const storedConfig = await readConfig(hostCall, cleanText(args.profileId));
  const config = applySelectedMediaModel(storedConfig, 'image', args.model);
  if (!config.imageModel) fail('当前媒体档案未配置有效图片模型 ID。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  if (!config.imagePath) fail('当前平台没有配置图片接口路径。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  const headers = await mediaHeaders(hostCall, config);
  const body = await httpJson(hostCall, joinUrl(config.baseUrl, config.imagePath), 'POST', headers, imagePayload(config, args), 60);
  const asset = extractImage(body);
  if (asset.base64) {
    const extension = asset.mimeType === 'image/jpeg' ? 'jpg' : asset.mimeType === 'image/webp' ? 'webp' : 'png';
    const assetId = Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 8);
    const savedPath = 'data://assets/' + assetId;
    const chunkSize = 480 * 1024;
    let writtenParts = 0;
    try {
      await hostCall('host.fs.mkdir', { path: 'data://assets' });
      for (let offset = 0; offset < asset.base64.length; offset += chunkSize) {
        await hostCall('host.fs.write', { path: savedPath + '.part' + String(writtenParts).padStart(4, '0'), content: asset.base64.slice(offset, offset + chunkSize) });
        writtenParts += 1;
      }
      await hostCall('host.fs.write', { path: savedPath + '.meta.json', content: JSON.stringify({ mimeType: asset.mimeType, extension, chunks: writtenParts, encoding: 'base64' }) });
      delete asset.base64;
      asset.path = savedPath;
      asset.storage = 'chunked-base64';
      asset.chunks = writtenParts;
    } catch {
      for (let index = 0; index < writtenParts; index += 1) await hostCall('host.fs.delete', { path: savedPath + '.part' + String(index).padStart(4, '0') }).catch(() => {});
      await hostCall('host.fs.delete', { path: savedPath + '.meta.json' }).catch(() => {});
      fail('图片已返回，但素材目录写入失败；已清理本次部分文件，请检查可用空间后重试。', 'IMAGE_STORAGE_LIMIT');
    }
  }
  return { provider: config.providerId, model: config.imageModel, asset, prompt: args.prompt };
}

async function generateVideo(args, hostCall) {
  const storedConfig = await readConfig(hostCall, cleanText(args.profileId));
  const config = applySelectedMediaModel(storedConfig, 'video', args.model);
  if (!config.videoModel) fail('当前媒体档案未配置有效视频模型 ID。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  if (!config.videoCreatePath) fail('当前平台没有可用的视频接口；可切换豆包/火山方舟、Meta Muse 或自定义接口。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  const headers = await mediaHeaders(hostCall, config);
  const endpoint = joinUrl(config.baseUrl, config.videoCreatePath);
  const payload = videoPayload(config, args);
  const explicitSize = cleanText(args.size);
  const candidates = explicitSize ? [explicitSize] : videoSizeCandidates(config);
  let body;
  let lastError;
  for (let index = 0; index < candidates.length; index += 1) {
    if ('resolution' in payload) payload.resolution = candidates[index];
    else payload.size = candidates[index];
    try {
      body = await httpJson(hostCall, endpoint, 'POST', headers, payload, 60);
      lastError = null;
      break;
    } catch (error) {
      lastError = error;
      const sizeRejected = [400, 422].includes(Number(error?.status)) && /size|尺寸|分辨|resolution/i.test(String(error?.message || ''));
      if (!sizeRejected || index === candidates.length - 1) throw error;
    }
  }
  if (!body) throw lastError || new Error('视频平台没有返回有效响应。');
  const task = extractTask(body);
  return { provider: config.providerId, model: config.videoModel, profileId: config.profileId || 'default', task, prompt: args.prompt };
}

async function videoStatus(args, hostCall) {
  const taskId = requiredText(args.taskId, 'taskId', 300);
  const config = await readConfig(hostCall, cleanText(args.profileId));
  if (!config.videoStatusPath) fail('当前平台没有配置视频状态接口路径。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  const endpoint = config.videoStatusPath.replace(/\{id\}/g, encodeURIComponent(taskId));
  const body = await httpJson(hostCall, joinUrl(config.baseUrl, endpoint), 'GET', await mediaHeaders(hostCall, config), undefined, 45);
  const task = extractTask(body, taskId);
  const normalized = /^(success|successful|succeed|succeeded|completed|done|finished)$/.test(task.status) ? 'succeeded' : task.status;
  return { provider: config.providerId, profileId: config.profileId || 'default', taskId, status: normalized, url: task.url || '', urlExpiresInHours: task.url ? 24 : null, expiresInDays: 7 };
}

async function testMediaProvider(args, hostCall) {
  const profileId = cleanText(args.profileId);
  const config = profileId ? await readConfig(hostCall, profileId) : safeProviderConfig(args);
  if (!config.baseUrl) fail('当前档案没有 Base URL。', 'MEDIA_PROVIDER_NOT_CONFIGURED');
  let payload;
  try { payload = await fetchModelListPayload(config, hostCall); }
  catch (error) {
    if (error.status === 401 || error.status === 403) fail('模型接口鉴权失败；请检查 API Key、权限和 Base URL。', 'MEDIA_PROVIDER_AUTH_FAILED');
    if ([404, 405].includes(error.status)) fail('模型接口地址不存在；已自动尝试常见的 /models 和 /v1/models 格式。请检查 Base URL 或在高级接口路径中调整模型列表路径。', 'MEDIA_MODELS_ENDPOINT_NOT_FOUND');
    throw error;
  }
  const models = Array.isArray(payload) ? payload : payload?.data || payload?.models || payload?.items;
  if (!Array.isArray(models)) fail('模型列表接口未返回可识别的数据。请检查接口路径或手动填写模型 ID。', 'MEDIA_MODELS_RESPONSE_INVALID');
  return { ok: true, status: 200, models: models.length, message: `模型接口可用，读取到 ${models.length} 个模型。测试未提交图片或视频生成任务。` };
}

function status() {
  return {
    id: manifest.id,
    name: '鲸影',
    version: manifest.version,
    modelAccess: true,
    providers: Object.values(PRESETS).map(({ id, name, kind, capabilities }) => ({ id, name, kind, capabilities })),
    behavior: '生成文本结构、图片和视频任务；API Key 仅保存在 AiCode 加密存储，不读取浏览器 Cookie，不伪造第三方登录。'
  };
}

async function dispatch(method, handler, args, hostCall) {
  if (method !== 'tool.invoke' && method !== 'ui.invoke') fail('不支持的方法：' + method, 'METHOD_UNKNOWN');
  if (!args || typeof args !== 'object' || Array.isArray(args)) fail('args 应为对象');
  switch (handler) {
    case 'tools.generate': return generate(args, hostCall);
    case 'tools.prepareStory': return prepareStory(args, hostCall);
    case 'tools.prepareStoryRepair': return prepareStoryRepair(args);
    case 'tools.validateStoryResponse': return validateStoryResponse(args);
    case 'tools.normalizeStory': return normalizeStory(args);
    case 'tools.listTextModels': return listTextModels(hostCall);
    case 'tools.getTextModelSelection': return getTextModelSelection(hostCall);
    case 'tools.saveTextModelSelection': return saveTextModelSelection(args, hostCall);
    case 'tools.saveMediaProfile': return saveMediaProfile(args, hostCall);
    case 'tools.fetchMediaModels': return fetchMediaModels(args, hostCall);
    case 'tools.saveMediaSelection': return saveMediaSelection(args, hostCall);
    case 'tools.readImageAsset': return readImageAsset(args, hostCall);
    case 'tools.status': return status();
    case 'tools.getMediaConfig': return getMediaConfig(hostCall);
    case 'tools.saveMediaConfig': return saveMediaConfig(args, hostCall);
    case 'tools.generateImage': return generateImage(args, hostCall);
    case 'tools.generateVideo': return generateVideo(args, hostCall);
    case 'tools.videoStatus': return videoStatus(args, hostCall);
    case 'tools.testMediaProvider': return testMediaProvider(args, hostCall);
    default: fail('未知 handler：' + handler, 'METHOD_UNKNOWN');
  }
}

function serve() {
  let sequence = 0;
  const pending = new Map();
  const write = message => process.stdout.write(JSON.stringify(message) + '\n');
  const hostCall = (method, params) => new Promise((resolve, reject) => {
    const id = 'host-' + (++sequence);
    const timer = setTimeout(() => { pending.delete(id); reject(new Error('宿主调用超时：' + method)); }, 600000);
    pending.set(id, { resolve, reject, timer });
    write({ jsonrpc: '2.0', id, method, params });
  });
  const input = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
  input.on('line', line => {
    let request;
    try { request = JSON.parse(line); } catch { write({ jsonrpc: '2.0', id: null, error: { code: 'PARSE_ERROR', message: '无效 JSON' } }); return; }
    if (!request || typeof request !== 'object' || Array.isArray(request)) { write({ jsonrpc: '2.0', id: null, error: { code: 'INVALID_REQUEST', message: '请求应为对象' } }); return; }
    if (!request.method) {
      const item = pending.get(request.id);
      if (item) { clearTimeout(item.timer); pending.delete(request.id); request.error ? item.reject(new Error(String(request.error.message || '宿主调用失败'))) : item.resolve(request.result); }
      return;
    }
    if (!Object.hasOwn(request, 'id')) return;
    Promise.resolve().then(() => dispatch(request.method, request.params?.handler, request.params?.args ?? {}, hostCall))
      .then(result => write({ jsonrpc: '2.0', id: request.id, result }))
      .catch(error => write({ jsonrpc: '2.0', id: request.id, error: { code: error.code || 'PLUGIN_ERROR', message: error.message } }));
  });
  input.on('close', () => {
    for (const item of pending.values()) { clearTimeout(item.timer); item.reject(new Error('宿主连接已关闭')); }
    pending.clear();
  });
}

module.exports = { PRESETS, safeProviderConfig, modelListPaths, fetchModelListPayload, normalizeBaseUrl, normalizeApiKey, applySelectedMediaModel, joinUrl, httpJson, imagePayload, videoPayload, status, generate, prepareStory, prepareStoryRepair, validateStoryResponse, normalizeStory, listTextModels, getTextModelSelection, saveTextModelSelection, saveMediaProfile, fetchMediaModels, saveMediaSelection, readImageAsset, normalizePack, parseJson, modelPrompt, getMediaConfig, saveMediaConfig, testMediaProvider, generateImage, generateVideo, videoStatus, dispatch };
if (require.main === module) serve();
