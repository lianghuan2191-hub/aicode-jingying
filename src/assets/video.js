function modelOptions(platform) {
  if (platform === 'minimax') return document.getElementById('genRegion').value === 'global'
    ? ['MiniMax-H3', 'MiniMax-H3-Highspeed', 'MiniMax-H3-Lite', 'MiniMax-H3-Max', 'MiniMax-H3-Max-Turbo', 'MiniMax-H3-MG', 'MiniMax-H3-NC']
    : ['MiniMax-H3', 'MiniMax-H3-Max'];
  if (platform === 'vidu') return ['viduq3-turbo', 'viduq3-pro-fast', 'viduq3-pro'];
  if (platform === 'agnes') return ['agnes-video-2.5-flash'];
  if (platform === 'runninghub-cn' || platform === 'runninghub-ai') return ['seedance-2.0-global'];
  if (platform === 'zhipu') return ['cogvideox-flash'];
  if (platform === 'doubao') return ['doubao-seedance-2-5-260628', 'doubao-seedance-2-5-flash-261115', 'doubao-seedance-2-0-260128', 'doubao-seedance-2-0-fast-260128', 'doubao-seedance-2-0-mini-260615'];
  if (platform === 'wanx') return ['wan3.0-video', 'wan3.0-video-prime'];
  return ['wanx3.0'];
}

function resolutionOptions(platform, model) {
  if (platform === 'zhipu') return ['720x480', '1024x1024', '1280x960', '960x1280', '1920x1080', '1080x1920', '2048x1080', '3840x2160'];
  if (platform === 'minimax') {
    if (model === 'MiniMax-H3') return ['768P', '2K'];
    if (model === 'MiniMax-H3-Max' && document.getElementById('genRegion').value === 'cn') return ['768P'];
    return ['480P', '768P'];
  }
  if (platform === 'vidu') return model === 'viduq3-pro-fast' ? ['720p', '1080p'] : ['540p', '720p', '1080p'];
  if (platform.indexOf('runninghub-') === 0) return ['480p', '720p', '1080p'];
  if (platform === 'agnes') return ['720P'];
  if (platform === 'doubao') return model === 'doubao-seedance-2-5-260628' || model === 'doubao-seedance-2-0-260128' ? ['480p', '720p', '1080p', '4k'] : ['480p', '720p'];
  if (platform === 'wanx') return ['480P', '720P', '1080P'];
  return ['480P', '720P'];
}

function taskMessage(result) {
  if (result.status === 'RECORD_ERROR') return '任务已创建，本地保存失败。任务 ID：' + (result.taskId || '未返回') + '。' + (result.message || '请保留任务 ID，不要重复提交生成。');
  if (result.status === 'SUCCESS') return result.cached ? '已复用本地成片。' : '成片已下载到本地。';
  if (result.status === 'POLL_ERROR') return '查询失败，可重试：' + (result.message || '请稍后再试');
  if (result.status === 'DOWNLOAD_ERROR') return '下载失败，可重试下载：' + (result.message || '请稍后再试');
  if (result.status === 'FAIL' || result.ok === false) return '生成失败：' + (result.message || '平台未提供原因');
  return '任务仍在处理，稍后可继续查询。';
}


