(() => {
  'use strict';

  function loadTheme() {
    try { return localStorage.getItem('jingying.theme') || 'dark'; } catch { return 'dark'; }
  }

  const state = {
    projects: [],
    project: null,
    episodeId: '',
    view: 'overview',
    shotIndex: 0,
    provider: null,
    textModels: { providers: [] },
    textSelection: { providerId: '', model: '' },
    mediaSelection: { image: { profileId: 'default', model: '' }, video: { profileId: 'default', model: '' } },
    editingMediaProfileId: 'default',
    mediaDraft: null,
    mediaApiKeyDraft: { profileId: '', origin: '', value: '' },
    generating: false,
    mediaBusy: false,
    batchRunning: false,
    saving: 0,
    projectsReadError: '',
    projectsWriteError: '',
    dirty: false,
    creating: false,
    storyTab: 'structure',
    theme: loadTheme()
  };
  const $ = id => document.getElementById(id);
  const text = (value, fallback = '') => value === undefined || value === null ? fallback : String(value);
  const list = value => Array.isArray(value) ? value : [];
  const bridge = () => {
    if (!window.aicode || typeof window.aicode.invoke !== 'function') throw new Error('请在 AiCode 的鲸影入口中打开此页面。');
    return window.aicode;
  };
  const call = (handler, args = {}) => bridge().invoke(handler, args);
  const messageOf = error => String(error?.message || error || '未知错误');
  const uid = prefix => prefix + '-' + Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 7);
  const esc = value => text(value).replace(/[&<>"']/g, char => ({ '&':'&amp;', '<':'&lt;', '>':'&gt;', '"':'&quot;', "'":'&#39;' }[char]));
  const safeFilePart = value => text(value, '鲸影项目').replace(/[\\/:*?"<>|\x00-\x1f]/g, '_').slice(0, 80) || '鲸影项目';

  function toast(message, error = false) {
    document.querySelector('.toast')?.remove();
    const node = document.createElement('div');
    node.className = 'toast';
    node.setAttribute('role', error ? 'alert' : 'status');
    if (error) node.style.borderColor = 'var(--jy-red)';
    node.textContent = message;
    document.body.append(node);
    setTimeout(() => node.remove(), 3500);
  }

  const workItems = new Map();
  let workCounter = 0;
  let saveQueue = Promise.resolve();

  function syncWorkIndicator() {
    const indicator = $('work-indicator');
    if (!indicator) return;
    const items = [...workItems.values()];
    const item = items[items.length - 1];
    indicator.hidden = !item;
    if (state.creating && item) {
      $('project-feedback').hidden = false;
      $('project-feedback').textContent = item.detail || item.label;
    }
    if (!item) return;
    $('work-label').textContent = item.label;
    $('work-detail').textContent = item.detail || '';
    $('work-detail').hidden = !item.detail;
    const percent = Number.isFinite(item.percent) ? Math.max(0, Math.min(100, Math.round(item.percent))) : null;
    $('work-percent').textContent = percent === null ? '处理中' : percent + '%';
    $('work-bar').style.width = percent === null ? '35%' : percent + '%';
    indicator.classList.toggle('is-indeterminate', percent === null);
  }

  function startWork(label, detail = '', percent = null) {
    const id = ++workCounter;
    workItems.set(id, { label, detail, percent });
    syncWorkIndicator();
    return {
      update(nextLabel, nextDetail, nextPercent) {
        const item = workItems.get(id);
        if (!item) return;
        if (nextLabel !== undefined) item.label = nextLabel;
        if (nextDetail !== undefined) item.detail = nextDetail;
        if (nextPercent !== undefined) item.percent = nextPercent;
        syncWorkIndicator();
      },
      finish(message = '', isError = false) {
        if (!workItems.has(id)) return;
        workItems.delete(id);
        syncWorkIndicator();
        if (message) toast(message, isError);
      }
    };
  }

  function projectBusy() {
    return state.generating || state.mediaBusy || state.batchRunning || state.saving > 0 || workItems.size > 0;
  }

  async function switchProject(project) {
    if (!project || project.id === state.project?.id) return;
    if (projectBusy()) { toast('当前项目仍在处理中，请等待当前操作完成后再切换。', true); return; }
    if (!await savePendingEdits()) return;
    state.project = project;
    state.episodeId = project.activeEpisodeId || project.episodes?.[0]?.id || '';
    state.view = 'overview';
    state.shotIndex = 0;
    render();
  }

  function assertProject(projectId) {
    if (state.project?.id !== projectId) throw new Error('项目已切换，已停止写回旧任务。');
  }

  let returnFocus = null;
  let activeModal = null;
  let guideOpen = false;
  let guideOpener = null;
  let confirmResolver = null;
  function focusModalClose(modal) {
    const close = modal?.querySelector('[data-close-dialog]');
    if (!close) return;
    try { close.focus({ preventScroll: true }); } catch { close.focus(); }
  }

  function openModal(id) {
    if (id === 'help-dialog') {
      const panel = $('help-dialog');
      if (!panel) return false;
      if (!guideOpen) guideOpener = document.activeElement instanceof HTMLElement ? document.activeElement : null;
      guideOpen = true;
      panel.hidden = false;
      const compactGuide = window.matchMedia('(max-width: 639px)').matches;
      panel.setAttribute('aria-modal', compactGuide ? 'false' : 'true');
      panel.setAttribute('aria-hidden', 'false');
      if (!compactGuide) {
        document.querySelector('.app-shell')?.setAttribute('inert', '');
        document.querySelector('.floating-glass-nav')?.setAttribute('inert', '');
      }
      const body = panel.querySelector('.dialog-body');
      if (body) body.scrollTop = 0;
      requestAnimationFrame(() => { if (guideOpen) focusModalClose(panel); });
      return true;
    }
    const modal = $(id);
    if (!modal || state.creating) return false;
    if (guideOpen) closeGuide();
    if (activeModal && activeModal !== modal) closeModal(activeModal);
    returnFocus = document.activeElement instanceof HTMLElement && !modal.contains(document.activeElement) ? document.activeElement : null;
    activeModal = modal;
    modal.hidden = false;
    document.querySelector('.app-shell')?.setAttribute('inert', '');
    document.querySelector('.floating-glass-nav')?.setAttribute('inert', '');
    modal.setAttribute('aria-hidden', 'false');
    document.body.classList.add('modal-open');
    document.body.dataset.modalOpen = 'true';
    const body = modal.querySelector('.dialog-body');
    if (body) body.scrollTop = 0;
    requestAnimationFrame(() => { if (activeModal === modal && !modal.hidden) focusModalClose(modal); });
    return true;
  }

  function closeModal(modal) {
    if (!modal || modal.hidden) return false;
    if (state.creating && modal.id === 'project-dialog') return true;
    const confirmation = modal.id === 'confirm-dialog' ? confirmResolver : null;
    if (confirmation) confirmResolver = null;
    modal.hidden = true;
    modal.setAttribute('aria-hidden', 'true');
    if (activeModal === modal) activeModal = null;
    const other = document.querySelector('.help-dialog:not([hidden])');
    if (!other) {
      document.body.classList.remove('modal-open');
      delete document.body.dataset.modalOpen;
      document.querySelector('.app-shell')?.removeAttribute('inert');
      document.querySelector('.floating-glass-nav')?.removeAttribute('inert');
    }
    const focus = returnFocus;
    returnFocus = null;
    if (!other && focus && document.contains(focus)) {
      requestAnimationFrame(() => {
        try { focus.focus({ preventScroll: true }); } catch { focus.focus(); }
      });
    }
    confirmation?.(false);
    return true;
  }

  function toggleGuide() {
    return guideOpen ? closeGuide() : openModal('help-dialog');
  }

  function closeGuide() {
    if (!guideOpen) return false;
    guideOpen = false;
    const panel = $('help-dialog');
    panel.hidden = true;
    panel.setAttribute('aria-hidden', 'true');
    document.querySelector('.app-shell')?.removeAttribute('inert');
    document.querySelector('.floating-glass-nav')?.removeAttribute('inert');
    panel.setAttribute('aria-modal', 'true');
    const focus = guideOpener;
    guideOpener = null;
    if (focus && document.contains(focus)) {
      requestAnimationFrame(() => {
        try { focus.focus({ preventScroll: true }); } catch { focus.focus(); }
      });
    }
    return true;
  }

  function closeGuideFromNavigation() {
    if (!guideOpen) return;
    guideOpen = false;
    const panel = $('help-dialog');
    panel.hidden = true;
    panel.setAttribute('aria-hidden', 'true');
    document.querySelector('.app-shell')?.removeAttribute('inert');
    document.querySelector('.floating-glass-nav')?.removeAttribute('inert');
    guideOpener = null;
  }

  function closeActiveModal() {
    if (guideOpen) return closeGuide();
    if (confirmResolver) { resolveConfirmation(false); return true; }
    return closeModal(activeModal);
  }

  function resolveConfirmation(accepted) {
    if (!confirmResolver) return;
    const resolve = confirmResolver;
    confirmResolver = null;
    closeModal($('confirm-dialog'));
    resolve(Boolean(accepted));
  }

  function confirmAction(message, confirmLabel = '确认删除') {
    if (confirmResolver) return Promise.resolve(false);
    $('confirm-message').textContent = message;
    $('confirm-accept').textContent = confirmLabel;
    return new Promise(resolve => {
      confirmResolver = resolve;
      if (!openModal('confirm-dialog')) {
        confirmResolver = null;
        resolve(false);
        return;
      }
      $('confirm-accept').focus({ preventScroll: true });
    });
  }

  function emptyProject() {
    return {
      id: uid('project'), title: '', style: '动态漫画 · 电影感', ratio: '9:16', targetSeconds: 60,
      novel: '', stage: 'import', createdAt: Date.now(), updatedAt: Date.now(), episodes: [], tasks: []
    };
  }

  function normalizeLocalReference(value) {
    if (!value) return null;
    if (typeof value === 'string') return { url: isReferenceUrl(value) ? value.trim() : '', path: value.startsWith('data://') ? value : '', storage: value.startsWith('data://') ? 'local' : 'url' };
    if (typeof value !== 'object') return null;
    return { ...value, url: isReferenceUrl(value.url) ? value.url.trim() : '', path: text(value.path).startsWith('data://') ? value.path : '', storage: value.storage || (text(value.path).startsWith('data://') ? 'local' : 'url') };
  }

  function ensurePackVisualFields(pack, project) {
    if (!pack || typeof pack !== 'object') return;
    pack.visualBible ||= { stylePrompt: `${project?.style || pack.style || '动态漫画'}，画面风格统一，角色与场景造型稳定。`, imageSelection: null, locked: false, lockedAt: 0, notes: '' };
    pack.visualBible.stylePrompt ||= `${project?.style || pack.style || '动态漫画'}，画面风格统一，角色与场景造型稳定。`;
    const ensure = (collection, type) => list(pack[collection]).forEach((item, index) => {
      item.id ||= `${type}-${index + 1}`;
      item.referencePrompt ||= '';
      item.referenceImages = list(item.referenceImages).filter(isReferenceUrl);
      item.referenceImage = normalizeLocalReference(item.referenceImage || item.imageAsset || item.referenceImageUrl);
      if (item.referenceImage?.url || item.referenceImage?.path) item.referenceLocked = item.referenceLocked !== false;
    });
    ensure('characters', 'character'); ensure('scenes', 'scene'); ensure('items', 'item');
    list(pack.shots).forEach(shot => { shot.referenceAssetIds = list(shot.referenceAssetIds); shot.items = list(shot.items); });
  }

  function collectLocalAssetPaths(value, paths = new Set()) {
    if (Array.isArray(value)) { value.forEach(item => collectLocalAssetPaths(item, paths)); return paths; }
    if (!value || typeof value !== 'object') return paths;
    const assetPath = text(value.path);
    if (assetPath.startsWith('data://assets/')) paths.add(assetPath);
    Object.values(value).forEach(item => collectLocalAssetPaths(item, paths));
    return paths;
  }

  async function removeLocalAssetPaths(paths) {
    const fs = bridge().fs;
    const failures = [];
    for (const assetPath of paths) {
      if (!/^data:\/\/assets\/[a-z0-9-]+$/i.test(assetPath)) { failures.push('拒绝清理格式异常的素材路径'); continue; }
      const baseName = assetPath.slice('data://assets/'.length);
      let entries = [];
      try { entries = (await fs.list('data://assets')).entries || []; }
      catch (error) { failures.push(messageOf(error)); continue; }
      const names = entries.map(entry => entry.name).filter(name => name === baseName + '.meta.json' || name.startsWith(baseName + '.part'));
      for (const name of names) {
        try { await fs.delete('data://assets/' + name); }
        catch (error) { failures.push(messageOf(error)); }
      }
    }
    return failures;
  }

  function normalizeProject(value) {
    const project = { ...emptyProject(), ...(value && typeof value === 'object' ? value : {}) };
    project.episodes = list(project.episodes).map((episode, index) => ({
      id: episode.id || uid('episode'), title: episode.title || `第${index + 1}集`, status: episode.status || 'draft',
      pack: episode.pack || null, source: text(episode.source), sourceInitialized: episode.sourceInitialized === true || episode.source !== undefined, updatedAt: episode.updatedAt || Date.now()
    }));
    project.activeEpisodeId = project.episodes.some(episode => episode.id === project.activeEpisodeId) ? project.activeEpisodeId : project.episodes[0]?.id || '';
    project.tasks = list(project.tasks).map(task => task.episodeId ? task : { ...task, episodeId: project.episodes[0]?.id || '' });
    project.productionJobs = list(project.productionJobs).map(job => job.episodeId ? job : { ...job, episodeId: project.episodes[0]?.id || '' });
    for (const job of project.productionJobs) {
      if (job.status === 'running') {
        job.status = 'paused';
        job.message = '上次生产已中断，确认后可从保存点继续。';
      }
      job.episodeId ||= project.episodes[0]?.id || '';
    }
    for (const episode of project.episodes) {
      ensurePackVisualFields(episode.pack, project);
      for (const shot of list(episode.pack?.shots)) {
        if (shot.imageAsset) delete shot.imageAsset.previewUrl;
        if (shot.videoAsset?.taskId && !shot.videoAsset.profileId) {
          const task = project.tasks.find(item => item.taskId === shot.videoAsset.taskId);
          shot.videoAsset.profileId = shot.productionState?.profileId || task?.profileId || 'default';
        }
      }
    }
    return project;
  }

  const projectPath = 'data://projects.json';
  function showStorageStatus() {
    const error = state.projectsReadError || state.projectsWriteError;
    $('project-warning').hidden = !error;
    $('project-warning-text').textContent = error;
    $('project-retry').textContent = state.projectsReadError ? '重新读取' : '重试保存';
    $('new-project').disabled = Boolean(state.projectsReadError);
  }

  async function readProjects() {
    try {
      const fs = bridge().fs;
      const stat = await fs.stat(projectPath);
      if (stat.exists === false && state.projects.length) throw new Error('原项目文件不存在，请检查存储。');
      const parsed = stat.exists === false ? [] : JSON.parse((await fs.read(projectPath)).content);
      if (!Array.isArray(parsed) || parsed.some(item => !item?.id)) throw new Error('项目文件格式异常。');
      const projects = parsed.map(normalizeProject);
      const previousProjectId = state.project?.id;
      state.project = projects.find(item => item.id === previousProjectId) || projects[0] || null;
      state.projects = projects;
      if (state.project?.id !== previousProjectId || !state.project?.episodes?.some(episode => episode.id === state.episodeId)) state.episodeId = state.project?.activeEpisodeId || state.project?.episodes?.[0]?.id || '';
      if (state.project) state.project.activeEpisodeId = state.episodeId;
      state.projectsReadError = '';
      return true;
    } catch (error) {
      state.projectsReadError = '项目读取失败，已停止写入：' + messageOf(error);
      return false;
    } finally { showStorageStatus(); }
  }

  async function saveProjects(message = '本地自动保存', syncCurrent = true) {
    if (state.projectsReadError) { toast(state.projectsReadError, true); return false; }
    if (syncCurrent && state.project) {
      state.project.updatedAt = Date.now();
      const index = state.projects.findIndex(item => item.id === state.project.id);
      if (index >= 0) state.projects[index] = state.project;
      else state.projects.unshift(state.project);
    }
    const work = workItems.size ? null : startWork('正在保存项目', '写入本地项目文件');
    state.saving += 1;
    $('save-status').textContent = '正在保存…';
    try {
      const snapshot = JSON.stringify(state.projects);
      // A file larger than the host's read limit could be written but never reopened.
      if (new Blob([snapshot]).size > 512 * 1024) throw new Error('项目文件超过 512 KiB 读取限制，请缩短正文或减小封面。');
      const pendingSave = saveQueue.then(() => bridge().fs.write(projectPath, snapshot));
      saveQueue = pendingSave.catch(() => {});
      await pendingSave;
      state.projectsWriteError = '';
      state.dirty = false;
      $('save-status').textContent = message;
      renderProjectList();
      return true;
    } catch (error) {
      const failure = '保存失败：' + messageOf(error);
      state.projectsWriteError = failure;
      $('save-status').textContent = '保存失败';
      if (!state.creating) toast(failure, true);
      return false;
    } finally {
      state.saving -= 1;
      work?.finish();
      showStorageStatus();
    }
  }

  function localAssetPaths(value) { return collectLocalAssetPaths(value); }

  async function refreshProjects() {
    if (projectBusy()) return toast('当前项目仍在处理中，请稍后刷新。');
    if (!await savePendingEdits()) return;
    const work = startWork('正在刷新项目列表', '读取本地项目数据');
    const ok = await readProjects();
    work.finish(ok ? '项目列表已刷新' : state.projectsReadError, !ok);
    if (ok) render();
  }

  async function savePendingEdits() {
    if (state.dirty) {
      if (state.view === 'storyboard') return saveShot(false);
      if (state.view === 'story') return saveStoryFields(false);
      if (state.view === 'assets') return saveAssets(false);
    }
    return !state.projectsWriteError || saveProjects('项目已保存');
  }

  function currentEpisode() {
    const episodes = list(state.project?.episodes);
    return episodes.find(episode => episode.id === state.episodeId) || episodes[0] || null;
  }

  function episodeBelongsToJob(job, episodeId) {
    return job?.episodeId === episodeId || (!job?.episodeId && episodeId === state.project?.episodes?.[0]?.id);
  }

  async function deleteProject(projectId) {
    const project = state.projects.find(item => item.id === projectId);
    if (!project) return;
    if (projectBusy()) return toast('请等待当前生成或保存完成后再删除项目。', true);
    if (!await confirmAction(`确定删除项目「${project.title}」及其剧集、任务记录和本地素材吗？此操作无法撤销。`)) return;
    if (!await savePendingEdits()) return;
    const paths = localAssetPaths(project);
    const remaining = state.projects.filter(item => item.id !== projectId);
    const previousProjects = state.projects;
    const previousProject = state.project;
    const previousEpisodeId = state.episodeId;
    state.projects = remaining;
    if (state.project?.id === projectId) { state.project = remaining[0] || null; state.episodeId = state.project?.activeEpisodeId || state.project?.episodes?.[0]?.id || ''; state.view = 'overview'; }
    if (!await saveProjects('项目已删除', false)) {
      state.projects = previousProjects; state.project = previousProject; state.episodeId = previousEpisodeId; render();
      return toast('项目文件未能保存删除结果，原项目已恢复。', true);
    }
    const stillUsed = localAssetPaths(state.projects);
    const orphaned = [...paths].filter(assetPath => !stillUsed.has(assetPath));
    const failures = await removeLocalAssetPaths(orphaned);
    render();
    toast(failures.length ? '项目已删除；部分本地图片素材清理失败，可能残留在插件素材目录。' : '项目、任务记录和本地图片素材已删除。', failures.length > 0);
  }

  async function createEpisode(copySource = true) {
    if (!state.project || projectBusy()) return toast('请等待当前操作完成后再新增剧集。', true);
    if (!await savePendingEdits()) return;
    $('episode-new-title').value = `第${state.project.episodes.length + 1}集`;
    $('episode-copy-source').checked = copySource;
    $('episode-feedback').hidden = true;
    openModal('episode-dialog');
  }

  async function submitEpisode(event) {
    event.preventDefault();
    if (!state.project || projectBusy()) return;
    const title = $('episode-new-title').value.trim();
    if (!title) { $('episode-feedback').hidden = false; $('episode-feedback').textContent = '请填写剧集名称。'; $('episode-new-title').focus(); return; }
    if (!await savePendingEdits()) return;
    const previous = JSON.parse(JSON.stringify(state.project));
    const previousEpisodeId = state.episodeId;
    const source = $('episode-copy-source').checked ? episodeNovel() : '';
    const episode = { id: uid('episode'), title, status: 'draft', pack: null, source, sourceInitialized: true, updatedAt: Date.now() };
    state.project.episodes.push(episode); state.episodeId = episode.id; state.project.activeEpisodeId = episode.id; state.view = 'story'; state.storyTab = 'novel';
    if (await saveProjects('新剧集已创建')) { closeModal($('episode-dialog')); render(); toast('新剧集已创建，可在故事拆解中导入本集原文。'); }
    else { state.project = previous; state.projects = state.projects.map(project => project.id === previous.id ? previous : project); state.episodeId = previousEpisodeId; render(); }
  }

  async function selectEpisode(episodeId) {
    if (projectBusy() || !await savePendingEdits()) return;
    if (!state.project?.episodes.some(episode => episode.id === episodeId)) return;
    const previousEpisodeId = state.episodeId;
    const previousProject = JSON.parse(JSON.stringify(state.project));
    state.episodeId = episodeId; state.project.activeEpisodeId = episodeId;
    state.projects = state.projects.map(project => project.id === state.project.id ? state.project : project);
    if (!await saveProjects('当前剧集已切换')) { state.episodeId = previousEpisodeId; state.project = previousProject; state.projects = state.projects.map(project => project.id === previousProject.id ? previousProject : project); return; }
    state.view = 'overview'; state.shotIndex = 0;
    render();
  }

  async function deleteEpisode(episodeId) {
    const episode = state.project?.episodes.find(item => item.id === episodeId);
    if (!episode) return toast('找不到要删除的剧集，请刷新项目后重试。', true);
    if (projectBusy()) return toast('当前仍有任务或保存操作，完成后再删除剧集。', true);
    if (!await confirmAction(`确定删除剧集「${episode.title}」及其镜头、任务记录和本地素材吗？此操作无法撤销。`)) return;
    if (!await savePendingEdits()) return;
    const paths = localAssetPaths(episode);
    const previousProject = JSON.parse(JSON.stringify(state.project));
    state.project.episodes = state.project.episodes.filter(item => item.id !== episodeId);
    state.project.productionJobs = list(state.project.productionJobs).filter(job => !episodeBelongsToJob(job, episodeId));
    state.project.tasks = list(state.project.tasks).filter(task => task.episodeId !== episodeId);
    if (state.episodeId === episodeId) { state.episodeId = state.project.episodes[0]?.id || ''; state.project.activeEpisodeId = state.episodeId; state.view = 'overview'; state.shotIndex = 0; }
    if (!await saveProjects('剧集已删除')) { state.project = previousProject; state.projects = state.projects.map(project => project.id === previousProject.id ? previousProject : project); state.episodeId = previousProject.activeEpisodeId || previousProject.episodes[0]?.id || ''; render(); return; }
    const stillUsed = localAssetPaths(state.project);
    const failures = await removeLocalAssetPaths([...paths].filter(assetPath => !stillUsed.has(assetPath)));
    render(); toast(failures.length ? '剧集已删除；部分图片素材清理失败。' : '剧集与本地图片素材已删除。', failures.length > 0);
  }

  async function removeShotMedia(shotIndex, kind) {
    const pack = currentPack(); const shot = pack?.shots?.[shotIndex];
    if (!shot || projectBusy()) return;
    const label = kind === 'image' ? '图片' : '视频记录';
    if (!await confirmAction(`从当前项目移除镜头 ${shot.shotNo} 的${label}记录吗？会清除当前剧集的整集续跑进度；远端供应商任务/文件不会因此被取消或删除。`, '移除本地记录')) return;
    if (!await savePendingEdits()) return;
    const previousProject = JSON.parse(JSON.stringify(state.project));
    const removedPaths = new Set(kind === 'image' ? localAssetPaths(shot.imageAsset) : []);
    state.project.productionJobs = list(state.project.productionJobs).filter(job => job.episodeId !== currentEpisode()?.id);
    if (kind === 'image') { shot.imageAsset = null; shot.imageGeneration = null; shot.productionState = { ...shot.productionState, image: 'pending' }; }
    else {
      const taskId = shot.videoAsset?.taskId;
      shot.videoAsset = null; shot.videoGeneration = null; shot.productionState = { ...shot.productionState, video: 'pending' };
      state.project.tasks = list(state.project.tasks).filter(task => task.id !== shot.videoTaskId && !(task.taskId === taskId && (task.episodeId || currentEpisode()?.id) === currentEpisode()?.id));
    }
    state.project.tasks = list(state.project.tasks).filter(task => kind === 'video' || task.id !== shot.imageTaskId);
    shot.imageTaskId = kind === 'image' ? '' : shot.imageTaskId;
    shot.videoTaskId = kind === 'video' ? '' : shot.videoTaskId;
    state.project.productionJobs = list(state.project.productionJobs).filter(job => !episodeBelongsToJob(job, currentEpisode()?.id));
    if (!await saveProjects(`${label}记录已移除`)) { state.project = previousProject; state.projects = state.projects.map(project => project.id === previousProject.id ? previousProject : project); render(); return; }
    const stillUsed = localAssetPaths(state.projects);
    const failures = await removeLocalAssetPaths(new Set([...removedPaths].filter(assetPath => !stillUsed.has(assetPath))));
    render(); toast(failures.length ? '记录已移除，但本地图片素材清理失败。' : `${label}记录已从项目移除；远端资源未变。`, failures.length > 0);
  }

  function currentPack() { return currentEpisode()?.pack || null; }

  function episodeNovel(episode = currentEpisode()) {
    if (!episode) return state.project?.novel || '';
    return episode.sourceInitialized ? episode.source : state.project?.novel || '';
  }

  function ensureCurrentEpisode() {
    if (!state.project) return null;
    let episode = currentEpisode();
    if (!episode) {
      episode = { id: uid('episode'), title: '第一集', status: 'draft', pack: null, source: state.project.novel || '', sourceInitialized: Boolean(state.project.novel), updatedAt: Date.now() };
      state.project.episodes.push(episode);
      state.episodeId = episode.id;
    }
    state.project.activeEpisodeId = episode.id;
    return episode;
  }

  function stageForProject(project) {
    if (!project) return 'import';
    if (!project.episodes?.length) return 'import';
    if (!episodeNovel(currentEpisode())) return 'import';
    const pack = project.episodes.find(episode => episode.id === state.episodeId)?.pack || project.episodes[0]?.pack;
    if (!pack) return 'story';
    if (list(pack.shots).some(shot => shot.imageAsset || shot.videoAsset)) return 'media';
    return project.stage || 'storyboard';
  }

  function updateCrumb() {
    $('crumb-project').textContent = state.project?.title || '未选择项目';
    const labels = { overview:'项目总览', story:'故事拆解', storyboard:'分镜编辑', assets:'角色与场景', media:'模型与平台', export:'导出投产包' };
    $('crumb-view').textContent = labels[state.view] || '项目总览';
    $('sidebar-status').textContent = state.project ? (state.project.stage === 'media' ? '媒体任务可继续' : '本地自动保存') : '鲸影已就绪';
  }

  function renderProjectList() {
    const root = $('project-list');
    root.replaceChildren();
    if (!state.projects.length) {
      const empty = document.createElement('p');
      empty.className = 'muted'; empty.style.padding = '0 9px'; empty.textContent = state.projectsReadError ? '项目读取失败：' + state.projectsReadError : '还没有项目'; root.append(empty); return;
    }
    state.projects.forEach(project => {
      const row = document.createElement('div');
      row.className = 'project-row';
      const button = document.createElement('button');
      button.type = 'button'; button.className = 'project-item' + (state.project?.id === project.id ? ' active' : '');
      button.innerHTML = `<span class="project-dot"></span><span><strong>${esc(project.title || '未命名项目')}</strong><small>${esc(project.stage || '导入')} · ${new Date(project.updatedAt).toLocaleDateString()}</small></span>`;
      button.addEventListener('click', () => { void switchProject(project); });
      const remove = document.createElement('button');
      remove.type = 'button'; remove.className = 'icon-button project-delete-button'; remove.dataset.deleteProject = project.id;
      remove.setAttribute('aria-label', '删除项目 ' + project.title); remove.textContent = '×';
      remove.addEventListener('click', () => { void deleteProject(project.id); });
      row.append(button, remove); root.append(row);
    });
  }

  const productionFlow = window.JingyingProduction;

  function updateProductionJob(job) {
    state.project.productionJobs ||= [];
    const index = state.project.productionJobs.findIndex(item => item.id === job.id);
    if (index >= 0) state.project.productionJobs[index] = job;
  }

  function workflowHtml() {
    const steps = [['import','导入小说','把故事交给鲸影'],['story','故事拆解','角色、场景、钩子'],['storyboard','分镜编辑','每镜都可修改'],['media','图片 / 视频','接入你的平台'],['export','导出投产包','JSON、Markdown、任务']];
    const stage = stageForProject(state.project);
    const order = steps.map(item => item[0]); const current = order.indexOf(stage);
    const selected = selectedTextModel();
    return `<div class="workflow">${steps.map((step, index) => `<button class="workflow-step ${index < current ? 'done' : ''} ${step[0] === stage ? 'current' : ''}" data-workflow="${step[0]}" type="button"><small>0${index + 1}</small><strong>${step[1]}</strong><span>${step[2]}</span></button>`).join('')}</div><div class="workspace-model-strip"><span class="model-status-dot ${selected ? 'ready' : ''}"></span><span>${selected ? `工作区文本模型：${esc(selected.name)}` : '请先在模型与平台中选择文本模型'}</span><button class="text-button" data-action="media" type="button">${selected ? '切换' : '去选择'}</button></div>`;
  }

  function readCover(file) {
    return new Promise((resolve, reject) => {
      const image = new Image();
      const url = URL.createObjectURL(file);
      image.onload = () => {
        try {
          const canvas = document.createElement('canvas'); canvas.width = 28; canvas.height = 28;
          const ctx = canvas.getContext('2d', { willReadFrequently: true });
          ctx.drawImage(image, 0, 0, 28, 28);
          const pixels = ctx.getImageData(0, 0, 28, 28).data;
          let r = 0, g = 0, b = 0, n = 0;
          for (let i = 0; i < pixels.length; i += 4) {
            const max = Math.max(pixels[i], pixels[i + 1], pixels[i + 2]);
            const min = Math.min(pixels[i], pixels[i + 1], pixels[i + 2]);
            if (max - min < 16 || max < 35) continue;
            r += pixels[i]; g += pixels[i + 1]; b += pixels[i + 2]; n++;
          }
          const scale = Math.min(1, 480 / Math.max(image.naturalWidth, image.naturalHeight));
          canvas.width = Math.max(1, Math.round(image.naturalWidth * scale));
          canvas.height = Math.max(1, Math.round(image.naturalHeight * scale));
          ctx.drawImage(image, 0, 0, canvas.width, canvas.height);
          const coverUrl = canvas.toDataURL('image/jpeg', .8);
          if (!n) return resolve({ coverUrl });
          const color = (red, green, blue) => '#' + [red, green, blue].map(v => Math.max(0, Math.min(255, Math.round(v))).toString(16).padStart(2, '0')).join('');
          const primary = [r / n, g / n, b / n];
          const palette = { primary: color(...primary), background: color(primary[0] * .17, primary[1] * .2, primary[2] * .27), accent: color(primary[0] * .75 + 66, primary[1] * .55 + 52, primary[2] * .2 + 28) };
          resolve({ coverUrl, palette });
        } catch (error) { reject(error); }
        finally { URL.revokeObjectURL(url); }
      };
      image.onerror = () => { URL.revokeObjectURL(url); reject(new Error('无法读取封面，请更换图片或清空选择。')); };
      image.src = url;
    });
  }

  function projectHubHtml() {
    const projects = state.projects;
    const episode = currentEpisode();
    const pack = currentPack();
    return `<section class="project-hub"><div class="hub-section-head"><div><p class="overline">PROJECT CENTER</p><h2>项目管理中心</h2><p>先选择作品，再进入对应剧集的制作台。</p></div><div class="button-row"><button class="secondary-button" data-hub-new-project type="button">＋ 新建项目</button><button class="danger-button" data-hub-delete-project type="button" ${state.project ? '' : 'disabled'}>删除当前项目</button></div></div><div class="hub-projects">${projects.map(project => `<button class="hub-project ${project.id === state.project?.id ? 'is-active' : ''}" data-hub-project="${esc(project.id)}" type="button"><span class="hub-project-mark">${esc((project.title || '鲸').slice(0, 1))}</span><span class="hub-project-copy"><strong>${esc(project.title || '未命名项目')}</strong><small>${project.episodes?.length || 0} 集 · ${esc(project.stage || '导入中')}</small></span><span class="hub-project-arrow">›</span></button>`).join('')}</div><div class="hub-section-head hub-episode-head"><div><p class="overline">EPISODE LIBRARY</p><h2>${esc(state.project?.title || '当前项目')} · 剧集目录</h2></div><span class="hub-episode-count">${state.project?.episodes?.length || 0} 集</span></div>${episode ? `<div class="episode-picker">${list(state.project?.episodes).map(item => `<button class="secondary-button episode-select ${item.id === episode.id ? 'is-active' : ''}" data-select-episode="${esc(item.id)}" type="button">${esc(item.title)}</button>`).join('')}<button class="secondary-button" data-add-episode type="button">＋ 新增剧集</button><button class="danger-button" data-delete-episode="${esc(episode.id)}" type="button">删除当前剧集</button></div><article class="hub-episode"><div class="hub-episode-art">${state.project?.coverUrl ? `<img src="${esc(state.project.coverUrl)}" alt="">` : '<span>EP</span>'}</div><div class="hub-episode-copy"><span class="overline">${esc(episode.title)} · ${esc(episode.status || '草稿')}</span><h3>${esc(episode.title || '第一集')}</h3><p>${esc(pack?.synopsis || (episodeNovel(episode) ? '原文已准备，生成本集故事结构。' : '先导入本集小说，再生成故事结构。'))}</p><div class="hub-episode-meta"><span>${list(pack?.shots).length} 个镜头</span><span>${list(pack?.characters).length} 个角色</span><span>${Number(state.project?.targetSeconds) || 60} 秒</span></div></div><button class="primary-button" data-open-studio type="button">${pack ? '进入制作台' : '继续创作'} <span>→</span></button></article>` : '<div class="hub-empty-episode"><span>EP</span><div><strong>剧集尚未创建</strong><small>导入小说后，生成第一集故事结构。</small></div><button class="secondary-button" data-add-episode type="button">新增剧集</button></div>'}</section>`;
  }

  function renderOverview() {
    const root = $('view-overview');
    if (!state.project) {
      if (state.projectsReadError) {
        root.innerHTML = '<div class="empty-state"><div><h2>暂时无法读取项目</h2><p>请检查项目存储后点「重新读取」。原文件不会被覆盖。</p></div></div>';
        return;
      }
      root.innerHTML = `<div class="hero-title"><div><p class="overline">鲸影 / WORKSPACE</p><h1>从一段小说，开始一集漫剧</h1><p>清晰的五步工作流。先把故事讲清楚，再决定画面和视频怎么生成。</p></div></div><div class="empty-state"><div><div class="empty-art">鲸</div><h2>还没有漫剧项目</h2><p>点击“新建漫剧项目”，鲸影会带你从导入小说开始，不需要先学会分镜术语。</p><button class="primary-button" id="empty-new-project" type="button">创建第一个项目</button></div></div>`;
      $('empty-new-project').addEventListener('click', openProjectDialog); return;
    }
    const activeEpisode = currentEpisode();
    const pack = currentPack();
    const shotCount = list(pack?.shots).length;
    const assetCount = list(pack?.characters).length + list(pack?.scenes).length + list(pack?.items).length;
    const palette = state.project.palette || { primary: '#58b8d0', background: '#0d1726', accent: '#e9b75a' };
    root.innerHTML = `<div class="episode-cover-ambience" style="--cover-primary:${esc(palette.primary)};--cover-deep:${esc(palette.background)};--cover-accent:${esc(palette.accent)}">${state.project.coverUrl ? `<img class="cover-backdrop-image" src="${esc(state.project.coverUrl)}" alt="">` : ''}<div class="ambience-orb orb-a"></div><div class="ambience-orb orb-b"></div><div class="hero-title"><div><p class="overline">PROJECT / ${esc(state.project.title)}</p><h1>${esc(state.project.title)}</h1><p>${pack ? esc(pack.episodeTitle) + ' · ' + shotCount + ' 个镜头' : '从小说导入开始，鲸影会自动生成第一集故事结构。'}</p></div><div class="hero-kpi"><div class="kpi"><b>${state.project.episodes.length || 0}</b><span>集数</span></div><div class="kpi"><b>${assetCount}</b><span>资产锚点</span></div><div class="kpi"><b>${shotCount}</b><span>分镜</span></div></div></div><div class="cover-color-note"><span></span>${state.project.coverName ? `封面氛围色：${esc(state.project.coverName)}` : '默认极光氛围；新建项目时可上传封面自动取色'}</div></div>${projectHubHtml()}${workflowHtml()}<div class="workspace-grid"><div>${renderOverviewPrimary()}</div><div>${renderTasksCard()}</div></div>`;
    root.querySelectorAll('[data-workflow]').forEach(button => button.addEventListener('click', () => handleAction(button.dataset.workflow)));
    root.querySelectorAll('[data-action]').forEach(button => button.addEventListener('click', () => handleAction(button.dataset.action)));
    root.querySelectorAll('[data-task-id]').forEach(button => button.addEventListener('click', () => { void queryVideoTask(button.dataset.taskId, button.dataset.profileId); }));
    root.querySelectorAll('[data-remove-task]').forEach(button => button.addEventListener('click', () => { void removeTaskRecord(button.dataset.removeTask); }));
    root.querySelector('[data-hub-new-project]')?.addEventListener('click', openProjectDialog);
    root.querySelector('[data-open-import]')?.addEventListener('click', () => handleAction('import'));
    root.querySelector('[data-open-studio]')?.addEventListener('click', () => handleAction(currentPack() ? 'storyboard' : 'story'));
    root.querySelectorAll('[data-hub-project]').forEach(button => button.addEventListener('click', () => {
      const project = state.projects.find(item => item.id === button.dataset.hubProject);
      void switchProject(project);
    }));
    root.querySelectorAll('[data-select-episode]').forEach(button => button.addEventListener('click', () => { void selectEpisode(button.dataset.selectEpisode); }));
    root.querySelectorAll('[data-add-episode]').forEach(button => button.addEventListener('click', () => { void createEpisode(); }));
    root.querySelector('[data-delete-episode]')?.addEventListener('click', () => { void deleteEpisode(activeEpisode?.id).catch(error => toast('删除剧集失败：' + messageOf(error), true)); });
    root.querySelector('[data-hub-delete-project]')?.addEventListener('click', () => { void deleteProject(state.project?.id).catch(error => toast('删除项目失败：' + messageOf(error), true)); });
  }

  function renderOverviewPrimary() {
    const pendingJobs = list(state.project.productionJobs);
    const activeJob = pendingJobs.find(job => job.episodeId === currentEpisode()?.id && (job.status === 'running' || job.status === 'paused'));
    if (!episodeNovel()) return `<div class="jy-card"><h2>第一步：导入本集小说</h2><p>粘贴一章正文或选择 TXT / Markdown。鲸影会把它整理成角色、场景、道具和可拍镜头。</p><div class="button-row"><button class="primary-button" data-action="import" type="button">导入本集小说</button><button class="secondary-button" data-action="guide" type="button">查看使用说明</button></div></div>`;
    if (!currentPack()) return `<div class="jy-card"><h2>故事还没有拆解</h2><p>小说已导入，下一步是生成第一集故事卡。生成后你可以逐项检查，不满意也能修改。</p><div class="button-row"><button class="primary-button" data-action="story" type="button">生成故事结构</button><button class="secondary-button" data-action="edit-novel" type="button">查看原文</button></div></div>`;
    return `<div class="jy-card"><div class="section-card-head"><div><h2>${esc(currentPack().episodeTitle)}</h2><p>${esc(currentPack().synopsis)}</p></div><span class="badge green">故事已完成</span></div><div class="section-card" style="margin:15px 0 0"><div class="section-card-head"><h3>结尾钩子</h3><span class="badge amber">检查点</span></div><p>${esc(currentPack().endingHook)}</p></div>${activeJob ? `<div class="production-progress"><h3>${state.batchRunning ? '整集生产中' : '整集生产已暂停'}</h3><p>${esc(activeJob.message || '已保存任务状态，可继续执行。')}</p><div class="button-row">${state.batchRunning ? `<button class="secondary-button" data-action="pause-production" type="button" ${activeJob.status === 'paused' ? 'disabled' : ''}>${activeJob.status === 'paused' ? '正在暂停' : '暂停'}</button>` : '<button class="primary-button" data-action="resume-production" type="button">继续生成</button>'}</div></div>` : `<div class="autopilot-card"><div><p class="overline">ONE-CLICK PRODUCTION</p><h3>把整集分镜交给鲸影</h3><p>自动补齐镜头图片并创建视频任务。已有素材会跳过，失败后可续跑。</p></div><button class="primary-button" data-action="auto-production" type="button">一键生成整集</button></div>`}<div class="button-row" style="margin-top:15px"><button class="secondary-button" data-action="storyboard" type="button">编辑分镜</button><button class="secondary-button" data-action="assets" type="button">查看资产锚点</button></div></div>`;
  }

  function renderTasksCard() {
    const episodeId = currentEpisode()?.id;
    const tasks = list(state.project.tasks).filter(task => (task.episodeId || state.project.episodes?.[0]?.id) === episodeId);
    const job = list(state.project.productionJobs).find(item => item.episodeId === episodeId) || null;
    const progress = job && productionFlow ? productionFlow.productionPercent(job) : 0;
    return `<div class="jy-card"><div class="section-card-head"><h3>任务与进度</h3><span class="badge ${job?.status === 'completed' ? 'green' : job ? 'amber' : 'green'}">${job?.status === 'completed' ? '已提交' : state.batchRunning ? '执行中' : job ? '已暂停' : '待开始'}</span></div>${job ? `<div class="production-progress"><div class="progress-copy"><span>${esc(job.message || '任务已保存')}</span><b>${progress}%</b></div><div class="progress-track"><span style="width:${progress}%"></span></div></div>` : '<p>导入小说并生成故事后，这里会出现整集生产进度。任务会在每个镜头后自动保存。</p>'}${tasks.length ? `<div class="task-list">${tasks.slice().reverse().map(task => `<div class="task-row"><span class="task-dot ${task.status === 'succeeded' ? 'done' : ''}"></span><div><strong>${esc(task.label)}</strong><span>${esc(task.statusText || task.status)}</span></div>${task.url ? `<a class="secondary-button task-download" href="${esc(task.url)}" target="_blank" rel="noopener">打开视频</a>` : task.taskId && task.status !== 'failed' ? `<button class="secondary-button" data-task-id="${esc(task.taskId)}" data-profile-id="${esc(task.profileId || 'default')}" type="button">查询</button>` : `<span class="badge ${task.status === 'failed' ? 'red' : task.status === 'succeeded' ? 'green' : 'amber'}">${esc(task.status)}</span>`}<button class="text-button" data-remove-task="${esc(task.id)}" type="button" aria-label="移除任务记录 ${esc(task.label)}">移除记录</button></div>`).join('')}</div>` : ''}</div><div class="jy-card" style="margin-top:13px"><h3>新手提示</h3><p>选好工作区文本模型，确认故事，然后点击“一键生成整集”。没有媒体 Key 时仍可导出分镜。</p><button class="secondary-button" data-action="guide" type="button">打开五步说明</button></div>`;
  }

  function renderStory() {
    const root = $('view-story'); const project = state.project;
    if (!project) { root.innerHTML = '<div class="empty-state"><div><h2>先创建项目</h2><p>故事拆解需要一个项目和小说正文。</p></div></div>'; return; }
    const pack = currentPack();
    root.innerHTML = `<div class="section-head"><div><p class="overline">STEP 02 / STORY</p><h1>故事拆解</h1><p>先把“讲什么”定下来，后面的镜头才不会漂。</p></div><div class="button-row"><button class="secondary-button" id="story-save" type="button">保存修改</button><button class="primary-button" id="story-generate" type="button" ${state.generating ? 'disabled' : ''}>${state.generating ? '生成中…' : pack ? '重新生成故事' : '生成故事结构'}</button></div></div><div class="sub-tabs"><button class="sub-tab active" data-story-tab="structure" type="button">本集结构</button><button class="sub-tab" data-story-tab="novel" type="button">原文导入</button></div><div id="story-tab-content"></div>`;
    const renderTab = tab => {
      state.storyTab = tab;
      root.querySelectorAll('[data-story-tab]').forEach(item => item.classList.toggle('active', item.dataset.storyTab === tab));
      $('story-tab-content').innerHTML = tab === 'novel' ? `<div class="jy-card"><div class="section-card-head"><div><h2>${esc(currentEpisode()?.title || '当前剧集')}原文</h2><p class="muted">每集可以单独导入正文；也可以从项目原文复制后再修改。</p></div><button class="secondary-button" id="copy-project-novel" type="button" ${state.project.novel ? '' : 'disabled'}>复制项目原文到本集</button></div><div class="field full"><label for="story-file">导入 TXT / Markdown</label><input id="story-file" type="file" accept=".txt,.md,.markdown,text/plain,text/markdown"></div><div class="field full" style="margin-top:13px"><label for="story-novel">小说正文 / 章节</label><textarea id="story-novel" rows="16" maxlength="100000" placeholder="粘贴一章正文……">${esc(episodeNovel())}</textarea></div><p class="muted">正文会在生成时发送到你选择的文本模型，不会发送到鲸影自有服务器；文件只在当前页面读取。</p></div>` : storyStructureHtml(pack);
    };
    root.querySelectorAll('[data-story-tab]').forEach(button => button.addEventListener('click', async () => {
      if (!projectBusy() && await savePendingEdits()) renderTab(button.dataset.storyTab);
    }));
    root.querySelector('#copy-project-novel')?.addEventListener('click', () => {
      $('story-novel').value = state.project.novel || '';
      const episode = ensureCurrentEpisode(); episode.source = $('story-novel').value; episode.sourceInitialized = true;
      state.dirty = true; toast('项目原文已复制到当前剧集，请保存或继续编辑。');
    });
    $('story-save').addEventListener('click', () => saveStoryFields());
    $('story-generate').addEventListener('click', generateStory);
    renderTab(pack ? state.storyTab : 'novel');
    root.onchange = async event => {
      if (event.target.id !== 'story-file' || !event.target.files?.[0]) return;
      const file = event.target.files[0];
      if (file.size > 1024 * 1024) { toast('文件超过 1 MB，请先截取要制作的章节。', true); return; }
      const work = startWork('正在导入小说文件', '读取「' + file.name + '」', 20);
      try {
        const novel = await file.text();
        assertProject(project.id);
        if (novel.length > 100000) throw new Error('正文超过 10 万字符，请截取要制作的章节。');
        $('story-novel').value = novel;
        const episode = ensureCurrentEpisode(); episode.source = novel; episode.sourceInitialized = true;
        if (project.episodes.length === 1) project.novel = novel;
        state.dirty = true;
        work.update('正在导入小说文件', '保存正文到当前项目', 75);
        if (await saveProjects('小说已导入')) work.finish('已导入「' + file.name + '」');
        else work.finish();
      } catch (error) { work.finish('文件读取失败：' + messageOf(error), true); }
      finally { event.target.value = ''; }
    };
  }

  function storyStructureHtml(pack) {
    if (!pack) return `<div class="empty-state"><div><div class="empty-art">✦</div><h2>故事结构还没生成</h2><p>点击右上角生成，鲸影会输出第一集目标、开场钩子、角色、场景、道具和结尾悬念。</p></div></div>`;
    return `<div class="field-grid"><div class="jy-card field full"><label for="episode-title">集标题</label><input id="episode-title" value="${esc(pack.episodeTitle)}"></div><div class="jy-card field"><label for="episode-purpose">本集任务</label><textarea id="episode-purpose">${esc(pack.episodePurpose)}</textarea></div><div class="jy-card field"><label for="episode-hook">开场钩子</label><textarea id="episode-hook">${esc(pack.hook)}</textarea></div><div class="jy-card field full"><label for="episode-synopsis">本集梗概</label><textarea id="episode-synopsis">${esc(pack.synopsis)}</textarea></div><div class="jy-card field full"><label for="episode-ending">结尾悬念</label><textarea id="episode-ending">${esc(pack.endingHook)}</textarea></div></div><div class="section-card" style="margin-top:13px"><div class="section-card-head"><h3>角色、场景和道具已经提取</h3><span class="badge">${list(pack.characters).length} 角色 · ${list(pack.scenes).length} 场景 · ${list(pack.items).length} 道具</span></div><p class="muted">详细锚点在“角色与场景”里编辑；这里先确认故事功能是否正确。</p></div>`;
  }

  async function saveStoryFields(showToast = true) {
    const pack = currentPack();
    if ($('story-novel')) {
      const episode = ensureCurrentEpisode(); episode.source = $('story-novel').value; episode.sourceInitialized = true;
      if (state.project.episodes.length === 1) state.project.novel = $('story-novel').value;
    }
    if (pack) {
      const values = [['episode-title','episodeTitle'],['episode-purpose','episodePurpose'],['episode-hook','hook'],['episode-synopsis','synopsis'],['episode-ending','endingHook']];
      values.forEach(([id, key]) => { const node = $(id); if (node) pack[key] = node.value.trim(); });
      const episode = ensureCurrentEpisode(); episode.title = pack.episodeTitle; episode.updatedAt = Date.now();
    }
    const work = startWork('正在保存故事修改', '写入项目文件', 45);
    const saved = await saveProjects('故事已保存');
    work.finish();
    if (saved && showToast) toast('内容已保存');
    return saved;
  }

  async function readModelStream(model, streamId, work, detail) {
    let cursor;
    let output = '';
    try {
      for (;;) {
        const response = await model.read({ streamId, cursor, waitMs: 20000, maxEvents: 128 });
        for (const event of response?.events || []) {
          if (event?.type === 'text' && typeof event.text === 'string') {
            output += event.text;
            if (output.length > 262144) throw new Error('模型输出超过 256 KiB 限制，无法安全整理。');
          }
        }
        cursor = response?.cursor;
        work.update('正在生成故事结构', detail + (output ? `（已接收 ${output.length} 字符）` : ''), Math.min(68, 45 + Math.floor(output.length / 24000)));
        if (!response?.done) continue;
        if (response.status !== 'success') throw new Error(response.error?.message || '文本模型未能完成响应' + (response.status ? `（${response.status}）` : ''));
        if (response.final?.contentTruncated) throw new Error('模型响应超过可整理大小限制，请缩短章节或减少单次生成内容。');
        const content = response.final?.content;
        if (typeof content === 'string' && content) {
          if (content.length > 262144) throw new Error('模型响应超过 256 KiB 限制，无法安全整理。');
          return content;
        }
        if (output) return output;
        throw new Error('模型完成了请求，但没有返回文本内容。');
      }
    } catch (error) {
      await model.cancel(streamId).catch(() => undefined);
      throw error;
    }
  }

  async function requestStoryModel(prepared, prompt, work, detail) {
    const model = bridge().model;
    const created = await model.create({ providerId: prepared.providerId, model: prepared.model, name: '鲸影', systemPrompt: prepared.systemPrompt });
    const handle = created?.handle;
    const handleId = typeof handle === 'string' ? handle : handle?.id || handle?.handleId;
    if (!handleId) throw new Error('模型句柄创建失败，请检查 AiCode 模型配置。');
    try {
      const started = await model.start({ handleId, messages: [{ role: 'user', content: prompt }], params: { maxOutputTokens: 14000 } });
      if (!started?.streamId) throw new Error('模型没有返回流式任务。');
      return await readModelStream(model, started.streamId, work, detail);
    } finally {
      await model.close(handleId).catch(() => undefined);
    }
  }

  async function generateStory() {
    if (projectBusy() || !state.project || !await savePendingEdits()) return;
    if (state.projectsReadError) return toast(state.projectsReadError, true);
    const novel = episodeNovel().trim();
    if (novel.length < 80 || novel.length > 100000) { state.storyTab = 'novel'; render(); toast('请导入 80 至 10 万个字符的本集小说正文。', true); return; }
    if (currentPack() && !await confirmAction('重新生成会替换本集分镜、角色/场景/道具参考图和未完成的任务记录；已提交的远端视频任务不会被取消。是否继续？', '重新生成')) return;
    state.generating = true; render();
    const projectId = state.project.id;
    const work = startWork('正在生成故事结构', '准备把小说交给文本模型', 15);
    try {
      if (!state.textSelection.providerId || !state.textSelection.model) throw new Error('请先在“模型与平台”中选择工作区文本模型。');
      work.update('正在生成故事结构', '文本模型正在拆解角色、场景和分镜', 45);
      const request = { novel, title: state.project.title, style: state.project.style, ratio: state.project.ratio, targetSeconds: Number(state.project.targetSeconds), scope: 'opening', textProviderId: state.textSelection.providerId, textModel: state.textSelection.model };
      const prepared = await call('tools.prepareStory', request);
      const preparedContext = { title: prepared.title, style: prepared.style, ratio: prepared.ratio, targetSeconds: prepared.targetSeconds };
      const output = await requestStoryModel(prepared, prepared.promptPrefix + novel, work, '文本模型正在拆解角色、场景和分镜');
      assertProject(projectId);
      let response = await call('tools.validateStoryResponse', { text: output, ...preparedContext });
      if (response.repairNeeded) {
        work.update('正在修复故事 JSON', '重新校正模型输出格式', 72);
        const repair = await call('tools.prepareStoryRepair', { text: output });
        const repairPrepared = { ...prepared, systemPrompt: repair.systemPrompt };
        const repairedText = await requestStoryModel(repairPrepared, repair.prompt, work, '正在修复模型 JSON 输出');
        response = await call('tools.normalizeStory', { text: repairedText, ...preparedContext });
      }
      assertProject(projectId);
      const result = response;
      work.update('正在保存故事结构', '写入本集内容与镜头', 85);
      const episode = ensureCurrentEpisode();
      episode.title = result.episodeTitle; episode.status = 'draft'; episode.pack = result; episode.updatedAt = Date.now();
      state.project.productionJobs = list(state.project.productionJobs).filter(job => !episodeBelongsToJob(job, episode.id));
      state.project.tasks = list(state.project.tasks).filter(task => task.episodeId !== episode.id);
      state.shotIndex = 0;
      state.storyTab = 'structure';
      state.project.stage = 'storyboard'; state.view = 'story';
      if (!await saveProjects('故事已自动保存')) throw new Error('故事已生成，但项目保存失败，请重试保存。');
      work.finish('故事结构已生成');
    } catch (error) { work.finish(messageOf(error), true); }
    finally { state.generating = false; render(); }
  }

  function renderStoryboardStudio() {
    const root = $('view-storyboard');
    const pack = currentPack();
    const shots = list(pack?.shots);
    if (!pack || !shots.length) {
      root.innerHTML = '<div class="section-head"><div><p class="overline">单集制作台</p><h1>分镜编辑</h1><p>先生成故事结构，再逐镜制作。</p></div></div><div class="empty-state"><div><div class="empty-art">▦</div><h2>还没有分镜</h2><p>先生成故事结构，鲸影会为首集创建可编辑镜头。</p><button class="primary-button" data-go-story type="button">去生成故事结构</button></div></div>';
      root.querySelector('[data-go-story]').addEventListener('click', () => { state.view = 'story'; render(); });
      return;
    }

    if (state.shotIndex >= shots.length) state.shotIndex = 0;
    const shot = shots[state.shotIndex];
    const pipeline = ['美术指导', '分镜导演', '质检监制', '声画后期'];
    const activeStage = shot.videoAsset ? 3 : shot.imageAsset ? 2 : 1;
    const imageConfig = mediaConfigFor('image');
    const videoConfig = mediaConfigFor('video');
    const videoUnavailable = videoConfig.providerId === 'openai' || !videoConfig.apiKeySet || !videoConfig.videoModel || !videoConfig.videoCreatePath;
    const imageUnavailable = !imageConfig.apiKeySet || !imageConfig.imageModel || !imageConfig.imagePath;
    const videoLabel = shot.videoAsset?.url ? '视频已生成' : shot.videoAsset?.status === 'failed' ? '视频生成失败' : shot.videoAsset ? '视频已提交' : '视频待生成';
    const totalSeconds = shots.reduce((sum, item) => sum + (Number(item.duration) || 0), 0);
    const imageClips = shots.map((item, index) => ({ index, label: `${String(index + 1).padStart(2, '0')} · ${item.scene}`, detail: item.imageAsset ? '画面已生成' : `${item.duration} 秒`, duration: item.duration }));
    const dialogueClips = shots.flatMap((item, index) => list(item.dialogue).length ? [{ index, label: list(item.dialogue).map(line => line.speaker).join('、'), detail: list(item.dialogue).map(line => line.text).join(' '), duration: item.duration }] : []);
    const timelineTrack = (label, clips, className = '') => `<div class="timeline-track"><span class="timeline-track-label">${label}</span><div class="timeline-lane">${clips.length ? clips.map(clip => `<button class="timeline-clip ${className} ${clip.index === state.shotIndex ? 'is-active' : ''}" style="--clip-seconds:${Math.max(2, Number(clip.duration) || 5)}" data-shot-index="${clip.index}" type="button"><strong>${esc(clip.label)}</strong><small>${esc(clip.detail)}</small></button>`).join('') : '<span class="muted">暂无对白</span>'}</div></div>`;

    root.innerHTML = `<div class="section-head"><div><p class="overline">${esc(state.project.title)} / ${esc(currentEpisode()?.title || '第一集')}</p><h1>单集制作台</h1><p>镜头画布、检查器和时间线分区显示。</p></div><div class="button-row"><button class="secondary-button" id="copy-current-shot" type="button">复制镜头</button><button class="primary-button" id="save-shot" type="button">保存修改</button></div></div><div class="studio-pipeline" aria-label="单集制作阶段">${pipeline.map((label, index) => `<div class="studio-stage ${index === activeStage ? 'is-current' : ''}"><span class="studio-stage-index">0${index + 1}</span><span class="studio-stage-copy"><strong>${label}</strong><small>${index < activeStage ? '已交接' : index === activeStage ? '当前阶段' : '待处理'}</small></span></div>`).join('')}</div><div class="shot-layout"><nav class="shot-list" aria-label="镜头列表">${shots.map((item, index) => `<button class="shot-list-item ${index === state.shotIndex ? 'active' : ''}" data-shot-index="${index}" type="button"><strong>镜头 ${String(index + 1).padStart(2, '0')} · ${esc(item.scene)}</strong><small>${item.duration} 秒 · ${esc(item.shotSize)}</small><small class="shot-progress">${item.imageAsset ? '画面已生成' : '画面待生成'} · ${item.videoAsset?.url ? '视频已生成' : item.videoAsset?.status === 'failed' ? '视频生成失败' : item.videoAsset ? '视频已提交' : '视频待生成'}</small></button>`).join('')}</nav><div class="shot-editor"><div class="theater-dock"><div class="theater-preview">${shot.videoAsset?.url ? `<video src="${esc(shot.videoAsset.url)}" controls playsinline></video>` : shot.imageAsset?.url ? `<img src="${esc(shot.imageAsset.url)}" alt="第 ${shot.shotNo} 镜预览">` : state.project.coverUrl ? `<img src="${esc(state.project.coverUrl)}" alt="${esc(state.project.coverName || '项目封面')}">` : '<div class="theater-empty"><span>◉</span><b>镜头画布</b><small>生成静帧后将在此预览</small></div>'}</div><div class="theater-info"><span class="badge ${shot.videoAsset?.url ? 'green' : shot.imageAsset ? 'amber' : ''}">${shot.videoAsset ? videoLabel : shot.imageAsset ? '画面已生成' : '等待画面'}</span>${shot.imageAsset?.url ? `<a class="theater-link" href="${esc(shot.imageAsset.url)}" target="_blank" rel="noopener">打开画面 ↗</a>` : ''}${shot.videoAsset?.url ? `<a class="theater-link" href="${esc(shot.videoAsset.url)}" target="_blank" rel="noopener">打开视频 ↗</a>` : ''}</div></div><section class="section-card" id="shot-inspector"><div class="section-card-head"><div><p class="overline">SHOT ${String(shot.shotNo).padStart(2, '0')}</p><h2>镜头检查器</h2></div><span class="badge">第 ${state.shotIndex + 1} / ${shots.length} 镜</span></div><div class="field-grid"><div class="field"><label for="shot-duration">时长 / 秒</label><input id="shot-duration" type="number" min="2" max="15" value="${shot.duration}"></div><div class="field"><label for="shot-size">景别</label><input id="shot-size" value="${esc(shot.shotSize)}"></div><div class="field full"><label for="shot-scene">场景</label><input id="shot-scene" value="${esc(shot.scene)}"></div><div class="field full"><label for="shot-action">动作与画面</label><textarea id="shot-action">${esc(shot.action)}</textarea></div><div class="field full"><label for="shot-dialogue">台词（说话人：内容）</label><textarea id="shot-dialogue">${esc(list(shot.dialogue).map(line => `${line.speaker}：${line.text}`).join('\n'))}</textarea></div><div class="field"><label for="shot-camera">运镜</label><input id="shot-camera" value="${esc(shot.camera)}"></div><div class="field"><label for="shot-voice">配音提示</label><input id="shot-voice" value="${esc(shot.voicePrompt)}"></div><div class="field full"><label for="shot-image-prompt">画面提示词</label><textarea id="shot-image-prompt">${esc(shot.imagePrompt)}</textarea></div><div class="field full"><label for="shot-video-prompt">视频提示词</label><textarea id="shot-video-prompt">${esc(shot.videoPrompt)}</textarea></div></div><div class="button-row" style="margin-top:12px"><button class="secondary-button" id="generate-shot-image" type="button" ${state.mediaBusy || imageUnavailable ? 'disabled' : ''}>${state.mediaBusy ? '处理中…' : imageUnavailable ? '未配置图片平台' : shot.imageAsset ? '重新生成画面' : '生成画面'}</button><button class="primary-button" id="generate-shot-video" type="button" ${state.mediaBusy || videoUnavailable ? 'disabled' : ''}>${videoConfig.providerId === 'openai' ? '当前档案不支持视频' : !videoConfig.apiKeySet ? '未配置视频平台' : !videoConfig.videoModel || !videoConfig.videoCreatePath ? '缺少视频配置' : state.mediaBusy ? '处理中…' : '创建视频任务'}</button>${shot.videoAsset?.taskId && !shot.videoAsset?.url ? `<button class="secondary-button" id="query-shot-video" type="button">查询视频状态</button>` : ''}${shot.imageAsset ? `<button class="danger-button" id="remove-shot-image" type="button">移除本地图片记录</button>` : ''}${shot.videoAsset ? `<button class="danger-button" id="remove-shot-video" type="button">移除视频记录</button>` : ''}</div><p class="muted">删除本地记录不会取消供应商正在执行的视频任务，也不会删除远端已生成文件。</p></section></div></div><section class="studio-timeline" aria-label="分镜时间线"><div class="studio-timeline-head"><h2>镜头时间线</h2><span>点击片段切换镜头 · ${totalSeconds} 秒</span></div><div class="timeline-scroller">${timelineTrack('画面', imageClips)}${timelineTrack('对白', dialogueClips, 'dialogue-clip')}</div></section>`;

    root.querySelectorAll('[data-shot-index]').forEach(button => button.addEventListener('click', async () => {
      if (projectBusy() || !await savePendingEdits()) return;
      state.shotIndex = Number(button.dataset.shotIndex);
      render();
    }));
    loadPreviewAsset(shot);
    $('save-shot').addEventListener('click', async () => { await saveShot(true); });
    $('copy-current-shot').addEventListener('click', copyCurrentShot);
    $('generate-shot-image').addEventListener('click', () => { void generateShotImage(); });
    $('generate-shot-video').addEventListener('click', () => { void generateShotVideo(); });
    const queryShotVideo = $('query-shot-video');
    if (queryShotVideo) queryShotVideo.addEventListener('click', () => { void queryVideoTask(shot.videoAsset.taskId, shot.videoAsset.profileId || state.mediaSelection.video.profileId); });
    $('remove-shot-image')?.addEventListener('click', () => { void removeShotMedia(state.shotIndex, 'image'); });
    $('remove-shot-video')?.addEventListener('click', () => { void removeShotMedia(state.shotIndex, 'video'); });
  }

  async function loadPreviewAsset(shot) {
    if (!shot.imageAsset?.path || shot.imageAsset.url || state.mediaBusy) return;
    const preview = document.querySelector('.theater-preview');
    const work = startWork('正在读取镜头画面', '从本地素材库加载预览');
    try {
      const image = await call('tools.readImageAsset', { path: shot.imageAsset.path });
      const img = new Image();
      img.alt = '当前分镜画面';
      img.src = `data:${image.mimeType};base64,${image.base64}`;
      preview.replaceChildren(img);
    } catch (error) { preview.textContent = '预览读取失败：' + messageOf(error); }
    finally { work.finish(); }
  }

  function minimumVideoSeconds(profileId = state.mediaSelection.video.profileId) { return ['seedream', 'agnes'].includes(mediaProfile(profileId)?.config.providerId || 'seedream') ? 4 : 2; }
  function maximumVideoSeconds(profileId = state.mediaSelection.video.profileId) { return (mediaProfile(profileId)?.config.providerId || '') === 'agnes' ? 12 : 30; }
  function isReferenceUrl(value) { return typeof value === 'string' && /^https?:\/\//i.test(value.trim()); }

  function readShotFields() {
    const shot = currentPack()?.shots?.[state.shotIndex]; if (!shot) return null;
    shot.duration = Math.max(2, Math.min(15, Math.round(Number($('shot-duration').value) || shot.duration)));
    $('shot-duration').value = shot.duration;
    currentPack().estimatedSeconds = currentPack().shots.reduce((sum, item) => sum + Number(item.duration), 0);
    shot.shotSize = $('shot-size').value.trim(); shot.scene = $('shot-scene').value.trim(); shot.action = $('shot-action').value.trim(); shot.camera = $('shot-camera').value.trim(); shot.voicePrompt = $('shot-voice').value.trim(); shot.imagePrompt = $('shot-image-prompt').value.trim(); shot.videoPrompt = $('shot-video-prompt').value.trim();
    shot.dialogue = $('shot-dialogue').value.split(/\r?\n/).map(line => line.trim()).filter(Boolean).map((line, index) => {
      const split = line.search(/[:：]/);
      const speaker = split > 0 ? line.slice(0, split).trim() : '角色';
      const previous = shot.dialogue[index];
      return { speaker, text: split > 0 ? line.slice(split + 1).trim() : line, emotion: previous?.speaker === speaker ? previous.emotion : '自然' };
    });
    return shot;
  }

  async function saveShot(showToast = true) {
    if (!currentPack() || !$('shot-action')) return false;
    readShotFields();
    state.project.stage = 'storyboard';
    const work = startWork('正在保存分镜修改', '写入当前镜头与项目状态', 45);
    const saved = await saveProjects('分镜已保存');
    if (!saved) { work.finish(); return false; }
    work.finish();
    if (showToast) toast('当前镜头已保存');
    return true;
  }
  async function copyText(value, message) {
    const work = startWork('正在复制', '写入剪贴板');
    try { await bridge().clipboard.write(value); work.finish(message); }
    catch (error) { work.finish('复制失败：' + messageOf(error), true); }
  }

  function copyCurrentShot() {
    const shot = readShotFields();
    if (shot) return copyText(JSON.stringify(shot, null, 2), '当前镜头 JSON 已复制');
  }

  async function generateShotImage(shotOverride = null, persist = true, selected = state.mediaSelection.image) {
    if (state.mediaBusy || (persist && (projectBusy() || !await savePendingEdits()))) return false;
    if (state.projectsReadError) { toast(state.projectsReadError, true); return false; }
    const shot = shotOverride || readShotFields();
    const pack = currentPack();
    if (!shot || !pack || state.mediaBusy) return false;
    ensurePackVisualFields(pack, state.project);
    state.mediaBusy = true;
    const projectId = state.project.id;
    const effectiveSelection = completeMediaSelection(imageSelectionForPack(pack, selected), 'image');
    const profileId = effectiveSelection.profileId;
    const model = effectiveSelection.model;
    const work = persist ? startWork(`正在生成镜头 ${shot.shotNo} 图片`, '图片平台正在处理请求', 20) : null;
    if (persist) render();
    try {
      const config = mediaProfile(profileId)?.config || {};
      const portrait = state.project.ratio === '9:16';
      const size = config.providerId === 'seedream' ? (portrait ? '1440x2560' : '2560x1440') : config.providerId === 'muse' ? '1K' : config.providerId === 'agnes' ? '1024x768' : portrait ? '1024x1536' : '1536x1024';
      const references = collectShotReferences(pack, shot).slice(0, 4);
      const prompt = shotConsistencyPrompt(pack, shot);
      shot.referenceSnapshot = references.slice();
      const result = await call('tools.generateImage', { profileId, model, prompt, referenceImages: references, size });
      assertProject(projectId);
      work?.update('正在保存图片', '写入插件素材库并更新镜头', 85);
      shot.imageAsset = { ...result.asset, profileId, model, createdAt: Date.now() };
      shot.imageGeneration = { profileId, model, prompt, referenceSnapshot: references.slice(), createdAt: Date.now() };
      shot.productionState = { ...shot.productionState, image: 'done', profileId };
      if (persist) {
        shot.imageTaskId ||= uid('task');
        state.project.tasks = list(state.project.tasks).filter(task => task.id !== shot.imageTaskId);
        state.project.tasks.push({ id: shot.imageTaskId, episodeId: currentEpisode()?.id || '', shotNo: shot.shotNo, label: `镜头 ${shot.shotNo} 图片`, status: 'succeeded', statusText: '图片响应已返回', profileId, createdAt: Date.now() });
        if (!await saveProjects('图片结果已保存')) { work.finish('图片已生成，请重试保存，无需重新生成。', true); return false; }
        work?.finish();
        toast('镜头图片已生成');
      }
      return true;
    } catch (error) {
      if (persist) {
        if (state.project?.id === projectId) {
          shot.imageTaskId ||= uid('task');
          state.project.tasks = list(state.project.tasks).filter(task => task.id !== shot.imageTaskId);
          state.project.tasks.push({ id: shot.imageTaskId, episodeId: currentEpisode()?.id || '', shotNo: shot.shotNo, label: `镜头 ${shot.shotNo} 图片`, status: 'failed', statusText: messageOf(error), profileId, createdAt: Date.now() });
          await saveProjects('已记录失败任务');
        }
        work?.finish(messageOf(error), true);
      } else throw error;
      return false;
    } finally { state.mediaBusy = false; if (persist) render(); }
  }

  function videoStatusText(task) {
    if (task.status === 'failed') return '视频生成失败，可在分镜中重试';
    if (task.url) return '视频已生成，请及时下载或转存';
    if (task.status === 'succeeded') return '平台已完成，暂未返回地址，请稍后查询';
    if (task.status === 'running') return '视频渲染中，可稍后查询';
    return '视频任务已提交，可稍后查询';
  }

  async function generateShotVideo(shotOverride = null, persist = true, selected = state.mediaSelection.video) {
    if (state.mediaBusy || (persist && (projectBusy() || !await savePendingEdits()))) return false;
    if (state.projectsReadError) { toast(state.projectsReadError, true); return false; }
    const shot = shotOverride || readShotFields();
    const pack = currentPack();
    if (!shot || !pack || state.mediaBusy) return false;
    ensurePackVisualFields(pack, state.project);
    state.mediaBusy = true;
    const projectId = state.project.id;
    const effectiveSelection = completeMediaSelection(selected, 'video');
    const profileId = effectiveSelection.profileId;
    const model = effectiveSelection.model;
    const work = persist ? startWork(`正在创建镜头 ${shot.shotNo} 视频任务`, '视频平台正在受理任务', 25) : null;
    const minSeconds = minimumVideoSeconds(profileId);
    const maxSeconds = maximumVideoSeconds(profileId);
    if (shot.duration < minSeconds || shot.duration > maxSeconds) {
      shot.duration = Math.max(minSeconds, Math.min(maxSeconds, shot.duration));
      const pack = currentPack();
      if (pack) pack.estimatedSeconds = pack.shots.reduce((sum, item) => sum + Number(item.duration), 0);
      const durationInput = $('shot-duration');
      if (persist && durationInput) durationInput.value = shot.duration;
      toast(`镜头时长已调整到平台的 ${minSeconds}–${maxSeconds} 秒范围。`);
    }
    if (persist) render();
    try {
      const references = collectShotReferences(pack, shot, true).slice(0, 4);
      const prompt = `${shot.videoPrompt || ''}${visualStylePrompt(pack)}${shotConsistencyPrompt(pack, shot).includes('【资产锚点】') ? '\n保持参考图中的角色、场景和道具设计不变，只执行本镜头动作。' : ''}`;
      shot.referenceSnapshot = references.slice();
      const result = await call('tools.generateVideo', { profileId, model, prompt, referenceImages: references, seconds: shot.duration, size: '720p' });
      assertProject(projectId);
      work?.update('正在保存视频任务', '记录任务编号和媒体档案', 85);
      const task = result.task;
      if (task.status === 'failed') throw new Error('平台返回视频任务失败，请检查平台设置后重试。');
      shot.videoAsset = { ...task, profileId, model, referenceSnapshot: references.slice(), createdAt: Date.now() };
      shot.videoGeneration = { profileId, model, prompt, referenceSnapshot: references.slice(), createdAt: Date.now() };
      shot.productionState = { ...shot.productionState, video: 'done', profileId };
      shot.videoTaskId ||= uid('task');
      state.project.tasks = list(state.project.tasks).filter(item => item.id !== shot.videoTaskId);
      shot.videoAsset.episodeId = currentEpisode()?.id || '';
      state.project.tasks.push({ id: shot.videoTaskId, episodeId: currentEpisode()?.id || '', shotNo: shot.shotNo, label: `镜头 ${shot.shotNo} 视频`, status: task.status || 'queued', statusText: videoStatusText(task), taskId: task.taskId, profileId, url: task.url || '', createdAt: Date.now() });
      if (persist) {
        if (!await saveProjects('视频任务已保存')) throw new Error('视频任务已创建，请重试保存，无需重新提交。');
        work.finish(videoStatusText(task));
      }
      return true;
    } catch (error) {
      if (persist) work?.finish(messageOf(error), true);
      else throw error;
      return false;
    } finally { state.mediaBusy = false; if (persist) render(); }
  }

  async function startProduction(resume = false) {
    const pack = currentPack();
    if (!pack?.shots?.length || projectBusy()) return;
    if (state.projectsReadError) return toast(state.projectsReadError, true);
    if (state.projectsWriteError) return toast('请先重试保存项目，再继续生产。', true);
    const projectId = state.project.id;
    const episodeId = currentEpisode()?.id || '';
    let job = list(state.project.productionJobs).find(item => item.episodeId === episodeId && (item.status === 'paused' || item.status === 'running'));
    if (resume && !job) return toast('没有可继续的任务。', true);
    ensurePackVisualFields(pack, state.project);
    const currentImageSelection = imageSelectionForPack(pack, state.mediaSelection.image);
    const activeSelection = { ...state.mediaSelection, image: currentImageSelection };
    const selection = job?.mediaSelection || activeSelection;
    const savedSelection = job?.mediaSelection || (job ? { image: { profileId: job.profileId }, video: { profileId: job.profileId } } : null);
    if (job && !mediaSelectionsMatch(savedSelection, activeSelection)) {
      toast('继续整集生产前，请恢复任务记录的图片与视频供应商选择。', true);
      state.view = 'media'; render(); return;
    }
    const imageConfig = mediaProfile(selection.image.profileId)?.config || {};
    const videoConfig = mediaProfile(selection.video.profileId)?.config || {};
    const canProduce = Boolean(imageConfig.apiKeySet && imageConfig.imageModel && imageConfig.imagePath && videoConfig.apiKeySet && videoConfig.videoModel && videoConfig.videoCreatePath && videoConfig.providerId !== 'openai');
    if (!canProduce) { toast('当前图片或视频供应商缺少 Key、模型或接口路径；请到模型与平台补齐配置。', true); state.view = 'media'; render(); return; }
    const minSeconds = minimumVideoSeconds(selection.video.profileId);
    const maxSeconds = maximumVideoSeconds(selection.video.profileId);
    const adjustedShots = list(pack.shots).filter(shot => Number(shot.duration) < minSeconds || Number(shot.duration) > maxSeconds);
    if (adjustedShots.length) {
      adjustedShots.forEach(shot => { shot.duration = Math.max(minSeconds, Math.min(maxSeconds, Number(shot.duration) || minSeconds)); });
      pack.estimatedSeconds = pack.shots.reduce((sum, shot) => sum + Number(shot.duration), 0);
      toast(`已将 ${adjustedShots.length} 个镜头时长调整到平台的 ${minSeconds}–${maxSeconds} 秒范围。`);
    }
    if (!job) {
      job = productionFlow.createProductionJob(pack, state.project.title, activeSelection, uid, Date.now(), episodeId);
      state.project.productionJobs = [...list(state.project.productionJobs), job];
    } else {
      job = productionFlow.resumeProductionJob(job);
      updateProductionJob(job);
    }
    state.project.stage = 'media'; state.batchRunning = true;
    const work = startWork('正在执行整集生产', '保存任务和镜头进度', productionFlow.productionPercent(job));
    try {
      if (!await saveProjects('整集生产任务已保存')) throw new Error('无法保存任务，已暂停生产。');
      assertProject(projectId); state.view = 'overview'; render();
      for (let index = 0; index < pack.shots.length; index += 1) {
        if (job.status === 'paused') break;
        const shot = pack.shots[index];
        work.update('正在执行整集生产', `准备镜头 ${shot.shotNo}/${pack.shots.length}`, productionFlow.productionPercent(job));
        shot.productionState ||= { image: shot.imageAsset ? 'done' : 'pending', video: shot.videoAsset ? 'done' : 'pending' };
        if (shot.imageAsset) {
          shot.productionState.image = 'done';
          if (job.shots[index].image !== 'done') { job = productionFlow.markProductionStep(job, index, 'image', 'done'); updateProductionJob(job); }
        }
        if (shot.videoAsset && shot.videoAsset.status !== 'failed') {
          shot.productionState.video = 'done';
          if (job.shots[index].video !== 'done') { job = productionFlow.markProductionStep(job, index, 'video', 'done'); updateProductionJob(job); }
        }
        if (!shot.imageAsset) {
          job = productionFlow.markProductionStep(job, index, 'image', 'running'); job.shots[index].attempts += 1; job.message = `镜头 ${shot.shotNo}/${pack.shots.length}：生成图片。`; updateProductionJob(job);
          if (!await saveProjects('正在生成图片')) throw new Error('生产进度保存失败，已停止整集任务。');
          if (job.status === 'paused') break;
          render();
          work.update('正在执行整集生产', job.message, productionFlow.productionPercent(job));
          try {
            shot.referenceAssetIds = job.shots[index].referenceAssetIds.slice();
            if (!shot.referenceSnapshot?.length && job.shots[index].referenceImages.length) shot.referenceImages = job.shots[index].referenceImages.slice();
            const imageOk = await generateShotImage(shot, false, selection.image);
            assertProject(projectId);
            if (!imageOk) throw new Error('图片任务没有执行。');
            job = productionFlow.markProductionStep(job, index, 'image', 'done'); shot.productionState.image = 'done'; updateProductionJob(job);
          } catch (error) { job = productionFlow.markProductionStep(job, index, 'image', 'failed', messageOf(error)); shot.productionState.image = 'failed'; updateProductionJob(job); break; }
          if (!await saveProjects('图片已保存')) throw new Error('镜头图片已生成，但项目保存失败。');
          assertProject(projectId);
          work.update('正在执行整集生产', `镜头 ${shot.shotNo}/${pack.shots.length}：图片已保存。`, productionFlow.productionPercent(job));
        }
        if (job.status === 'paused') break;
        if (!shot.videoAsset || shot.videoAsset.status === 'failed') {
          job = productionFlow.markProductionStep(job, index, 'video', 'running'); job.shots[index].attempts += 1; job.message = `镜头 ${shot.shotNo}/${pack.shots.length}：创建视频任务。`; updateProductionJob(job);
          if (!await saveProjects('正在创建视频任务')) throw new Error('生产进度保存失败，已停止整集任务。');
          if (job.status === 'paused') break;
          render();
          work.update('正在执行整集生产', job.message, productionFlow.productionPercent(job));
          try {
            shot.referenceAssetIds = job.shots[index].referenceAssetIds.slice();
            if (!shot.referenceSnapshot?.length && job.shots[index].referenceImages.length) shot.referenceImages = job.shots[index].referenceImages.slice();
            const videoOk = await generateShotVideo(shot, false, selection.video);
            assertProject(projectId);
            if (!videoOk) throw new Error('视频任务没有执行。');
            job = productionFlow.markProductionStep(job, index, 'video', 'done'); shot.productionState.video = 'done'; shot.productionState.profileId = job.profileId; updateProductionJob(job);
          } catch (error) { job = productionFlow.markProductionStep(job, index, 'video', 'failed', messageOf(error)); shot.productionState.video = 'failed'; updateProductionJob(job); break; }
          if (!await saveProjects('视频任务已保存')) throw new Error('视频任务已提交，但项目保存失败。');
          assertProject(projectId);
          work.update('正在执行整集生产', `镜头 ${shot.shotNo}/${pack.shots.length}：视频任务已提交。`, productionFlow.productionPercent(job));
        }
        render();
      }
      if (job.completed === job.total) {
        job.status = 'completed';
        job.message = '所有镜头的图片和视频任务都已提交。视频渲染进度请逐条查询。';
        job.finishedAt = Date.now();
      } else if (job.status === 'paused' && !job.shots.some(shot => shot.error)) {
        job.message = '已暂停。继续时会跳过已完成的步骤。';
      }
      state.project.stage = job.status === 'completed' ? 'media' : 'storyboard';
      updateProductionJob(job);
      work.update('正在执行整集生产', job.message, job.status === 'completed' ? 100 : productionFlow.productionPercent(job));
      if (!await saveProjects(job.status === 'completed' ? '整集任务已提交' : '整集生产任务已暂停')) throw new Error('生产进度写入失败，请先重试保存。');
      toast(job.status === 'completed' ? '整集素材任务已提交' : '生产已暂停，可点击继续');
    } catch (error) {
      if (state.project?.id === projectId && job.status !== 'completed') {
        job.status = 'paused';
        job.message = messageOf(error);
        updateProductionJob(job);
      }
      work.finish(messageOf(error), true);
    } finally {
      work.finish();
      state.batchRunning = false;
      render();
    }
  }

  function pauseProduction() {
    const job = list(state.project?.productionJobs).find(item => item.episodeId === currentEpisode()?.id && item.status === 'running');
    if (!job || !state.batchRunning) return;
    job.status = 'paused';
    job.message = '正在暂停，等待当前请求结束。';
    renderOverview();
    toast(job.message);
  }

  async function removeTaskRecord(id) {
    const task = list(state.project?.tasks).find(item => item.id === id);
    if (!task || projectBusy()) return;
    if (!await confirmAction('仅从项目中移除这条任务记录吗？视频仍在生成时不会被取消，已经生成的远端文件也不会被删除。', '移除本地记录')) return;
    if (!await savePendingEdits()) return;
    const previous = JSON.parse(JSON.stringify(state.project));
    state.project.tasks = list(state.project.tasks).filter(item => item.id !== id);
    if (task.taskId) {
      const shot = list(currentPack()?.shots).find(item => item.videoAsset?.taskId === task.taskId && (item.videoAsset.profileId || 'default') === (task.profileId || 'default'));
      if (shot) { shot.videoAsset = null; shot.videoGeneration = null; shot.productionState = { ...shot.productionState, video: 'pending' }; }
      state.project.productionJobs = list(state.project.productionJobs).filter(job => job.episodeId !== (task.episodeId || currentEpisode()?.id));
    }
    if (!await saveProjects('任务记录已移除')) {
      state.project = previous; state.projects = state.projects.map(project => project.id === previous.id ? previous : project); render(); return;
    }
    render(); toast('任务记录已移除，远端资源没有被删除。');
  }

  async function queryVideoTask(taskId, profileId) {
    if (projectBusy()) return toast('请等待当前操作完成。');
    const projectId = state.project?.id;
    const episodeId = currentEpisode()?.id;
    const work = startWork('正在查询视频任务', '向视频平台获取最新状态', 35);
    try {
      if (!taskId) throw new Error('视频任务编号为空，无法查询。');
      if (!profileId || !mediaProfile(profileId)?.config.apiKeySet) throw new Error('原视频供应商档案或 Key 不可用；请恢复该供应商配置后重试。');
      const matches = item => item?.taskId === taskId && (item.profileId || 'default') === profileId;
      const task = list(state.project?.tasks).find(matches);
      const shotRef = list(currentPack()?.shots).find(item => matches(item.videoAsset));
      if (!task && !shotRef) throw new Error('项目中已找不到该视频任务记录；可能已被移除或所属剧集已删除。');
      const result = await call('tools.videoStatus', { taskId, profileId });
      assertProject(projectId);
      work.update('正在保存任务状态', '更新镜头和项目任务列表', 85);
      if (task) {
        task.status = result.status;
        task.url = result.url || '';
        task.urlExpiresInHours = result.urlExpiresInHours || null;
        task.statusText = videoStatusText(task);
      }
      for (const shot of list(currentPack()?.shots)) {
        if (matches(shot.videoAsset)) {
          shot.videoAsset = { ...shot.videoAsset, ...result, profileId, taskId };
          if (result.status === 'failed') shot.productionState = { ...shot.productionState, video: 'failed' };
        }
      }
      if (!await saveProjects('视频任务状态已更新')) throw new Error('视频状态已返回，但项目保存失败。');
      render();
      work.finish(task.statusText, task.status === 'failed');
    } catch (error) { work.finish(messageOf(error), true); }
  }

  function assetCollectionForType(pack, type) {
    return type === '角色' ? list(pack.characters) : type === '场景' ? list(pack.scenes) : list(pack.items);
  }

  function assetAnchorKey(type) { return type === '角色' ? 'appearance' : 'visualAnchor'; }

  function assetGenerationPrompt(pack, item, type) {
    const anchor = item[assetAnchorKey(type)] || item.appearance || item.purpose || '';
    const defaults = type === '角色' ? '角色设定参考图，正面全身，清晰展示脸型、发型、服装、鞋子、配色和标志性道具，保持设计可复用，不要文字，不要水印。' : type === '场景' ? '场景设定参考图，空景，无人物，展示空间结构、机位、时间、光线方向、主色和可连续复用的环境细节，不要文字，不要水印。' : '道具设定参考图，白底或干净背景，展示形状、材质、颜色、尺度和关键细节，不要手持，不要文字，不要水印。';
    return [pack.visualBible?.stylePrompt, defaults, `${item.name}：${anchor}`, item.referencePrompt].filter(Boolean).join('\n');
  }

  function assetPreviewMarkup(item, type, index) {
    const reference = normalizeLocalReference(item.referenceImage);
    if (reference?.url) return `<div class="asset-preview"><img src="${esc(reference.url)}" alt="${esc(item.name)}参考图"></div>`;
    if (reference?.path) return `<div class="asset-preview" data-asset-preview data-asset-type="${type}" data-asset-index="${index}"><span>正在读取本地参考图…</span></div>`;
    return `<div class="asset-preview asset-placeholder"><span>${type === '角色' ? '♙' : type === '场景' ? '⌂' : '◇'}</span><small>尚未生成参考图</small></div>`;
  }

  function renderAssets() {
    const root = $('view-assets'); const pack = currentPack();
    if (!pack) { root.innerHTML = `<div class="empty-state"><div><h2>暂无资产</h2><p>生成故事后，鲸影会自动提取角色、场景和道具。</p></div></div>`; return; }
    ensurePackVisualFields(pack, state.project);
    const selection = imageSelectionForPack(pack);
    const selectedProfile = mediaProfile(selection.profileId);
    const lockLabel = pack.visualBible.locked ? '已锁定图片模型' : '锁定当前图片模型';
    const card = (item, type, index) => {
      const key = assetAnchorKey(type);
      const value = item[key] || item.appearance || item.purpose || '';
      const refs = list(item.referenceImages).join('\n');
      const hasReference = Boolean(item.referenceImage?.url || item.referenceImage?.path || refs);
      return `<article class="asset-card field"><div class="asset-card-topline"><span class="badge">${type}</span>${item.referenceLocked && hasReference ? '<span class="badge green">一致性锚点</span>' : ''}</div>${assetPreviewMarkup(item, type, index)}<h3>${esc(item.name)}</h3><label class="asset-edit-label" for="asset-${type}-${index}">${type === '角色' ? '外观锚点' : type === '场景' ? '空间视觉锚点' : '道具视觉锚点'}</label><textarea id="asset-${type}-${index}" data-asset-field data-asset-type="${type}" data-asset-index="${index}" data-asset-key="${key}" rows="3">${esc(value)}</textarea><label class="asset-edit-label" for="asset-prompt-${type}-${index}">参考图提示词</label><textarea id="asset-prompt-${type}-${index}" data-asset-reference-prompt data-asset-type="${type}" data-asset-index="${index}" rows="3" placeholder="留空使用自动提示">${esc(item.referencePrompt || '')}</textarea><label class="asset-edit-label" for="asset-refs-${type}-${index}">已有参考图 URL（可选，每行一个）</label><textarea id="asset-refs-${type}-${index}" data-asset-reference-urls data-asset-type="${type}" data-asset-index="${index}" rows="2" placeholder="https://…">${esc(refs)}</textarea><div class="button-row asset-actions"><button class="primary-button" data-generate-asset data-asset-type="${type}" data-asset-index="${index}" type="button" ${state.mediaBusy || !selectedProfile?.config?.apiKeySet ? 'disabled' : ''}>${state.mediaBusy ? '处理中…' : hasReference ? '重新生成参考图' : '生成参考图'}</button><button class="secondary-button" data-toggle-asset-lock data-asset-type="${type}" data-asset-index="${index}" type="button" ${hasReference ? '' : 'disabled'}>${item.referenceLocked && hasReference ? '取消锚点' : '设为一致性锚点'}</button><button class="secondary-button" data-asset-prompt="${esc(item.referencePrompt)}" type="button">复制提示</button><button class="danger-button" data-delete-asset data-asset-type="${type}" data-asset-index="${index}" type="button">删除资产</button></div></article>`;
    };
    const section = (type, title, note) => `<div class="section-card"><div class="section-card-head"><div><h3>${title}</h3><p class="muted">${note}</p></div><span class="badge">${assetCollectionForType(pack, type).length} 个</span></div><div class="asset-grid">${assetCollectionForType(pack, type).map((item, index) => card(item, type, index)).join('') || '<p class="muted">未提取到资产。</p>'}</div></div>`;
    root.innerHTML = `<div class="section-head"><div><p class="overline">STEP 03B / VISUAL BIBLE</p><h1>角色与场景</h1><p>先生成角色、场景和道具参考图，再把它们作为后续镜头的一致性锚点。</p></div><div class="button-row"><span class="badge">${assetCollections(pack).length} 个资产</span><button class="primary-button" id="save-assets" type="button">保存资产修改</button></div></div><section class="section-card visual-bible-card"><div class="section-card-head"><div><h3>全剧视觉圣经</h3><p class="muted">${selectedProfile ? `图片模型：${esc(selectedProfile.name)} / ${esc(selection.model || selectedProfile.config.imageModel || '')}` : '请先到模型与平台配置图片模型。'}；锁定后，资产和镜头会优先使用同一个图片模型。</p></div><span class="badge ${pack.visualBible.locked ? 'green' : 'amber'}">${pack.visualBible.locked ? '一致性已锁定' : '尚未锁定'}</span></div><div class="field"><label for="visual-style-prompt">全剧统一画风与一致性要求</label><textarea id="visual-style-prompt" rows="3">${esc(pack.visualBible.stylePrompt || '')}</textarea></div><div class="button-row" style="margin-top:10px"><button class="secondary-button" id="lock-visual-bible" type="button">${lockLabel}</button><span class="muted">${pack.visualBible.locked ? '如需换模型，先解锁，再到模型与平台切换。' : '建议在生成第一个资产参考图前锁定。'}</span></div></section>${section('角色','角色','外观、服装和声线固定；参考图建议使用正面全身锚点。')}${section('场景','场景','空间结构、时段和光线固定；场景参考图默认使用空景。')}${section('道具','道具','形状、材质、颜色和尺度固定；道具参考图用于跨镜复用。')}`;
    root.querySelectorAll('[data-asset-prompt]').forEach(button => button.addEventListener('click', () => {
      const cardNode = button.closest('.asset-card');
      const anchor = cardNode?.querySelector('[data-asset-field]')?.value.trim();
      const prompt = button.dataset.assetPrompt || cardNode?.querySelector('[data-asset-reference-prompt]')?.value.trim();
      return copyText([prompt, anchor, pack.visualBible.stylePrompt].filter(Boolean).join('\n'), '参考提示词已复制');
    }));
    root.querySelectorAll('[data-generate-asset]').forEach(button => button.addEventListener('click', () => { void generateAssetReference(button.dataset.assetType, Number(button.dataset.assetIndex)); }));
    root.querySelectorAll('[data-toggle-asset-lock]').forEach(button => button.addEventListener('click', () => {
      const item = assetCollectionForType(pack, button.dataset.assetType)[Number(button.dataset.assetIndex)];
      if (!item) return;
      item.referenceLocked = !item.referenceLocked;
      state.dirty = true;
      renderAssets();
    }));
    root.querySelectorAll('[data-delete-asset]').forEach(button => button.addEventListener('click', () => { void deletePackAsset(button.dataset.assetType, Number(button.dataset.assetIndex)); }));
    $('visual-style-prompt').addEventListener('input', event => { pack.visualBible.stylePrompt = event.target.value.trim(); state.dirty = true; });
    $('lock-visual-bible').addEventListener('click', async () => {
      if (pack.visualBible.locked) {
        pack.visualBible.locked = false;
        toast('已解锁图片模型，可切换新的模型。');
        renderAssets();
        return;
      }
      if (!selection.profileId || !selection.model) return toast('请先选择图片供应商和模型。', true);
      pack.visualBible.imageSelection = { profileId: selection.profileId, model: selection.model };
      pack.visualBible.locked = true;
      pack.visualBible.lockedAt = Date.now();
      if (await saveProjects('全剧图片模型已锁定')) { toast('全剧图片模型已锁定'); renderAssets(); }
    });
    $('save-assets').addEventListener('click', () => saveAssets());
    void loadAssetPreviews();
  }

  async function loadAssetPreviews() {
    const pack = currentPack();
    if (!pack) return;
    for (const node of $('view-assets').querySelectorAll('[data-asset-preview]')) {
      const item = assetCollectionForType(pack, node.dataset.assetType)[Number(node.dataset.assetIndex)];
      const path = item?.referenceImage?.path;
      if (!path) continue;
      try {
        const image = await call('tools.readImageAsset', { path });
        const img = new Image(); img.alt = `${item.name}参考图`; img.src = `data:${image.mimeType};base64,${image.base64}`; node.replaceChildren(img);
      } catch { node.textContent = '本地参考图读取失败'; }
    }
  }

  async function generateAssetReference(type, index) {
    const pack = currentPack();
    const collection = assetCollectionForType(pack, type);
    const item = collection[index];
    if (!pack || !item || state.mediaBusy || projectBusy()) return;
    if (!await saveAssets(false)) return;
    ensurePackVisualFields(pack, state.project);
    const selection = imageSelectionForPack(pack);
    const profile = mediaProfile(selection.profileId);
    if (!profile?.config?.apiKeySet || !selection.model) return toast('请先配置并选择图片供应商与模型。', true);
    if (!pack.visualBible.locked) {
      pack.visualBible.imageSelection = { ...selection };
      pack.visualBible.locked = true;
      pack.visualBible.lockedAt = Date.now();
      if (!await saveProjects('已锁定全剧图片模型')) return;
    }
    state.mediaBusy = true;
    const work = startWork(`正在生成${type}「${item.name}」参考图`, '建立漫剧一致性锚点', 20);
    renderAssets();
    try {
      const references = assetPublicReferences(item).slice(0, 4);
      const prompt = assetGenerationPrompt(pack, item, type);
      const portrait = state.project.ratio === '9:16';
      const config = profile.config;
      const size = config.providerId === 'seedream' ? (portrait ? '1440x2560' : '2560x1440') : config.providerId === 'agnes' ? '1024x768' : portrait ? '1024x1536' : '1536x1024';
      const result = await call('tools.generateImage', { profileId: selection.profileId, model: selection.model, prompt, referenceImages: references, size });
      assertProject(state.project.id);
      item.referenceImage = { ...result.asset, profileId: selection.profileId, model: selection.model, createdAt: Date.now() };
      item.imageGeneration = { profileId: selection.profileId, model: selection.model, prompt, referenceCount: references.length, createdAt: Date.now() };
      item.referenceLocked = true;
      if (!await saveProjects(`${type}参考图已保存`)) throw new Error('参考图已生成，但项目保存失败，请重试保存。');
      work.finish(result.asset?.url ? `${type}参考图已生成，可用于后续一致性引用。` : `${type}参考图已保存为本地预览；该平台未返回公网 URL，不能自动作为外部参考图。`);
    } catch (error) { work.finish(messageOf(error), true); }
    finally { state.mediaBusy = false; render(); }
  }

  async function deletePackAsset(type, index) {
    const pack = currentPack();
    const collection = assetCollectionForType(pack, type);
    const item = collection[index];
    if (!item || projectBusy()) return;
    if (!await confirmAction(`确定删除${type}「${item.name}」及其本地参考图吗？关联镜头引用和当前剧集的整集续跑进度也会清除。`)) return;
    if (!await saveAssets(false)) return;
    const before = JSON.parse(JSON.stringify(state.project));
    const assetId = item.id;
    const paths = localAssetPaths(item);
    collection.splice(index, 1);
    pack.visualBible.locked = false;
    pack.visualBible.imageSelection = null;
    state.project.productionJobs = list(state.project.productionJobs).filter(job => job.episodeId !== currentEpisode()?.id);
    for (const shot of list(pack.shots)) {
      shot.referenceAssetIds = list(shot.referenceAssetIds).filter(id => id !== assetId);
      if (type === '角色') shot.characters = list(shot.characters).filter(name => name !== item.name);
      if (type === '道具') shot.items = list(shot.items).filter(name => name !== item.name);
    }
    if (!await saveProjects('资产已删除')) { state.project = before; state.projects = state.projects.map(project => project.id === before.id ? before : project); render(); return; }
    const stillUsed = localAssetPaths(state.projects);
    const failures = await removeLocalAssetPaths(new Set([...paths].filter(assetPath => !stillUsed.has(assetPath))));
    render(); toast(failures.length ? `${type}已删除，但部分本地图片未能清理。` : `${type}及其本地参考图已删除。`, failures.length > 0);
  }

  async function saveAssets(showToast = true) {
    const pack = currentPack();
    if (!pack) return false;
    ensurePackVisualFields(pack, state.project);
    const work = startWork('正在保存资产修改', '写入角色、场景和道具锚点', 45);
    for (const field of $('view-assets').querySelectorAll('[data-asset-field]')) {
      const collection = assetCollectionForType(pack, field.dataset.assetType);
      collection[Number(field.dataset.assetIndex)][field.dataset.assetKey] = field.value.trim();
    }
    for (const field of $('view-assets').querySelectorAll('[data-asset-reference-prompt]')) {
      assetCollectionForType(pack, field.dataset.assetType)[Number(field.dataset.assetIndex)].referencePrompt = field.value.trim();
    }
    for (const field of $('view-assets').querySelectorAll('[data-asset-reference-urls]')) {
      const item = assetCollectionForType(pack, field.dataset.assetType)[Number(field.dataset.assetIndex)];
      const urls = field.value.split(/[\n,]/).map(value => value.trim()).filter(isReferenceUrl);
      item.referenceImages = [...new Set(urls)];
      if (!item.referenceImage && urls[0]) item.referenceImage = { url: urls[0], storage: 'url', createdAt: Date.now() };
      if (urls.length) item.referenceLocked = true;
    }
    const saved = await saveProjects('资产已保存');
    work.finish();
    if (saved && showToast) toast('资产修改已保存');
    return saved;
  }

  function profileCanGenerate(profile) {
    const config = profile?.config || {};
    return config.apiKeySet === true && Boolean(config.imagePath && (config.imageModel || list(config.imageModels).length));
  }

  function profileCanGenerateVideo(profile) {
    const config = profile?.config || {};
    return config.apiKeySet === true && config.providerId !== 'openai' && Boolean(config.videoCreatePath && (config.videoModel || list(config.videoModels).length));
  }

  function profileCanProduceEpisode(profile) {
    return profileCanGenerate(profile) && profileCanGenerateVideo(profile);
  }

  function mediaProfile(id) {
    return list(state.provider?.profiles).find(profile => profile.id === id) || null;
  }

  function mediaConfigFor(kind) {
    const selected = kind === 'image' ? imageSelectionForPack(currentPack(), state.mediaSelection.image) : state.mediaSelection[kind];
    const profile = mediaProfile(selected.profileId);
    return profile ? { ...profile.config, profileId: profile.id, [kind + 'Model']: selected.model || profile.config[kind + 'Model'] || list(profile.config[kind + 'Models'])[0] || '' } : {};
  }

  function imageSelectionForPack(pack, fallback = state.mediaSelection.image) {
    const locked = pack?.visualBible?.locked && pack.visualBible.imageSelection;
    return locked?.profileId && locked?.model ? locked : fallback;
  }

  function completeMediaSelection(selection, kind = 'image') {
    const profile = mediaProfile(selection?.profileId);
    const model = selection?.model || profile?.config?.[kind + 'Model'] || list(profile?.config?.[kind + 'Models'])[0] || '';
    return { profileId: selection?.profileId || 'default', model };
  }

  function mediaSelectionsMatch(saved, active) {
    if (!saved || !active) return false;
    for (const kind of ['image', 'video']) {
      const oldValue = saved[kind] || {};
      const currentValue = active[kind] || {};
      if (oldValue.profileId !== currentValue.profileId) return false;
      if (oldValue.model && currentValue.model && oldValue.model !== currentValue.model) return false;
    }
    return true;
  }

  function visualStylePrompt(pack) {
    return pack?.visualBible?.stylePrompt ? `\n【全剧一致性】${pack.visualBible.stylePrompt}` : '';
  }

  function assetCollections(pack) {
    return [...list(pack?.characters), ...list(pack?.scenes), ...list(pack?.items)];
  }

  function findAsset(pack, id) { return assetCollections(pack).find(item => item.id === id) || null; }

  function assetPublicReferences(asset) {
    return [...new Set([asset?.referenceImage?.url, ...list(asset?.referenceImages)].filter(isReferenceUrl))];
  }

  function collectShotReferences(pack, shot, includeShotImage = false) {
    const assets = [];
    list(shot?.referenceAssetIds).forEach(id => { const asset = findAsset(pack, id); if (asset) assets.push(asset); });
    list(shot?.characters).forEach(name => { const asset = list(pack?.characters).find(item => item.name === name); if (asset) assets.push(asset); });
    list(shot?.items).forEach(name => { const asset = list(pack?.items).find(item => item.name === name); if (asset) assets.push(asset); });
    const scene = list(pack?.scenes).find(item => item.name === shot?.scene);
    if (scene) assets.push(scene);
    const references = [...list(shot?.referenceImages).filter(isReferenceUrl), ...assets.flatMap(assetPublicReferences)];
    if (includeShotImage && isReferenceUrl(shot?.imageAsset?.url)) references.unshift(shot.imageAsset.url);
    return [...new Set(references)].slice(0, 4);
  }

  function shotConsistencyPrompt(pack, shot) {
    const names = [...list(shot?.characters), ...list(shot?.items), shot?.scene].filter(Boolean);
    const anchors = names.map(name => assetCollections(pack).find(item => item.name === name)).filter(Boolean).map(item => `${item.name}：${item.appearance || item.visualAnchor || item.styleAnchor || ''}`).filter(Boolean);
    return `${shot?.imagePrompt || ''}${visualStylePrompt(pack)}${anchors.length ? `\n【资产锚点】${anchors.join('；')}。保持脸型、发型、服装、空间结构、光线和道具材质不变，只改变本镜头要求的动作与构图。` : ''}`;
  }

  function editorConfig() {
    if (state.mediaDraft) return state.mediaDraft;
    const profile = mediaProfile(state.editingMediaProfileId);
    const custom = list(state.provider?.presets).find(item => item.id === 'custom') || { id: 'custom', name: '自定义供应商', baseUrl: '', imagePath: '/images/generations', videoCreatePath: '/videos', videoStatusPath: '/videos/{id}', imageModel: '', videoModel: '' };
    return profile ? { ...profile.config, id: profile.id, name: profile.name } : { ...custom, id: '', modelsPath: 'models', imageModels: [], videoModels: [], name: '' };
  }

  function defaultMediaSelection(provider) {
    const profiles = list(provider?.profiles);
    const choose = kind => {
      const field = kind + 'Model';
      const pathField = kind === 'image' ? 'imagePath' : 'videoCreatePath';
      const saved = provider?.selection?.[kind];
      const savedProfile = profiles.find(profile => profile.id === saved?.profileId);
      const savedModel = savedProfile?.config?.[field] || list(savedProfile?.config?.[kind + 'Models'])[0] || '';
      if (savedProfile && savedModel) return { profileId: savedProfile.id, model: savedModel };
      const defaultProfile = profiles.find(profile => profile.id === 'default');
      const modelFor = profile => profile?.config?.[field] || list(profile?.config?.[kind + 'Models'])[0] || '';
      const candidate = profiles.find(profile => profile.config?.apiKeySet && modelFor(profile) && profile.config[pathField]);
      const selected = defaultProfile?.config?.apiKeySet && modelFor(defaultProfile) ? defaultProfile : candidate || defaultProfile || profiles[0];
      return { profileId: selected?.id || 'default', model: modelFor(selected) };
    };
    return { image: choose('image'), video: choose('video') };
  }

  async function loadProvider() {
    try {
      const provider = await call('tools.getMediaConfig');
      const profiles = list(provider.profiles);
      const defaultProfile = profiles.find(item => item.id === 'default');
      const selected = profiles.find(profileCanProduceEpisode) ||
        profiles.find(profileCanGenerateVideo) ||
        (profileCanGenerate(defaultProfile) ? defaultProfile : profiles.find(profileCanGenerate)) ||
        defaultProfile || profiles[0];
      if (!selected) throw new Error('尚未配置媒体平台档案。');
      state.provider = provider;
      state.mediaSelection = provider.selection || defaultMediaSelection(provider);
      state.editingMediaProfileId = state.mediaSelection.image?.profileId || selected.id;
      state.mediaDraft = null;
    } catch (error) { state.provider = null; toast('媒体档案读取失败：' + messageOf(error), true); }
    try { state.textModels = await call('tools.listTextModels'); } catch { state.textModels = { providers: [] }; }
    try { state.textSelection = await call('tools.getTextModelSelection'); } catch { state.textSelection = { providerId: '', model: '' }; }
  }

  function selectedTextModel() {
    const provider = state.textModels.providers.find(item => item.id === state.textSelection.providerId);
    return provider?.models.find(item => item.id === state.textSelection.model) || null;
  }

  async function fetchProfileModels(kind) {
    if (!state.editingMediaProfileId && !await saveEditedProfile()) return;
    if (state.mediaDraft && !await saveEditedProfile()) return;
    const profileId = state.editingMediaProfileId;
    if (!mediaProfile(profileId)?.config.apiKeySet) return toast('请先保存并绑定此供应商的 API Key，再拉取模型。', true);
    const work = startWork(`正在拉取${kind === 'image' ? '图片' : '视频'}模型`, '请求供应商模型列表接口', 35);
    try { const result = await call('tools.fetchMediaModels', { profileId, kind }); state.provider = await call('tools.getMediaConfig'); state.mediaDraft = null; work.finish(result.message); renderMedia(); }
    catch (error) { work.finish(messageOf(error), true); }
  }

  function providerUrlOrigin(value) {
    try { return new URL(normalizeProviderBaseUrlInput(value)).origin; } catch { return ''; }
  }

  function normalizeProviderBaseUrlInput(value) {
    let input = String(value || '').trim();
    if (!input) return '';
    if (input.startsWith('//')) input = 'https:' + input;
    else if (!/^[a-z][a-z0-9+.-]*:\/\//i.test(input)) input = 'https://' + input;
    try {
      const url = new URL(input);
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password || url.search || url.hash) return value;
      if (url.protocol === 'http:' && !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname)) url.protocol = 'https:';
      url.pathname = url.pathname.replace(/\\/g, '/').replace(/\/{2,}/g, '/').replace(/\/$/, '');
      const suffixes = ['/contents/generations/tasks/{id}', '/contents/generations/tasks', '/images/generations', '/chat/completions', '/videos/{id}', '/videos', '/models'];
      const suffix = suffixes.find(item => url.pathname.toLowerCase().endsWith(item));
      if (suffix) url.pathname = url.pathname.slice(0, -suffix.length);
      return url.toString().replace(/\/$/, '');
    } catch { return value; }
  }

  async function saveEditedProfile() {
    const draft = editorConfig();
    const baseUrl = normalizeProviderBaseUrlInput($('media-base-url').value);
    if (!baseUrl) return toast('请粘贴供应商提供的 API 地址，例如 api.example.com/v1。', true);
    $('media-base-url').value = baseUrl;
    const name = $('media-profile-name').value.trim() || draft.name || new URL(baseUrl).hostname;
    $('media-profile-name').value = name;
    const apiKeyDraft = state.mediaApiKeyDraft.profileId === (draft.id || '') && state.mediaApiKeyDraft.origin === providerUrlOrigin(baseUrl) ? state.mediaApiKeyDraft.value : '';
    const input = { id: draft.id || uid('profile'), name, providerId: draft.providerId || 'custom', baseUrl, modelsPath: $('media-models-path').value.trim() || 'models', imagePath: $('media-image-path').value.trim(), videoCreatePath: $('media-video-create').value.trim(), videoStatusPath: $('media-video-status').value.trim(), imageModels: $('media-image-models').value.split(',').map(value => value.trim()).filter(Boolean), videoModels: $('media-video-models').value.split(',').map(value => value.trim()).filter(Boolean), apiKey: $('media-api-key').value || apiKeyDraft };
    const work = startWork(draft.id ? '正在保存供应商' : '正在新增供应商', '校验配置并安全保存 Key', 35);
    try {
      let result;
      if (input.id === 'default') {
        result = await call('tools.saveMediaConfig', input);
        state.editingMediaProfileId = 'default';
      } else {
        result = await call('tools.saveMediaProfile', input);
        state.editingMediaProfileId = result.id;
      }
      state.provider = await call('tools.getMediaConfig');
      state.mediaDraft = null;
      state.mediaApiKeyDraft = { profileId: '', origin: '', value: '' };
      work.finish(result.apiKeySet === false ? '供应商已保存，请绑定 API Key。' : '供应商已保存。', result.apiKeySet === false);
      renderMedia();
      return true;
    } catch (error) { work.finish(messageOf(error), true); return false; }
  }

  async function testProvider() {
    if (!state.editingMediaProfileId || state.mediaDraft) {
      if (!await saveEditedProfile()) return;
    }
    const profileId = state.editingMediaProfileId;
    if (!profileId || !mediaProfile(profileId)?.config.apiKeySet) return toast('请先粘贴 API Key 并保存供应商，再测试连接。', true);
    const work = startWork('正在测试平台连通性', '检查模型接口与 API Key', 35);
    try { const result = await call('tools.testMediaProvider', { profileId }); work.finish(); toast(result.message); }
    catch (error) { work.finish(messageOf(error), true); }
  }

  function renderMedia() {
    const root = $('view-media');
    const provider = state.provider || { profiles: [], presets: [] };
    const profiles = list(provider.profiles);
    const presets = list(provider.presets).map(preset => preset.id === 'agnes' ? { ...preset, kind: '已验证 API', capabilities: ['文生图', '文生视频', '首尾帧视频'] } : preset);
    const selectedModel = selectedTextModel();
    const activeProfile = mediaProfile(state.editingMediaProfileId);
    const editor = editorConfig();
    const pack = currentPack();
    const imageSelection = imageSelectionForPack(pack, state.mediaSelection.image);
    const videoSelection = state.mediaSelection.video;
    const imageSelectionLocked = Boolean(pack?.visualBible?.locked);
    const optionList = (kind, selected) => profiles.filter(profile => kind === 'image' ? profile.config?.imagePath : profile.config?.providerId !== 'openai' && profile.config?.videoCreatePath).flatMap(profile => {
      const models = list(profile.config?.[kind + 'Models']);
      const current = selected.profileId === profile.id && selected.model && !models.includes(selected.model) ? [selected.model] : [];
      return [...new Set([...models, ...current])].map(model => `<option value="${esc(profile.id)}::${esc(model)}" ${selected.profileId === profile.id && selected.model === model ? 'selected' : ''}>${esc(profile.name)} / ${esc(model)}</option>`);
    }).join('');
    const keyNeedsRefresh = Boolean(editor.keyOrigin) && editor.keyOrigin !== editor.baseOrigin;
    const profileOptions = profiles.map(profile => `<option value="${esc(profile.id)}" ${profile.id === state.editingMediaProfileId ? 'selected' : ''}>${esc(profile.name)}${profile.config?.apiKeySet ? '（Key 已绑定）' : '（未绑定 Key）'}</option>`).join('');
    const pathFields = `<details class="section-card"><summary>高级接口路径（一般不用改）</summary><p class="muted">通常填写 Base URL 和 Key 后即可使用。只有平台文档提供了不同接口路径时，才需要展开修改。</p><div class="field-grid" style="margin-top:12px"><div class="field"><label for="media-models-path">模型列表路径</label><input id="media-models-path" value="${esc(editor.modelsPath || 'models')}" placeholder="models"></div><div class="field"><label for="media-image-path">图片生成路径</label><input id="media-image-path" value="${esc(editor.imagePath || '')}" placeholder="images/generations"></div><div class="field"><label for="media-video-create">视频创建路径</label><input id="media-video-create" value="${esc(editor.videoCreatePath || '')}" placeholder="videos"></div><div class="field"><label for="media-video-status">视频状态路径</label><input id="media-video-status" value="${esc(editor.videoStatusPath || '')}" placeholder="videos/{id}"></div></div></details>`;
    root.innerHTML = `<div class="section-head"><div><p class="overline">MODEL ROOM / 工作区模型</p><h1>图片与视频平台</h1><p>图片和视频分别选择供应商及模型；官方预设与自定义供应商均可保存多份。</p></div><button class="secondary-button" id="refresh-models" type="button">刷新文本模型</button></div>
      <div class="section-card model-select-card"><div class="section-card-head"><div><h3>故事文本模型</h3><p class="muted">${selectedModel ? `当前：${esc(selectedModel.name)}` : '尚未选择文本模型。'}</p></div><span class="badge ${selectedModel ? 'green' : 'amber'}">${selectedModel ? '工作区已选择' : '需要选择'}</span></div><div class="field-grid"><div class="field full"><label for="text-model-select">已配置的文本模型</label><select id="text-model-select"><option value="">请选择供应商 / 模型</option>${state.textModels.providers.flatMap(item => item.models.map(model => `<option value="${esc(item.id)}::${esc(model.id)}" ${state.textSelection.providerId === item.id && state.textSelection.model === model.id ? 'selected' : ''}>${esc(item.name)} / ${esc(model.name)}</option>`)).join('')}</select></div></div></div>
      <div class="media-kind-grid"><section class="section-card"><div class="section-card-head"><div><h3>图片模型</h3><p class="muted">${imageSelectionLocked ? '已被当前剧集视觉圣经锁定，先到“角色与场景”解锁才能更换。' : '图片生成只使用这里选定的供应商和模型。'}</p></div><span class="badge ${imageSelectionLocked ? 'green' : ''}">${imageSelectionLocked ? '一致性锁定' : '可切换'}</span></div><label for="media-image-selection">图片供应商 / 模型</label><select id="media-image-selection" ${imageSelectionLocked ? 'disabled' : ''}><option value="">请选择图片模型</option>${optionList('image', imageSelection)}</select><p class="muted">${mediaProfile(imageSelection.profileId)?.config.apiKeySet ? 'Key 已绑定' : '请先在下方配置供应商和 Key'}</p></section><section class="section-card"><div class="section-card-head"><div><h3>视频模型</h3><p class="muted">视频任务使用独立供应商和模型，不受图片选择影响。</p></div></div><label for="media-video-selection">视频供应商 / 模型</label><select id="media-video-selection"><option value="">请选择视频模型</option>${optionList('video', videoSelection)}</select><p class="muted">${mediaProfile(videoSelection.profileId)?.config.apiKeySet ? 'Key 已绑定' : '请先在下方配置供应商和 Key'}</p></section></div>
      <div class="section-head" style="margin-top:22px"><div><p class="overline">SUPPLIERS / 供应商目录</p><h2>供应商与模型</h2><p>每家供应商独立保存 URL、Key 和候选模型；拉取不会自动替换当前选择。</p></div><div class="button-row"><label class="field"><span class="sr-only">编辑供应商</span><select id="media-editor-profile">${profileOptions}<option value="__new__">＋ 新增供应商</option></select></label><button class="secondary-button" id="new-custom-provider" type="button">新增自定义供应商</button></div></div>
      <section class="section-card"><div class="section-card-head"><div><h3>${esc(activeProfile?.name || '新供应商')}</h3><span class="badge ${editor.apiKeySet ? 'green' : 'amber'}">${editor.apiKeySet ? 'Key 已绑定' : '未绑定 Key'}</span></div><div class="button-row"><button class="secondary-button" id="test-provider" type="button">测试连接</button><button class="primary-button" id="save-profile" type="button">${editor.id ? '保存供应商' : '新增供应商'}</button></div></div>
        <div class="provider-grid">${presets.map(item => `<button class="provider-card ${editor.providerId === item.id ? 'selected' : ''}" data-preset-id="${item.id}" type="button"><strong>${esc(item.name)}</strong><span>${esc(item.kind)}<br>${esc(list(item.capabilities).join(' · '))}</span></button>`).join('')}</div>
        <div class="field-grid"><div class="field"><label for="media-profile-name">供应商名称（可留空）</label><input id="media-profile-name" maxlength="120" value="${esc(editor.name || '')}" placeholder="留空时自动使用 API 域名"></div><div class="field"><label for="media-base-url">服务地址（Base URL）</label><input id="media-base-url" type="text" inputmode="url" autocapitalize="none" spellcheck="false" autocomplete="url" value="${esc(editor.baseUrl || '')}" placeholder="粘贴服务商给你的 API 地址"><small class="muted">可填写 api.example.com/v1 或完整地址；会自动补 https://、去掉末尾斜杠和常见接口后缀。</small></div><div class="field"><label for="media-api-key">API Key ${keyNeedsRefresh ? '（地址已变更，请重新粘贴 Key）' : editor.apiKeySet ? '（已保存，留空保持不变）' : ''}</label><input id="media-api-key" type="password" autocomplete="off" placeholder="直接粘贴 sk-… 或 Bearer sk-…"><small class="muted">Key 只保存在 AiCode 加密存储中，不会显示或写入项目。</small></div>${pathFields}</div>
        <div class="section-card-head" style="margin-top:16px"><h3>图片模型</h3><button class="secondary-button" id="fetch-image-models" type="button">拉取图片模型</button></div><div class="field full"><label for="media-image-models">模型 ID（逗号分隔，可手动填写）</label><input id="media-image-models" list="media-image-model-options" value="${esc(list(editor.imageModels).join(', '))}" placeholder="例如：model-image-v1"><datalist id="media-image-model-options">${list(editor.imageModels).map(id => `<option value="${esc(id)}">`).join('')}</datalist></div>
        <div class="section-card-head" style="margin-top:14px"><h3>视频模型</h3><button class="secondary-button" id="fetch-video-models" type="button">拉取视频模型</button></div><div class="field full"><label for="media-video-models">模型 ID（逗号分隔，可手动填写）</label><input id="media-video-models" list="media-video-model-options" value="${esc(list(editor.videoModels).join(', '))}" placeholder="例如：model-video-v1"><datalist id="media-video-model-options">${list(editor.videoModels).map(id => `<option value="${esc(id)}">`).join('')}</datalist></div>
        <p class="muted" role="status" id="media-provider-status" aria-live="polite">${editor.baseUrl ? `当前地址：${esc(editor.baseUrl)}` : '只需填写 API 地址和 Key，名称可留空自动生成；再点“拉取图片模型”或“拉取视频模型”。常见接口后缀会自动识别，接口路径通常不用展开修改。'}</p>
      </section>`;
    const readDraft = () => {
      const base = editor.providerId === 'custom' ? presets.find(item => item.id === 'custom') || { id: 'custom', name: '自定义供应商', baseUrl: '', imagePath: '', videoCreatePath: '', videoStatusPath: '' } : presets.find(item => item.id === editor.providerId) || { id: 'custom', name: '自定义供应商', baseUrl: '', imagePath: '', videoCreatePath: '', videoStatusPath: '' };
      return {
        ...base,
        ...editor,
        id: editor.id || '', name: $('media-profile-name').value.trim(), providerId: base.id,
        baseUrl: $('media-base-url').value.trim(), modelsPath: $('media-models-path')?.value.trim() || 'models',
        imagePath: $('media-image-path')?.value.trim() || base.imagePath || '',
        videoCreatePath: $('media-video-create')?.value.trim() || base.videoCreatePath || '',
        videoStatusPath: $('media-video-status')?.value.trim() || base.videoStatusPath || '',
        imageModels: $('media-image-models').value.split(',').map(item => item.trim()).filter(Boolean),
        videoModels: $('media-video-models').value.split(',').map(item => item.trim()).filter(Boolean)
      };
    };
    const setDraft = value => { state.mediaDraft = value; renderMedia(); };
    const syncDraftFields = () => { state.mediaDraft = readDraft(); };
    root.querySelectorAll('[data-preset-id]').forEach(button => button.addEventListener('click', () => {
      const preset = presets.find(item => item.id === button.dataset.presetId);
      if (!preset) return;
      const previous = readDraft();
      const nextBaseUrl = preset.baseUrl || '';
      if (state.mediaApiKeyDraft.value && state.mediaApiKeyDraft.origin !== providerUrlOrigin(nextBaseUrl)) state.mediaApiKeyDraft = { profileId: '', origin: '', value: '' };
      state.mediaDraft = { ...previous, ...preset, id: editor.id || '', name: $('media-profile-name').value.trim() || (editor.id ? editor.name : preset.name), providerId: preset.id, baseUrl: nextBaseUrl, modelsPath: preset.modelsPath || 'models', imagePath: preset.imagePath || '', videoCreatePath: preset.videoCreatePath || '', videoStatusPath: preset.videoStatusPath || '', imageModels: list(preset.imageModels).length ? preset.imageModels : preset.imageModel ? [preset.imageModel] : previous.imageModels, videoModels: list(preset.videoModels).length ? preset.videoModels : preset.videoModel ? [preset.videoModel] : previous.videoModels };
      renderMedia();
    }));
    root.querySelectorAll('#media-profile-name,#media-image-models,#media-video-models,#media-models-path,#media-image-path,#media-video-create,#media-video-status').forEach(input => input?.addEventListener('input', syncDraftFields));
    $('media-api-key').addEventListener('input', event => {
      const profileId = editor.id || '';
      const origin = providerUrlOrigin($('media-base-url').value);
      state.mediaApiKeyDraft = { profileId, origin, value: event.target.value };
      syncDraftFields();
    });
    $('media-base-url').addEventListener('input', () => {
      const profileId = editor.id || '';
      const origin = providerUrlOrigin($('media-base-url').value);
      if (state.mediaApiKeyDraft.value && (state.mediaApiKeyDraft.profileId !== profileId || state.mediaApiKeyDraft.origin !== origin)) {
        state.mediaApiKeyDraft = { profileId, origin, value: '' };
        $('media-api-key').value = '';
        toast('服务地址已更换，请重新粘贴对应 API Key。', true);
      }
      syncDraftFields();
    });
    $('media-base-url').addEventListener('blur', event => { event.target.value = normalizeProviderBaseUrlInput(event.target.value); syncDraftFields(); });
    $('media-editor-profile').addEventListener('change', event => {
      state.mediaApiKeyDraft = { profileId: '', origin: '', value: '' };
      state.mediaDraft = null;
      state.editingMediaProfileId = event.target.value === '__new__' ? '' : event.target.value;
      if (event.target.value === '__new__') state.mediaDraft = { ...(presets.find(item => item.id === 'custom') || { id: 'custom', name: '自定义供应商', baseUrl: '', imagePath: '', videoCreatePath: '', videoStatusPath: '' }), id: '', name: '', modelsPath: 'models', imageModels: [], videoModels: [] };
      renderMedia();
    });
    $('new-custom-provider').addEventListener('click', () => {
      state.mediaApiKeyDraft = { profileId: '', origin: '', value: '' };
      state.editingMediaProfileId = '';
      state.mediaDraft = { ...(presets.find(item => item.id === 'custom') || { id: 'custom', name: '自定义供应商', baseUrl: '', imagePath: '', videoCreatePath: '', videoStatusPath: '' }), id: '', name: '', modelsPath: 'models', imageModels: [], videoModels: [] };
      renderMedia();
    });
    const saveSelection = async kind => {
      const value = $(`media-${kind}-selection`).value;
      if (!value) return;
      const [profileId, ...rest] = value.split('::');
      const model = rest.join('::');
      const work = startWork(`正在保存${kind === 'image' ? '图片' : '视频'}模型选择`, '写入独立媒体选择', 45);
      try {
        const result = await call('tools.saveMediaSelection', { kind, profileId, model });
        state.mediaSelection = result.selection;
        work.finish(result.message);
        renderMedia();
      } catch (error) { work.finish(messageOf(error), true); }
    };
    $('media-image-selection').addEventListener('change', () => { void saveSelection('image'); });
    $('media-video-selection').addEventListener('change', () => { void saveSelection('video'); });
    $('fetch-image-models').addEventListener('click', () => { void fetchProfileModels('image'); });
    $('fetch-video-models').addEventListener('click', () => { void fetchProfileModels('video'); });
    $('save-profile').addEventListener('click', () => { void saveEditedProfile(); });
    $('test-provider').addEventListener('click', () => { void testProvider(); });
    $('text-model-select').addEventListener('change', async event => {
      const [providerId, model] = event.target.value.split('::');
      if (!providerId || !model) return;
      const work = startWork('正在保存文本模型选择', '写入工作区模型设置', 35);
      try { state.textSelection = await call('tools.saveTextModelSelection', { providerId, model }); work.finish('工作区文本模型已保存'); renderMedia(); }
      catch (error) { work.finish(messageOf(error), true); }
    });
    $('refresh-models').addEventListener('click', async () => {
      const work = startWork('正在刷新模型列表', '读取 AiCode 已配置模型', 40);
      try { state.textModels = await call('tools.listTextModels'); work.finish('模型列表已刷新'); renderMedia(); }
      catch (error) { work.finish(messageOf(error), true); }
    });
  }


  function renderExport() {
    const root = $('view-export'); const pack = currentPack(); if (!pack) { root.innerHTML = '<div class="empty-state"><div><h2>暂无可导出内容</h2><p>先生成故事结构和分镜。</p></div></div>'; return; }
    const shotText = list(pack.shots).map(shot => [`【镜头 ${String(shot.shotNo).padStart(2,'0')}｜${shot.duration}秒｜${shot.scene}｜${shot.shotSize}】`,`画面：${shot.imagePrompt}`,`动作：${shot.action}`,`视频：${shot.videoPrompt}`,`台词：${list(shot.dialogue).map(line => `${line.speaker}：${line.text}`).join('；') || '无对白'}`,`配音：${shot.voicePrompt}`,`运镜：${shot.camera}`,`声音：${shot.sound}`].join('\n')).join('\n\n');
    const json = JSON.stringify({ ...pack, tasks: state.project.tasks }, null, 2); const markdown = `# ${pack.title} · ${pack.episodeTitle}\n\n## 梗概\n${pack.synopsis}\n\n## 结尾钩子\n${pack.endingHook}\n\n## 分镜\n\n${shotText}`;
    root.innerHTML = `<div class="section-head"><div><p class="overline">STEP 05 / EXPORT</p><h1>导出投产包</h1><p>把结构化内容交给下游图片、视频、配音或剪辑工具。</p></div><div class="button-row"><button class="secondary-button" id="copy-json" type="button">复制 JSON</button><button class="primary-button" id="save-export" type="button">保存到工作区</button></div></div><div class="export-grid"><article class="export-block" style="grid-column:1/-1"><h3>分镜提示词</h3><pre>${esc(shotText)}</pre></article><article class="export-block"><h3>Markdown 分镜表</h3><pre>${esc(markdown)}</pre><button class="secondary-button" id="copy-markdown" type="button" style="margin-top:10px">复制 Markdown</button></article><article class="export-block"><h3>结构化 JSON</h3><pre>${esc(json)}</pre></article></div>`;
    $('copy-json').addEventListener('click', () => copyText(json, 'JSON 已复制'));
    $('copy-markdown').addEventListener('click', () => copyText(markdown, 'Markdown 已复制'));
    $('save-export').addEventListener('click', () => { if (!projectBusy()) return saveExports(json, markdown); });
  }

  async function saveExports(json, markdown) {
    const projectId = state.project?.id;
    const work = startWork('正在保存投产包', '准备写入工作区', 20);
    try {
      const context = await bridge().context();
      assertProject(projectId);
      const root = (context.workspace || '.') + '/鲸影产出/' + safeFilePart(state.project.title);
      await bridge().fs.mkdir(root);
      work.update('正在保存投产包', '写入 JSON 与 Markdown 文件', 65);
      await bridge().fs.write(root + '/漫剧生产包.json', json);
      await bridge().fs.write(root + '/分镜提示词.md', markdown);
      work.finish('已保存到工作区 / 鲸影产出/' + safeFilePart(state.project.title));
    } catch (error) { work.finish(messageOf(error), true); }
  }

  function renderInspector() {
    const pack = currentPack(); $('inspector-title').textContent = state.view === 'media' ? '接入说明' : state.view === 'storyboard' && pack ? `镜头 ${String(state.shotIndex + 1).padStart(2,'0')} 检查` : '下一步怎么做';
    $('inspector-body').innerHTML = state.view === 'media' ? '<p>鲸影只接收你明确保存的 API Key。Key 通过 AiCode 加密存储，项目 JSON 不包含 Key。</p><div class="inspector-note"><p>豆包/火山方舟适合国内图片与视频；Meta Muse 需要自己的 Model API Key；OpenAI 当前只列图片能力。</p></div>' : state.view === 'storyboard' && pack ? `<p><b>${esc(pack.shots[state.shotIndex]?.scene || '当前镜头')}</b></p><p>检查服装、道具、光线和位置是否承接上一镜。</p><div class="inspector-note"><p>没有平台 Key 也可以继续改提示词和导出投产包。</p></div>` : '<p>当前阶段完成后，点击工作流下一步。鲸影会保留你的编辑内容。</p><div class="inspector-note"><p>建议：先生成故事，再确认角色和场景锚点，最后批量生成视频。</p></div>';
  }

  function render() {
    document.documentElement.dataset.theme = state.theme;
    document.querySelectorAll('.view-panel').forEach(panel => { panel.hidden = panel.id !== 'view-' + state.view; panel.classList.toggle('active-view', panel.id === 'view-' + state.view); });
    document.querySelectorAll('.nav-item').forEach(item => item.classList.toggle('active', item.dataset.view === state.view));
    document.querySelectorAll('.float-nav-item').forEach(item => item.classList.toggle('active', item.dataset.floatView === state.view));
    updateCrumb(); renderProjectList();
    if (state.view === 'overview') renderOverview(); else if (state.view === 'story') renderStory(); else if (state.view === 'storyboard') renderStoryboardStudio(); else if (state.view === 'assets') renderAssets(); else if (state.view === 'media') renderMedia(); else if (state.view === 'export') renderExport();
    renderInspector();
  }

  async function openProjectDialog() {
    if (state.projectsReadError) return toast(state.projectsReadError, true);
    if (projectBusy()) return toast('当前项目仍在处理中，请完成当前操作后再新建项目。', true);
    if (!await savePendingEdits()) return;
    $('project-form').reset();
    $('project-feedback').hidden = true;
    $('project-import-mode').value = 'reuse';
    openModal('project-dialog');
  }

  async function createProject(event) {
    event.preventDefault();
    if (projectBusy() || state.creating) return;
    const title = $('project-title').value.trim();
    const feedback = $('project-feedback');
    if (!title) { feedback.hidden = false; feedback.textContent = '请填写作品名。'; $('project-title').focus(); return; }
    const previous = state.project;
    const previousEpisodeId = state.episodeId;
    const cover = $('project-cover').files?.[0];
    state.creating = true;
    const work = startWork('正在创建项目', cover ? '正在处理封面与氛围色…' : '正在整理项目设置…', 25);
    const controls = [...$('project-form').elements];
    controls.forEach(node => { node.disabled = true; });
    try {
      const { coverUrl, palette } = cover ? await readCover(cover) : {};
      work.update('正在创建项目', '正在保存项目…', 80);
      const project = { ...emptyProject(), title, style: $('project-style').value, ratio: $('project-ratio').value, targetSeconds: Number($('project-seconds').value), coverName: cover?.name || '', coverUrl, palette };
      const reuseNovel = $('project-import-mode').value === 'reuse' && Boolean(previous?.novel);
      project.episodes = [{ id: uid('episode'), title: '第一集', status: 'draft', pack: null, source: reuseNovel ? previous.novel : '', sourceInitialized: reuseNovel, updatedAt: Date.now() }];
      state.project = normalizeProject(project);
      state.episodeId = state.project.episodes[0].id;
      state.project.activeEpisodeId = state.episodeId;
      state.projects.unshift(state.project);
      const saved = await saveProjects('项目已创建');
      if (!saved) {
        state.projects.shift();
        state.project = previous;
        state.episodeId = previousEpisodeId;
        feedback.textContent = state.projectsWriteError || state.projectsReadError;
        state.projectsWriteError = '';
        showStorageStatus();
        return;
      }
      state.view = 'overview';
      state.shotIndex = 0;
      state.storyTab = 'structure';
    } catch (error) { feedback.textContent = messageOf(error); return; }
    finally {
      state.creating = false;
      controls.forEach(node => { node.disabled = false; });
      work.finish();
    }
    closeModal($('project-dialog'));
    render();
    toast('项目已创建，先导入小说吧');
  }

  function handleAction(action) {
    if (action === 'guide') return toggleGuide();
    if (action === 'pause-production') return pauseProduction();
    if (projectBusy()) return toast('请等待当前操作完成。');
    if (action === 'auto-production') return startProduction(false);
    if (action === 'resume-production') return startProduction(true);
    if (action === 'import' || action === 'edit-novel') {
      state.storyTab = 'novel';
      state.view = 'story';
    } else if (['story', 'storyboard', 'assets', 'media', 'export'].includes(action)) {
      state.storyTab = 'structure';
      state.view = action;
    } else return;
    render();
    window.scrollTo(0, 0);
  }

  async function init() {
    document.documentElement.dataset.theme = state.theme;
    render();
    $('views').addEventListener('input', event => {
      if (event.target.matches('#view-story textarea, #view-story input:not([type="file"]), #view-storyboard input, #view-storyboard textarea, [data-asset-field], [data-asset-reference-prompt], [data-asset-reference-urls], #visual-style-prompt')) {
        state.dirty = true;
        $('save-status').textContent = '有未保存的修改';
      }
    });
    document.querySelectorAll('.nav-item, [data-float-view]').forEach(button => button.addEventListener('click', async () => {
      if (guideOpen) closeGuideFromNavigation();
      const next = button.dataset.view || button.dataset.floatView;
      if (next === state.view) return;
      if (projectBusy()) return toast('请等待当前操作完成后再切换页面。');
      if (!await savePendingEdits()) return;
      state.view = next;
      render();
      window.scrollTo(0, 0);
    }));
    $('sidebar-toggle').addEventListener('click', () => document.querySelector('.app-shell').classList.toggle('sidebar-collapsed'));
    $('new-project').addEventListener('click', openProjectDialog);
    $('project-form').addEventListener('submit', createProject);
    $('episode-form').addEventListener('submit', submitEpisode);
    $('refresh-projects').addEventListener('click', refreshProjects);
    $('project-retry').addEventListener('click', async () => {
      if (projectBusy()) return;
      if (state.projectsReadError) return refreshProjects();
      if (await savePendingEdits()) { render(); toast('已重新保存项目'); }
    });
    $('help-button').addEventListener('click', toggleGuide);
    document.querySelectorAll('[data-close-dialog]').forEach(button => button.addEventListener('click', event => {
      event.stopPropagation();
      if (event.currentTarget.closest('#help-dialog')) closeGuide();
      else closeModal(event.currentTarget.closest('.help-dialog'));
    }));
    $('confirm-accept').addEventListener('click', () => resolveConfirmation(true));
    $('confirm-dialog').querySelectorAll('[data-confirm-cancel]').forEach(button => button.addEventListener('click', () => resolveConfirmation(false)));
    $('confirm-dialog').addEventListener('click', event => { if (event.target === $('confirm-dialog')) resolveConfirmation(false); });
    $('help-dialog').addEventListener('click', event => {
      if (event.target === $('help-dialog')) closeGuide();
    });
    $('project-dialog').addEventListener('click', event => { if (event.target === $('project-dialog')) closeModal($('project-dialog')); });
    document.addEventListener('keydown', event => {
      if (event.key === 'Escape' && (event.isComposing || event.keyCode === 229)) return;
      const modal = guideOpen ? $('help-dialog') : activeModal;
      if (event.key === 'Escape' && guideOpen) { closeGuide(); return; }
      if (event.key === 'Escape' && activeModal) { closeModal(activeModal); return; }
      if (event.key !== 'Tab' || !modal || modal.hidden) return;
      const focusable = [...modal.querySelectorAll('button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])')].filter(node => node.getClientRects().length);
      if (!focusable.length) { event.preventDefault(); modal.focus(); return; }
      const first = focusable[0]; const last = focusable[focusable.length - 1];
      if (event.shiftKey && (document.activeElement === first || !modal.contains(document.activeElement))) { event.preventDefault(); last.focus(); }
      else if (!event.shiftKey && (document.activeElement === last || !modal.contains(document.activeElement))) { event.preventDefault(); first.focus(); }
    });
    window.aicode?.ui?.onBack?.(() => {
      if (guideOpen) { closeGuide(); return true; }
      if (confirmResolver) { resolveConfirmation(false); return true; }
      if (activeModal) { closeModal(activeModal); return true; }
      return false;
    });
    $('theme-button').addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = state.theme;
      try { localStorage.setItem('jingying.theme', state.theme); } catch { /* 主题仍在当前页面生效 */ }
    });
    $('close-inspector').addEventListener('click', () => { document.querySelector('.inspector').classList.toggle('collapsed'); });
    const initWork = startWork('正在加载工作区', '读取本地项目', 20);
    try {
      await readProjects();
      initWork.update('正在加载工作区', '读取模型与媒体平台配置', 65);
      await loadProvider();
      initWork.update('正在加载工作区', '完成界面初始化', 95);
      render();
      initWork.finish();
    } catch (error) {
      initWork.finish('加载工作区失败：' + messageOf(error), true);
      render();
    }
  }
  window.addEventListener('error', event => {
    const note = $('startup-note');
    if (note) note.textContent = '页面脚本启动失败：' + (event.message || '请在 AiCode 插件详情中重载鲸影。');
  });
  window.addEventListener('unhandledrejection', event => {
    const note = $('startup-note');
    if (note) note.textContent = '鲸影初始化失败：' + messageOf(event.reason);
  });
  void init().catch(error => {
    const note = $('startup-note');
    if (note) note.textContent = '鲸影初始化失败：' + messageOf(error);
  });
})();
