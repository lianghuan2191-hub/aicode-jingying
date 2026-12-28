function $(id) { return document.getElementById(id); }
var jj = {config:{},history:[],tasks:[]};
let mode = 'video', activeRegionPlatform = '', submitting = false, review = null, loadId = 0;
const choices = {}, sizes = {}, sections = ['workspace','create','records','platforms','services','tools'];
function cancelReview() {
  review = null;
  $('review').hidden = true;
}
function navigate(section, preserveReview = false) {
  if (!preserveReview) cancelReview();
  for (const name of sections) {
    $(name).hidden = name !== section;
    const nav = $('nav-'+name);
    if (nav) {
      if (name === section) nav.setAttribute('aria-current','page');
      else nav.removeAttribute('aria-current');
    }
  }
  window.scrollTo(0,0);
}
function profiles() { return (jj.config?.[mode]?.profiles || []).filter(p => p.endpoint); }
function selectedProfile() { return profiles().find(p => 'custom:'+p.id === $('genPlatform').value); }
function useProfile(kind,id) { chooseService(kind,'custom:'+id); }
function chooseService(kind,id) {
  choices[mode] = $('genPlatform').value;
  sizes[mode] = $('customSize').value;
  mode = kind;
  $('customSize').value = sizes[kind] || (kind === 'image' ? '1024x1024' : kind === 'audio' ? '' : '720P');
  renderGenSelect(id || choices[kind]);
  navigate('create');
}
function renderGenSelect(selection = $('genPlatform').value) {
  const sel = $('genPlatform');
  const nativeServices = mode === 'video' ? state.platforms.filter(p => p.canGenerate && p.configured) : [];
  const services = nativeServices.concat(profiles().map(p => ({id:'custom:'+p.id,name:'自定义 · '+p.name})));
  sel.innerHTML = services.map(p => `<option value="${esc(p.id)}">${esc(p.name)}</option>`).join('');
  if (services.some(p=>p.id===selection)) sel.value = selection;
  else if (profiles().some(p=>p.id===jj.config[mode]?.activeId)) sel.value = 'custom:'+jj.config[mode].activeId;
  if (!sel.value && nativeServices.length) sel.value=nativeServices[0].id;
  updateGenerationControls();
}
function countPrompt() { $('count').textContent = $('prompt').value.length+' / '+$('prompt').maxLength; }
function updateGenerationControls() {
  cancelReview();
  const story = mode === 'story', image = mode === 'image', audio = mode === 'audio', p = selectedProfile();
  const ready = !!$('genPlatform').value, native = ready && !p && mode === 'video';
  for (const kind of ['video','image','audio','story']) $('mode-'+kind).setAttribute('aria-pressed',String(mode===kind));
  if (!p && mode==='video') updateNative();
  else {
    $('prompt').maxLength = story ? 20000 : 40000;
    $('btnGen').disabled = submitting || (!story && !p);
    $('genPlatform').disabled = !ready;
  }
  $('btnGen').textContent = story ? '追加到聊天输入框' : audio ? '生成音频' : image ? '生成图片' : '生成视频';
  $('promptTitle').textContent = story ? '故事想法' : audio ? '旁白、对白或音效描述' : '画面描述';
  $('prompt').placeholder = story ? '写下人物、事件和结局…' : audio ? '输入要合成的对白、旁白或音效描述…' : image ? '写下主体、构图和光线…' : '写下主体、动作和镜头运动…';
  $('setupText').textContent = audio
    ? '先到“接口”页选择“音频”，新增音频 API 并填写地址、Key 和模型；需要返回音频 URL 或 base64。'
    : image
      ? '先到“接口”页点“新增”，填写图片接口地址并保存 Key；可以点“加载模型”帮你选择模型。'
      : '选择一个视频平台，或到“接口”页添加自己的视频服务。';
  $('toService').textContent = audio ? '添加音频接口' : image ? '添加图片接口' : '添加自定义视频接口';
  $('toPlatform').textContent = '选择内置视频平台';
  $('fee').textContent = audio ? '音频生成按所选服务计费。未配置音频接口时，先去“接口”页添加音频 API。' : '生成可能收费，按所选服务计费。';
  $('customModel').textContent = p ? '当前模型：' + (p.model || '接口默认模型') : (audio ? '请选择一个音频接口' : '请选择接口');
  $('framesHint').textContent = $('genModel').value === 'viduq3-pro-fast' ? '首帧必填' : '可选';
  const visible = {serviceWrap:ready,nativeSettings:native,limits:native,frames:native&&!$('imageUrl').disabled,
    lastWrap:!$('lastFrameUrl').disabled,audioWrap:!$('genAudio').disabled,durationWrap:!$('genDuration').disabled,
    customSettings:!!p,sourceWrap:p&&!image&&!audio,refs:p&&image,secondsWrap:!image,amountWrap:image,sizeWrap:!audio,voiceWrap:audio,formatWrap:audio,labels:!story,
    setup:!story&&!ready,toPlatform:!image&&!audio,toService:!story,storyHelp:story,fee:!story,submitArea:story||ready,copyDraft:story};
  for (const [id,show] of Object.entries(visible)) $(id).hidden = !show;
  countPrompt();
}
async function load() {
  const id = ++loadId;
  $('refreshLabel').textContent = '刷新中';
  const [a,b] = await Promise.allSettled([invoke('ui.state'),invoke('jingju.tools.status')]);
  if (id !== loadId) return;
  const errors = [a,b].filter(r=>r.status==='rejected').map(r=>r.reason.message);
  try {
    if (a.status==='fulfilled') Object.assign(state,a.value);
    if (b.status==='fulfilled') { jj.config=b.value.config||{}; jj.history=b.value.history||[]; jj.tasks=jj.history; }
    renderPlatforms(); renderGenSelect(); renderTasks(); renderServices();
  } catch (e) { errors.push(e.message); }
  $('loadError').hidden = !errors.length;
  $('loadError').textContent = errors.join('\n');
  $('refreshLabel').textContent = '刷新';
}
async function draft(copy) {
  const idea = $('prompt').value.trim();
  if (!idea) return toast('请填写故事想法');
  const text = '\n请将以下想法整理为分镜，列出镜头编号、时长、画面、运镜和对白。只写分镜，不生成素材。\n'+idea;
  try {
    if (copy) await window.aicode.clipboard.write(text);
    else if ((await window.aicode.chat.setDraft(text,{append:true}))?.accepted === false) throw Error();
    toast(copy ? '已复制分镜需求' : '已追加到输入框，请检查后手动发送');
  } catch { toast(copy ? '复制失败' : '无法写入当前聊天，请复制分镜需求'); }
}
function previewCustom(p) {
  const args = {profile_id:p.id,prompt:$('prompt').value.trim(),size:$('customSize').value.trim()};
  if (!args.prompt) return toast('请输入提示词');
  if (!args.size && mode !== 'audio') return toast('请填写输出尺寸');
  for (const key of ['episode','scene','shot']) {
    const value = $(key+'Id').value.trim();
    if (value) args[key+'_id'] = value;
  }
  if (mode==='video') {
    const sourceImage = $('sourceImage').value.trim();
    if (sourceImage) args.source_image = sourceImage;
    args.seconds = Number($('seconds').value);
    if (!(args.seconds>0 && args.seconds<=120)) return toast('时长应大于 0 且不超过 120 秒');
  } else if (mode==='audio') {
    args.seconds = Number($('seconds').value);
    args.voice = $('voice').value.trim();
    args.format = $('audioFormat').value;
    if (!(args.seconds>0 && args.seconds<=120)) return toast('音频时长应大于 0 且不超过 120 秒');
  } else {
    args.n = Number($('amount').value);
    args.image_urls = $('refImages').value.split('\n').map(s=>s.trim()).filter(Boolean);
    if (args.image_urls.length>10) return toast('最多 10 张参考图');
  }
  review = {kind:mode,args};
  $('reviewText').textContent = [p.name,p.model,args.size || args.format || '',args.seconds ? args.seconds+' 秒' : args.n ? args.n+' 张' : '',args.voice ? '音色：'+args.voice : '',args.prompt,args.source_image || (args.image_urls || []).join('\n'),jj.config[mode]?.failover ? '已开启备用接口切换' : '', '确认后将提交给生成服务，可能收费。'].filter(Boolean).join('\n');
  $('review').hidden = false;
  $('create').hidden = false;
  navigate('create', true);
  $('reviewTitle').focus();
}
async function confirmCustom() {
  if (!review || submitting) return;
  const {kind,args} = review;
  cancelReview();
  submitting = $('btnGen').disabled = true;
  $('receipt').hidden = false;
  $('genOut').textContent = '正在提交…';
  args.prompt_approved = true;
  if (kind==='video' && args.source_image) args.source_selected = true;
  try {
    const r = await invoke(kind==='video' ? 'jingju.tools.generateVideo' : kind==='audio' ? 'jingju.tools.generateAudio' : 'jingju.tools.generateImage',args);
    $('genOut').textContent = [r.status,r.id,r.message,r.error,...(r.files||[])].filter(Boolean).join('\n');
  } catch (e) { $('genOut').textContent = e.message+'。请先查看任务记录，避免重复提交。'; }
  finally { await load(); submitting = false; updateGenerationControls(); }
}
for (const section of sections) { const nav = $('nav-'+section); if (nav) nav.addEventListener('click',()=>navigate(section)); }
for (const id of ['mode-video','mode-image','mode-audio','mode-story']) $(id).addEventListener('click',()=>chooseService(id.slice(5)));
$('toService').addEventListener('click',()=>{
  navigate('services');
  $('edit-'+(mode==='video'?'video':mode==='audio'?'audio':'image')).click();
});
for (const [id,target] of Object.entries({newTask:'create',seeTasks:'records',recent:'records',goApi:'services',toPlatform:'platforms'})) $(id).addEventListener('click',()=>navigate(target));
$('btnReload').addEventListener('click',load);
$('nav-workspace')?.addEventListener('click',()=>{ navigate('workspace'); window.renderWorkspace?.(); });
window.renderWorkspace?.();
$('platformSearch').addEventListener('input',filterPlatforms);
$('platformFilter').addEventListener('change',filterPlatforms);
for (const id of ['genPlatform','genModel']) $(id).addEventListener('change',updateGenerationControls);
for (const id of ['imageUrl','lastFrameUrl']) $(id).addEventListener('input',updateGenerationControls);
document.addEventListener('input',cancelReview);
document.addEventListener('change',cancelReview);
$('prompt').addEventListener('input',()=>{ if (review) cancelReview(); countPrompt(); });
$('example').addEventListener('click',()=>{
  if ($('prompt').value && !window.confirm('用示例替换当前内容？')) return;
  $('prompt').value = mode==='story' ? '灯塔守夜人收到一封来自明天的信。' : '晨雾中的海岸，白色灯塔映着金色日光'+(mode==='video'?'，镜头沿海面缓缓推进。':'，水彩插画。');
  cancelReview(); countPrompt();
});
  $('btnGen').addEventListener('click',()=>{
    if (submitting) return;
    if (mode==='story') return draft(false);
    const p = selectedProfile();
    if (p) previewCustom(p);
    else if (mode==='video') return submitNative();
  });
$('copyDraft').addEventListener('click',()=>draft(true));
$('confirmGen').addEventListener('click',confirmCustom);
$('cancelGen').addEventListener('click',cancelReview);
if (!window.aicode?.invoke) $('noBridge').hidden = false;
else {
  $('app').hidden = false;
  $('customSize').value = '720P';
  $('voice').value = '';
  $('audioFormat').value = 'mp3';
  Promise.resolve(window.aicode.ui?.onBack?.(()=>{
    if (review) cancelReview();
    else if ($('create').hidden) navigate('create');
    else return false;
    return true;
  })).catch(()=>{});
  load();
}