function updateNative() {
  var platform = $('genPlatform').value;
  var regionSelect = $('genRegion');
  var selectedRegion = platform === 'vidu' ? state.viduRegion : platform === 'wanx' ? state.wanxRegion : state.minimaxRegion;
  var regionSwitching = activeRegionPlatform !== platform;
  var currentRegion = regionSelect.value;
  if (['minimax', 'vidu'].includes(platform) && regionSwitching) regionSelect.value = selectedRegion || 'cn';
  if (platform === 'wanx' && regionSwitching) regionSelect.value = selectedRegion || 'cn-beijing';
  activeRegionPlatform = platform;
  var info = state.platforms.find(function (item) { return item.id === platform; });
  var workspaceReady = platform !== 'wanx' || Boolean(state.wanxWorkspaceId);
  var available = Boolean(info && info.canGenerate && info.configured);
  var capabilities = info && info.capabilities || {};
  $('genPlatform').disabled = !available;
  $('btnGen').disabled = !available || !workspaceReady || submitting;
  $('imageUrl').disabled = !available || !capabilities.frameInputs;
  $('lastFrameUrl').disabled = !available || !capabilities.keyframeInputs;
  $('genAudio').disabled = !available || !capabilities.audioControl;
  var modelSelect = $('genModel');
  var selectedModel = modelSelect.value;
  modelSelect.innerHTML = modelOptions(platform).map(function (model) {
    return '<option value="' + esc(model) + '">' + esc(model) + '</option>';
  }).join('');
  if (Array.prototype.some.call(modelSelect.options, function (option) { return option.value === selectedModel; })) modelSelect.value = selectedModel;
  var viduFast = platform === 'vidu' && modelSelect.value === 'viduq3-pro-fast';
  $('lastFrameUrl').disabled = !available || !capabilities.keyframeInputs || viduFast;
  var hasFrame = !$('imageUrl').disabled && ($('imageUrl').value.trim() || $('lastFrameUrl').value.trim());
  var promptLimit = platform === 'zhipu' ? 512 : platform === 'libtv' ? 2000 : platform === 'minimax' ? 7000
    : platform === 'vidu' && modelSelect.value === 'viduq3-turbo' && !hasFrame ? 5000 : 20000;
  $('prompt').maxLength = promptLimit;
  var resolutionSelect = $('genResolution');
  var oldResolution = resolutionSelect.value;
  resolutionSelect.innerHTML = resolutionOptions(platform, modelSelect.value).map(function (value) { return '<option value="' + esc(value) + '">' + esc(value) + '</option>'; }).join('');
  if (Array.prototype.some.call(resolutionSelect.options, function (option) { return option.value === oldResolution; })) resolutionSelect.value = oldResolution;
  $('regionWrap').hidden = !['minimax', 'vidu', 'wanx'].includes(platform);
  var regionOptions = platform === 'wanx'
    ? [{value:'cn-beijing',label:'北京'}, {value:'ap-southeast-1',label:'新加坡'}, {value:'ap-northeast-1',label:'日本东京'}, {value:'eu-central-1',label:'德国法兰克福'}, {value:'us-east-1',label:'美国弗吉尼亚'}, {value:'cn-hongkong',label:'中国香港'}]
    : [{value:'cn',label:'中国区'}, {value:'global',label:'国际区'}];
  regionSelect.innerHTML = regionOptions.map(function (item) { return '<option value="' + item.value + '">' + item.label + '</option>'; }).join('');
  var regionToKeep = regionSwitching ? selectedRegion : currentRegion;
  if (regionOptions.some(function (item) { return item.value === regionToKeep; })) regionSelect.value = regionToKeep;
  $('regionLabel').textContent = platform === 'vidu' ? 'Vidu API 区域（API Key 需与地区一致）' : platform === 'wanx' ? '百炼地域（需与 API Key 和业务空间一致）' : 'MiniMax API 区域（API Key 需与地区一致）';
  $('wanxWorkspaceWrap').hidden = platform !== 'wanx';
  $('wanxWorkspaceId').value = state.wanxWorkspaceId || '';
  var aspectSelect = $('genAspect');
  aspectSelect.disabled = !available || platform === 'zhipu' || (['doubao', 'wanx'].includes(platform) && Boolean(hasFrame));
  if (['doubao', 'wanx'].includes(platform) && hasFrame) aspectSelect.value = 'adaptive';
  var aspectOptions = { zhipu: ['16:9', '9:16', '1:1', '4:3', '3:4'], vidu: ['16:9', '9:16', '1:1', '4:3', '3:4'], minimax: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], 'runninghub-cn': ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], 'runninghub-ai': ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16'], doubao: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'], wanx: ['21:9', '16:9', '4:3', '1:1', '3:4', '9:16', 'adaptive'], libtv: ['16:9', '9:16', '1:1'] };
  Array.prototype.forEach.call(aspectSelect.options, function (option) {
    option.hidden = aspectOptions[platform] ? aspectOptions[platform].indexOf(option.value) < 0 : false;
  });
  if (aspectSelect.selectedOptions.length && aspectSelect.selectedOptions[0].hidden) aspectSelect.value = '16:9';
  var maxModel = ['MiniMax-H3-Max', 'MiniMax-H3-Max-Turbo'].includes(modelSelect.value);
  var limits = platform === 'minimax' ? (maxModel ? modelSelect.value + '：5–15 秒、' + resolutionOptions(platform, modelSelect.value).join('/') + '，不支持 2K。' : modelSelect.value === 'MiniMax-H3' ? 'MiniMax-H3：4–15 秒、768P/2K。' : modelSelect.value + '：4–15 秒，仅 480P/768P。') + '图像输入时比例自适应。'
    : platform === 'doubao' ? (modelSelect.value.indexOf('2-0-') >= 0 ? 'Seedance 2.0：4–15 秒。' : 'Seedance 2.5：4–30 秒。') + '支持文生、首帧和首尾帧；按模型支持分辨率。'
    : platform === 'wanx' ? '万相 Wan 3.0：2–30 秒，支持文生、首帧、首尾帧和音频开关。需填写百炼业务空间 ID。'
    : platform === 'vidu' ? (viduFast ? 'Vidu Q3 Pro Fast：仅支持单张首帧图生视频、720p/1080p。' : 'Vidu Q3：1–16 秒；首尾帧模式需要两张公开 HTTPS 图片。')
    : platform.indexOf('runninghub-') === 0 ? 'Seedance 2.0：4–15 秒；首尾帧输入可选；图片须公开 HTTPS。'
    : platform === 'agnes' ? 'Agnes Video 2.5 Flash：4–12 秒，支持首帧和尾帧；Flash 固定 720P。'
    : platform === 'zhipu' ? '智谱 CogVideoX-Flash：文生或单张图片输入，提示词最多 512 字符；比例由输出分辨率决定；当前 API schema 未暴露时长参数。'
    : platform === 'libtv' ? 'LibTV 网页会话适配仅文生视频，额度/费用以账号页面为准。'
    : '该平台仅提供网页入口，不能通过此表单直接生成。';
  $('generationCapability').textContent = platform === 'wanx' && !workspaceReady ? '请先填写并保存百炼业务空间 ID，再生成视频。' : !available ? '暂无可生成的平台，请先在下方配置 API Key 或支持的登录态，然后刷新状态。' : limits +
    (info && !info.officialApi ? ' 该适配不代表平台官方支持。' : '') +
    (info && info.quota ? ' 费用/额度说明：' + info.quota : '') + ' 提示词上限 ' + promptLimit + ' 字符。';
  var duration = $('genDuration');
  duration.disabled = !available || platform === 'zhipu';
  duration.min = platform === 'minimax' && maxModel ? '5' : ['minimax', 'runninghub-cn', 'runninghub-ai', 'doubao'].includes(platform) ? '4' : platform === 'wanx' ? '2' : platform === 'agnes' ? '4' : '1';
  duration.max = platform === 'doubao' && modelSelect.value.indexOf('2-0-') >= 0 ? '15' : ['minimax', 'runninghub-cn', 'runninghub-ai'].includes(platform) ? '15' : platform === 'agnes' ? '12' : ['doubao', 'wanx'].includes(platform) ? '30' : '16';
  duration.step = '1';
  if (Number(duration.value) < Number(duration.min) || Number(duration.value) > Number(duration.max)) duration.value = '5';
}

async function submitNative() {
  const btn = $('btnGen'), out = $('genOut');
  var platform = $('genPlatform').value;
  var info = state.platforms.find(function (item) { return item.id === platform; });
  if (!info || !info.canGenerate || !info.configured) { toast('请先配置可生成的平台'); return; }
  var prompt = $('prompt').value.trim();
  var aspect = $('genAspect').value;
  var duration = Number($('genDuration').value);
  var imageUrl = $('imageUrl').disabled ? '' : $('imageUrl').value.trim();
  var lastFrameUrl = $('lastFrameUrl').disabled ? '' : $('lastFrameUrl').value.trim();
  var resolution = $('genResolution').value;
  var model = $('genModel').value;
  var region = $('genRegion').value;
  if (!prompt) { toast('请输入提示词'); return; }
  if (platform === 'vidu' && model === 'viduq3-pro-fast' && !imageUrl) { toast('Vidu Q3 Pro Fast 必须提供单张首帧图片'); return; }
  var promptLimit = platform === 'zhipu' ? 512 : platform === 'libtv' ? 2000 : platform === 'minimax' ? 7000
    : platform === 'vidu' && model === 'viduq3-turbo' && !imageUrl ? 5000 : 20000;
  if (prompt.length > promptLimit) { toast('当前模型提示词上限为 ' + promptLimit + ' 字符'); return; }
  var durationInput = $('genDuration');
  if (!durationInput.disabled && (!Number.isInteger(duration) || duration < Number(durationInput.min) || duration > Number(durationInput.max))) {
    toast('时长必须为 ' + durationInput.min + '–' + durationInput.max + ' 秒的整数');
    return;
  }
  if (imageUrl && (!/^https:\/\//i.test(imageUrl) || imageUrl.length > 4096)) { toast('首帧图片必须是公开 HTTPS URL'); return; }
  if (lastFrameUrl && (!/^https:\/\//i.test(lastFrameUrl) || lastFrameUrl.length > 4096)) { toast('尾帧图片必须是公开 HTTPS URL'); return; }
  if (lastFrameUrl && !imageUrl && ['vidu', 'runninghub-cn', 'runninghub-ai', 'wanx'].includes(platform)) { toast('该平台的首尾帧模式需要同时填写首帧和尾帧'); return; }
  if (!['zhipu', 'minimax', 'vidu', 'runninghub-cn', 'runninghub-ai', 'agnes', 'doubao', 'wanx'].includes(platform) && (imageUrl || lastFrameUrl)) { toast('当前平台适配不支持首帧/尾帧输入'); return; }
  if (platform === 'wanx' && !state.wanxWorkspaceId) { toast('请先保存百炼业务空间 ID'); return; }
  if (platform === 'zhipu' && lastFrameUrl) { toast('智谱 CogVideoX-Flash 适配只支持单张首帧'); return; }
  var args = { platform: platform, prompt: prompt, size: resolution, model: model };
  var episodeId = $('episodeId').value.trim();
  var sceneId = $('sceneId').value.trim();
  var shotId = $('shotId').value.trim();
  if (episodeId) args.episode_id = episodeId;
  if (sceneId) args.scene_id = sceneId;
  if (shotId) args.shot_id = shotId;
  if (!$('genAspect').disabled) args.aspect = aspect;
  if (!$('genDuration').disabled) args.duration = duration;
  if (!$('genAudio').disabled) args.withAudio = $('genAudio').checked;
  if (['minimax', 'vidu', 'wanx'].includes(platform)) args.region = region;
  if (platform === 'wanx') args.workspaceId = state.wanxWorkspaceId;
  if (imageUrl) args.imageUrl = imageUrl;
  if (lastFrameUrl) args.lastFrameUrl = lastFrameUrl;
  var regionName = platform === 'wanx' ? region : ['minimax', 'vidu'].includes(platform) ? (region === 'global' ? '国际区（global）' : '中国区（cn）')
    : platform === 'runninghub-cn' ? '中国区（cn）' : platform === 'runninghub-ai' ? '国际区（global）' : info.region || '平台默认区域';
  var requestLabel = (info.name || platform) + ' · ' + regionName + ' · 模型 ' + model;
  $('receipt').hidden = false;
  submitting = true;
  btn.disabled = true;
  out.textContent = requestLabel + '：正在提交任务…';
  try {
    var r = await invoke('ui.generate', args);
    if (r.status === 'SUCCESS') {
      out.innerHTML = esc(requestLabel) + '：完成<div class="mono">' + esc(r.path || r.files && r.files[0] || r.url) + '</div>';
      toast('视频已生成');
      await load();
    } else if (r.status === 'PROCESSING') {
      out.textContent = requestLabel + '：任务已创建：' + String(r.taskId || '') + '（' + String(r.mode || 'text-to-video') + ' / ' + String(r.model || '') + '）。可在「任务记录」点击查询进度；聊天工具 poll 可查询后发送成片。';
      await load();
    } else if (r.reason === 'NO_PUBLIC_API') {
      out.textContent = requestLabel + '：' + r.message + ' 注册入口：' + r.register;
    } else {
      out.textContent = requestLabel + '：' + taskMessage(r);
      await load();
    }
  } catch (e) {
    out.textContent = requestLabel + '：生成失败：' + e.message;
  } finally {
    submitting = false;
    updateGenerationControls();
  }
}
