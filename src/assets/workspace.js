(() => {
  'use strict';
  const TYPES = {text:'文本', character:'角色', scene:'场景', shot:'分镜', image:'图片', video:'视频', audio:'音频', director:'导演台'};
  const STEPS = [['project_setup','项目设定'],['story','故事大纲'],['characters','角色设定'],['scenes','场景设计'],['storyboard','分镜编排'],['images','图片素材'],['videos','视频制作'],['audio','音频'],['delivery','成片交付']];
  const STATUS = {draft:'草稿', ready:'待确认', approved:'已确认', generating:'生成中', done:'已完成', error:'需处理'};
  const bound = new WeakMap();
  let model = null, loading = null, loaded = false, editable = false, dirty = false, revision = 0, currentProjectId = 'default', projects = [{id:'default',title:'默认项目'}];
  let selected = '', connecting = false, connectFrom = '', drag = null, mentionTarget = null;
  let saveTimer = null, saveQueue = Promise.resolve(), zoom = 1;
  const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
  const finite = (value, fallback) => Number.isFinite(Number(value)) ? Number(value) : fallback;
  const text = value => value == null ? '' : typeof value === 'string' ? value : JSON.stringify(value, null, 2);
  const escape = value => typeof esc === 'function' ? esc(text(value)) : text(value).replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const el = id => typeof $ === 'function' ? $(id) : document.getElementById(id);
  const first = (...ids) => ids.map(el).find(Boolean);
  const notify = message => { if (typeof toast === 'function') toast(message); };
  const uid = prefix => prefix + '-' + (window.crypto?.randomUUID?.() || Date.now().toString(36) + '-' + Math.random().toString(36).slice(2, 10));
  function publish() {
    if (typeof jj !== 'undefined' && object(jj)) jj.project = model;
    if (typeof state !== 'undefined' && object(state)) state.project = model;
  }
  function normalize(raw) {
    const next = object(raw) ? raw : {};
    if (!object(next.project)) next.project = {};
    for (const [key,value] of Object.entries({title:'',logline:'',story_environment:'',genre:[],drama_type:'',created_at:''})) {
      if (next.project[key] === undefined) next.project[key] = value;
    }
    const defaults = {
      settings:{art_style:'',panel_style:'',voice_mode:'',episode_count:0,episode_duration:0},
      comfyui:{enabled:false,server_url:'http://127.0.0.1:8188',mode:'optional',fallback:'prompts-only'},
      video_generation:{enabled:false,mode:'optional',fallback:'video-prompts-only',requires_prompt_approval:true,requires_source_image_approval:true},
      audio_generation:{enabled:false,mode:'optional',fallback:'audio-prompts-only',requires_prompt_approval:true},
      progress:{current_step:'project_setup',approval_required:true,pending_approval:[],approved_stages:[],locked_assets:[],selected_assets:[],completed_episodes:[],generated_assets:[],revision_notes:[]}
    };
    for (const [section,fields] of Object.entries(defaults)) {
      if (!object(next[section])) next[section] = {};
      for (const [key,value] of Object.entries(fields)) if (next[section][key] === undefined) next[section][key] = value;
    }
    if (!object(next.canvas)) next.canvas = {};
    if (!Array.isArray(next.canvas.nodes)) next.canvas.nodes = [];
    if (!Array.isArray(next.canvas.edges)) next.canvas.edges = [];
    if (!object(next.canvas.viewport)) next.canvas.viewport = {};
    const ids = new Set();
    next.canvas.nodes = next.canvas.nodes.map((value,index) => {
      const node = object(value) ? value : {content:text(value)};
      node.id = text(node.id) || uid('node');
      if (ids.has(node.id)) node.id = uid('node');
      ids.add(node.id);
      if (!node.type) node.type = 'text';
      if (node.title === undefined) node.title = TYPES[node.type] || '节点';
      node.x = finite(node.x, 48 + index % 4 * 280);
      node.y = finite(node.y, 48 + Math.floor(index / 4) * 210);
      if (node.status === undefined) node.status = 'draft';
      if (node.content === undefined) node.content = '';
      if (node.refs === undefined) node.refs = [];
      return node;
    });
    return next;
  }
  function setLine(message, failed = false) {
    const line = first('workspaceLine','workspaceStatus','projectLine');
    if (line) { line.textContent = message; line.classList.toggle('error', failed); }
  }
  function markDirty() {
    dirty = true;
    revision++;
    publish();
    setLine('有未保存的修改');
    clearTimeout(saveTimer);
    saveTimer = setTimeout(() => { void save(false); }, 700);
  }
  function save(interactive = true) {
    clearTimeout(saveTimer);
    saveTimer = null;
    if (!editable || !model) {
      if (interactive) notify('请先成功加载项目状态');
      return Promise.resolve(false);
    }
    const snapshot = JSON.parse(JSON.stringify(model)), version = revision;
    const task = saveQueue.then(async () => {
      try {
        setLine('正在保存项目…');
        const result = await invoke('jingju.tools.projectSet', {state:snapshot, projectId:currentProjectId});
        const listed = projects.find(project => project.id === currentProjectId);
        if (listed) listed.title = model.project.title || '未命名项目';
        else projects.push({id:currentProjectId, title:model.project.title || '未命名项目'});
        renderProjectSelect();
        if (version === revision) dirty = false;
        setLine(result?.warning || (dirty ? '有未保存的修改' : '项目已保存'), Boolean(result?.warning));
        if (interactive) notify(result?.warning || '项目已保存');
        return !dirty;
      } catch (error) {
        dirty = true;
        setLine('保存失败：' + (error.message || error), true);
        notify('项目保存失败，请重试');
        return false;
      }
    });
    saveQueue = task.then(() => undefined, () => undefined);
    return task;
  }
  async function load(force = false) {
    if (loading) return loading;
    if (loaded && !force) return model;
    loading = (async () => {
      try {
        if (force && dirty && !(await save(false))) return model;
        await saveQueue;
        setLine('正在读取项目…');
        await refreshProjects();
        const response = await invoke('jingju.tools.projectGet', {projectId:currentProjectId});
        const raw = object(response) && Object.prototype.hasOwnProperty.call(response,'state') ? response.state : response;
        if (!object(raw)) throw new Error('项目状态不是 JSON 对象');
        model = normalize(raw);
        zoom = Math.min(2, Math.max(0.2, finite(model.canvas.viewport.zoom, 1)));
        editable = loaded = true;
        dirty = false;
        publish();
        render();
        renderProjectSelect();
        setLine(response?.exists === false ? '新项目，编辑后自动保存' : '项目已加载');
        return model;
      } catch (error) {
        if (!model) { model = normalize({}); publish(); }
        render();
        setLine('项目读取失败：' + (error.message || error), true);
        notify('无法读取项目状态，可点击重新加载');
        return model;
      } finally { loading = null; }
    })();
    return loading;
  }
  function current() { return model?.canvas.nodes.find(node => node.id === selected); }
  function ensureEditable() {
    if (editable && model) return true;
    notify('请先加载项目，避免覆盖已有状态');
    return false;
  }
  function addNode(type) {
    if (!ensureEditable()) return;
    if (type === 'storyboard') type = 'shot';
    if (type === 'director-table') type = 'director';
    if (!Object.prototype.hasOwnProperty.call(TYPES,type)) type = 'text';
    const index = model.canvas.nodes.length;
    const node = {id:uid('node'),type,title:TYPES[type] + ' ' + (index + 1),x:48 + index % 4 * 280,y:48 + Math.floor(index / 4) * 210,status:'draft',content:'',refs:[]};
    model.canvas.nodes.push(node);
    selected = node.id;
    markDirty();
    render();
  }
  function renderSteps() {
    const list = first('workspaceSteps','projectSteps','stageSteps','stepList','stageStrip');
    if (!list || !model) return;
    const approved = Array.isArray(model.progress.approved_stages) ? model.progress.approved_stages : [];
    list.innerHTML = STEPS.map(([id,label], index) => `<button type="button" class="workspace-step${model.progress.current_step === id ? ' active' : ''}" data-workspace-step="${id}" aria-current="${model.progress.current_step === id ? 'step' : 'false'}"><span>${index + 1}</span>${label}${approved.includes(id) ? ' · 已确认' : ''}</button>`).join('');
  }
  function renderAssets() {
    const list = el('assetList');
    if (!list || !model) return;
    const items = assets();
    list.innerHTML = items.map(item => `<button type="button" class="asset-chip" data-asset-name="${escape(item.name)}"><strong>@${escape(item.name)}</strong><small>${escape(item.kind)} · ${escape(item.id)}</small></button>`).join('');
    const empty = el('assetEmpty');
    if (empty) empty.hidden = items.length > 0;
  }
  function contentPreview(node) { return text(node.content).slice(0, 180); }
  function renderCanvas() {
    const surface = el('canvasSurface');
    if (!surface || !model) return;
    surface.style.position = 'relative';
    surface.style.transformOrigin = '0 0';
    surface.style.transform = `scale(${zoom})`;
    const nodes = model.canvas.nodes;
    const width = Math.max(1400, ...nodes.map(n => n.x + 320));
    const height = Math.max(900, ...nodes.map(n => n.y + 260));
    surface.style.width = width + 'px';
    surface.style.height = height + 'px';
    surface.innerHTML = `<svg class="canvas-connections" data-workspace-edges aria-hidden="true" width="${width}" height="${height}" style="position:absolute;inset:0;pointer-events:none;overflow:visible"></svg>` + nodes.map(node => `<article class="canvas-node workspace-node${node.id === selected ? ' selected' : ''}${node.id === connectFrom ? ' connecting' : ''}" data-node-id="${escape(node.id)}" data-node-type="${escape(node.type)}" tabindex="0" aria-label="${escape(node.title)}" aria-selected="${node.id === selected}" style="position:absolute;left:${node.x}px;top:${node.y}px;width:248px;min-height:156px;box-sizing:border-box;border:2px solid ${node.id === selected ? 'var(--accent,#7860cf)' : 'var(--border,#d7d5de)'};border-radius:14px;background:var(--surface,#fff);color:var(--text,#242130);padding:12px;overflow-wrap:anywhere;box-shadow:0 6px 18px #0001"><header class="node-header" data-node-drag style="cursor:grab;touch-action:none;display:flex;justify-content:space-between;align-items:center;gap:8px"><strong>${escape(node.title)}</strong><span class="node-actions"><button type="button" class="node-connect" data-connect-node="${escape(node.id)}" aria-label="连接 ${escape(node.title)}" title="连接节点">连线</button><button type="button" class="node-delete" data-workspace-action="delete" data-delete-node-id="${escape(node.id)}" aria-label="删除节点 ${escape(node.title)}" title="删除节点">删除</button></span></header><div class="meta node-type">${escape(TYPES[node.type] || node.type)} · ${escape(STATUS[node.status] || node.status)}</div><p class="node-content" style="white-space:pre-wrap;max-height:100px;overflow:hidden">${escape(contentPreview(node) || '点击编辑内容，拖动标题移动节点')}</p><small class="meta node-ref-count">${Array.isArray(node.refs) ? node.refs.length : node.refs ? 1 : 0} 个引用</small></article>`).join('');
    if (!nodes.length) {
      surface.insertAdjacentHTML('beforeend', '<div class="canvas-empty empty" style="position:absolute;left:48px;top:48px;max-width:430px"><h3>从一个想法开始</h3><p>添加文本、角色或分镜，将素材连成你的故事。</p><div class="actions"><button type="button" data-add-node="text">添加文本</button><button type="button" data-add-node="character">创建角色</button><button type="button" data-add-node="shot">添加分镜</button></div></div>');
    }
    const empty = first('canvasEmpty','workspaceEmpty');
    if (empty) empty.hidden = nodes.length !== 0;
    drawEdges();
  }
  function drawEdges() {
    const surface = el('canvasSurface'), svg = surface?.querySelector('[data-workspace-edges]');
    if (!svg || !model) return;
    const elements = new Map(Array.from(surface.querySelectorAll('[data-node-id]')).map(item => [item.dataset.nodeId,item]));
    const nodes = new Map(model.canvas.nodes.map(node => [node.id,node]));
    svg.innerHTML = model.canvas.edges.map(edge => {
      if (!object(edge)) return '';
      const from = nodes.get(text(edge.from ?? edge.source)), to = nodes.get(text(edge.to ?? edge.target));
      if (!from || !to) return '';
      const a = elements.get(from.id), b = elements.get(to.id);
      const x1 = from.x + (a?.offsetWidth || 248), y1 = from.y + (a?.offsetHeight || 156) / 2;
      const x2 = to.x, y2 = to.y + (b?.offsetHeight || 156) / 2, bend = Math.max(60, Math.abs(x2 - x1) / 2);
      return `<path d="M ${x1} ${y1} C ${x1+bend} ${y1}, ${x2-bend} ${y2}, ${x2} ${y2}" fill="none" stroke="var(--accent,#7860cf)" stroke-width="2.5"/><circle cx="${x2}" cy="${y2}" r="4" fill="var(--accent,#7860cf)"/>`;
    }).join('');
  }
  function refsText(refs) { return Array.isArray(refs) && refs.every(ref => typeof ref === 'string') ? refs.join('\n') : text(refs); }
  function renderDirector(node) {
    const director = object(node.director) ? node.director : (node.director = {camera:'中景',light:'日光',weather:'晴',blocking:'角色站位与镜头方向'});
    const pane = el('directorPanel');
    if (!pane) return;
    pane.hidden = false;
    pane.innerHTML = `<h4>2D 导演预演</h4><p class="meta">这是站位与镜头预演记录，不是 3D 渲染。</p><div class="director-stage"><div class="director-camera">${escape(director.camera || '中景')}</div><button type="button" class="director-actor" style="${object(director.actorA) ? `left:${finite(director.actorA.left,30)}px;top:${finite(director.actorA.top,80)}px` : ''}">角色 A</button><button type="button" class="director-actor actor-b" style="${object(director.actorB) ? `left:${finite(director.actorB.left,150)}px;top:${finite(director.actorB.top,48)}px` : ''}">角色 B</button></div><label for="directorCamera">景别 / 机位</label><input id="directorCamera" data-director-field="camera" value="${escape(director.camera || '')}" placeholder="中景、俯拍、侧拍"><label for="directorLight">光照</label><input id="directorLight" data-director-field="light" value="${escape(director.light || '')}" placeholder="清晨侧光"><label for="directorWeather">天气</label><input id="directorWeather" data-director-field="weather" value="${escape(director.weather || '')}" placeholder="晴、雨、雾"><label for="directorBlocking">站位与动作</label><textarea id="directorBlocking" data-director-field="blocking" rows="4">${escape(director.blocking || '')}</textarea>`;
  }
  function sendNode(node) {
    const prompt = el('prompt');
    const kind = node.type === 'audio' ? 'audio' : node.type === 'image' ? 'image' : node.type === 'video' ? 'video' : 'story';
    if (typeof chooseService === 'function') chooseService(kind);
    if (prompt) {
      prompt.value = text(node.content || node.title);
      prompt.dispatchEvent?.(new window.Event('input', {bubbles:true}));
    }
    notify('节点内容已带入创作台，检查后再生成或发送');
  }
  function renderInspector() {
    const pane = el('inspector');
    if (!pane) return;
    const node = current();
    if (!node) {
      pane.innerHTML = '<div class="empty"><h3>节点检查器</h3><p>选择画布节点，编辑内容和素材引用。</p><button type="button" data-add-node="text">添加第一个文本</button></div>';
      return;
    }
    const statuses = {...STATUS};
    if (!statuses[node.status]) statuses[node.status] = node.status;
    pane.innerHTML = `<h3>${escape(TYPES[node.type] || node.type)}检查器</h3><label for="workspaceNodeTitle">标题</label><input id="workspaceNodeTitle" data-node-field="title" maxlength="500" value="${escape(node.title)}"><label for="workspaceNodeContent">内容</label><textarea id="workspaceNodeContent" data-node-field="content" rows="9" placeholder="输入内容，可使用 @ 引用素材">${escape(text(node.content))}</textarea><label for="workspaceNodeRefs">素材引用</label><textarea id="workspaceNodeRefs" data-node-field="refs" rows="4" placeholder="每行一个素材 ID / @名称 / 路径，或填写 JSON 数组">${escape(refsText(node.refs))}</textarea><label for="workspaceNodeStatus">状态</label><select id="workspaceNodeStatus" data-node-field="status">${Object.entries(statuses).map(([value,label]) => `<option value="${escape(value)}"${node.status === value ? ' selected' : ''}>${escape(label)}</option>`).join('')}</select>${node.type === 'director' ? '<div id="directorPanel"></div>' : ''}<div class="actions"><button type="button" class="primary" data-workspace-action="save">保存节点</button><button type="button" data-workspace-action="send">带入创作</button><button type="button" data-workspace-action="delete">删除节点</button><button type="button" data-connect-node="${escape(node.id)}">连接到其他节点</button></div><p class="meta">编辑与拖动会自动保存。引用素材不会自动提交生成任务。</p>`;
    if (node.type === 'director') renderDirector(node);
  }
  function updateNodeField(target) {
    const field = target?.dataset?.nodeField, node = current();
    if (!field || !node || !ensureEditable()) return;
    let value = target.value;
    if (field === 'refs') {
      if (value.trim().startsWith('[') || value.trim().startsWith('{')) {
        try { value = JSON.parse(value); } catch { target.setCustomValidity?.('引用 JSON 格式不正确'); target.reportValidity?.(); return; }
        if (!Array.isArray(value)) { target.setCustomValidity?.('引用 JSON 必须是数组'); target.reportValidity?.(); return; }
      } else value = value.split('\n').map(line => line.trim()).filter(Boolean);
    }
    target.setCustomValidity?.('');
    node[field] = value;
    markDirty();
    renderCanvas();
  }
  function assets() {
    if (!model) return [];
    const result = [], seen = new Set();
    for (const root of [model.project, model]) {
      for (const kind of ['assets','characters','scenes','shots']) {
        const source = root[kind];
        const entries = Array.isArray(source) ? source.map((item,index) => [String(index),item]) : object(source) ? Object.entries(source) : [];
        for (const [key,entry] of entries) {
          const item = object(entry) ? entry : {name:text(entry)};
          const name = text(item.name || item.title || item.label || item.id || key);
          if (!name) continue;
          const id = text(item.id || item.asset_id || key), unique = kind + ':' + id + ':' + name;
          if (seen.has(unique)) continue;
          seen.add(unique);
          result.push({id,name,kind});
        }
      }
    }
    return result;
  }
  function mentionBox() {
    const control = el('assetMention');
    if (!control) return null;
    if (!control.matches('input,textarea')) return control;
    let list = el('workspaceMentionResults');
    if (!list) {
      list = document.createElement('div');
      list.id = 'workspaceMentionResults';
      list.className = 'asset-mention-results';
      control.insertAdjacentElement('afterend',list);
    }
    return list;
  }
  function mentionQuery(target) {
    const before = target.value.slice(0, target.selectionStart ?? target.value.length);
    return before.match(/(?:^|\s)@([^@\n]*)$/);
  }
  function showMentions(query = '') {
    const box = mentionBox();
    if (!box) return;
    const matches = assets().filter(item => (item.name + ' ' + item.id).toLocaleLowerCase().includes(query.toLocaleLowerCase())).slice(0,30);
    box.hidden = false;
    box.setAttribute('aria-label','可引用的项目素材');
    box.innerHTML = matches.length ? matches.map(item => `<button type="button" data-mention-name="${escape(item.name)}" data-mention-id="${escape(item.id)}">@${escape(item.name)} <small>${escape(item.kind)} · ${escape(item.id)}</small></button>`).join('') : '<p class="meta">没有匹配的项目素材</p>';
  }
  function hideMentions() { const box = mentionBox(); if (box) box.hidden = true; }
  function insertMention(name) {
    const target = mentionTarget?.isConnected ? mentionTarget : el('workspaceNodeContent');
    if (!target || !current()) return;
    const cursor = target.selectionStart ?? target.value.length, match = mentionQuery(target);
    const start = match ? cursor - match[1].length - 1 : cursor;
    const addition = '@' + name + ' ';
    target.value = target.value.slice(0,start) + addition + target.value.slice(cursor);
    target.focus();
    target.setSelectionRange?.(start + addition.length,start + addition.length);
    updateNodeField(target);
    hideMentions();
  }
  function selectNode(id) {
    if (!model?.canvas.nodes.some(node => node.id === id)) return;
    selected = id;
    if (connecting) {
      if (!connectFrom) { connectFrom = id; notify('再选择一个节点完成连线'); }
      else if (connectFrom !== id) {
        const duplicate = model.canvas.edges.some(edge => object(edge) && text(edge.from ?? edge.source) === connectFrom && text(edge.to ?? edge.target) === id);
        if (!duplicate) { model.canvas.edges.push({id:uid('edge'),from:connectFrom,to:id}); markDirty(); }
        connecting = false;
        connectFrom = '';
      }
    }
    renderCanvas();
    renderInspector();
    updateControls();
  }
  function startConnect(id = '') {
    if (!ensureEditable()) return;
    connecting = !connecting || !!id;
    connectFrom = connecting ? id || selected : '';
    renderCanvas();
    updateControls();
    notify(connecting ? connectFrom ? '请选择另一个节点完成连线' : '依次选择两个节点' : '已退出连线模式');
  }
  function viewport() { return first('canvasViewport','canvasWrap') || el('canvasSurface')?.parentElement; }
  function updateControls() {
    for (const id of ['canvasZoom','zoomRange']) {
      const control = el(id);
      if (control) control.value = String(Number(control.max) > 3 ? Math.round(zoom * 100) : zoom);
    }
    const label = first('zoomLabel','canvasZoomLabel');
    if (label) label.textContent = Math.round(zoom * 100) + '%';
    for (const id of ['connectNodes','connectMode','canvasConnect']) {
      const control = el(id);
      if (control) { control.setAttribute('aria-pressed',String(connecting)); control.classList.toggle('active',connecting); }
    }
    const hint = el('canvasHint');
    if (hint) hint.textContent = connecting ? '依次点击两个节点完成连线；按 Esc 取消' : '拖动节点标题移动，点击节点编辑';
    const title = first('projectTitle','workspaceTitle');
    if (title && model) {
      if (title.matches('input,textarea')) { if (document.activeElement !== title) title.value = text(model.project.title); }
      else title.textContent = model.project.title || '未命名项目';
    }
  }
  function setZoom(value, persist = true) {
    const view = viewport(), old = zoom;
    zoom = Math.max(0.2,Math.min(2,finite(value,1)));
    if (model) model.canvas.viewport.zoom = zoom;
    const surface = el('canvasSurface');
    if (surface) surface.style.transform = `scale(${zoom})`;
    if (view) {
      view.scrollLeft = (view.scrollLeft + view.clientWidth / 2) / old * zoom - view.clientWidth / 2;
      view.scrollTop = (view.scrollTop + view.clientHeight / 2) / old * zoom - view.clientHeight / 2;
    }
    updateControls();
    if (persist && editable) markDirty();
  }
  function fitCanvas() {
    const view = viewport(), nodes = model?.canvas.nodes;
    if (!view || !nodes?.length) { setZoom(1); return; }
    const left = Math.min(...nodes.map(node => node.x)), top = Math.min(...nodes.map(node => node.y));
    const width = Math.max(...nodes.map(node => node.x + 248)) - left + 96;
    const height = Math.max(...nodes.map(node => node.y + 210)) - top + 96;
    setZoom(Math.min((view.clientWidth || 900) / width,(view.clientHeight || 600) / height,1.5));
    view.scrollLeft = Math.max(0,(left - 48) * zoom);
    view.scrollTop = Math.max(0,(top - 48) * zoom);
  }
  function startDirectorDrag(event) {
    const actor = event.target.closest?.('.director-actor');
    if (!actor || !editable || !current() || current().type !== 'director') return false;
    const stage = actor.parentElement;
    if (!stage) return false;
    event.preventDefault();
    const rect = stage.getBoundingClientRect();
    const id = actor.classList.contains('actor-b') ? 'actorB' : 'actorA';
    drag = {director:true, actor, stage, id, offsetX:event.clientX - (rect.left + actor.offsetLeft), offsetY:event.clientY - (rect.top + actor.offsetTop), moved:false};
    return true;
  }
  function moveDirectorDrag(event) {
    if (!drag?.director) return false;
    const rect = drag.stage.getBoundingClientRect();
    const left = Math.max(4, Math.min(rect.width - drag.actor.offsetWidth - 4, event.clientX - rect.left - drag.offsetX));
    const top = Math.max(4, Math.min(rect.height - drag.actor.offsetHeight - 4, event.clientY - rect.top - drag.offsetY));
    drag.actor.style.left = left + 'px';
    drag.actor.style.top = top + 'px';
    drag.moved = true;
    return true;
  }
  function startDrag(event) {
    if (startDirectorDrag(event)) return;
    if (drag || connecting || !editable || event.button !== undefined && event.button !== 0) return;
    if (event.target.closest('button,input,textarea,select,a')) return;
    const item = event.target.closest('[data-node-id]');
    if (!item || !el('canvasSurface')?.contains(item)) return;
    const node = model.canvas.nodes.find(candidate => candidate.id === item.dataset.nodeId);
    if (!node) return;
    event.preventDefault();
    selected = node.id;
    const surface = el('canvasSurface');
    for (const card of surface.querySelectorAll('[data-node-id]')) {
      const active = card === item;
      card.classList.toggle('selected',active);
      card.setAttribute('aria-selected',String(active));
      card.style.borderColor = active ? 'var(--accent,#7860cf)' : 'var(--border,#d7d5de)';
    }
    renderInspector();
    hideMentions();
    drag = {node,item,startX:event.clientX,startY:event.clientY,x:node.x,y:node.y,pointerId:event.pointerId,moved:false};
    try { if (event.pointerId !== undefined) item.setPointerCapture?.(event.pointerId); } catch (error) { if (error.name !== 'NotFoundError') setLine('使用鼠标拖动画布'); }
  }
  function moveDrag(event) {
    if (moveDirectorDrag(event)) return;
    if (!drag || drag.pointerId !== undefined && event.pointerId !== undefined && drag.pointerId !== event.pointerId) return;
    event.preventDefault();
    const dx = (event.clientX - drag.startX) / zoom, dy = (event.clientY - drag.startY) / zoom;
    drag.node.x = Math.max(0,Math.round(drag.x + dx));
    drag.node.y = Math.max(0,Math.round(drag.y + dy));
    drag.item.style.left = drag.node.x + 'px';
    drag.item.style.top = drag.node.y + 'px';
    drag.moved = drag.moved || Math.abs(dx) + Math.abs(dy) > 2;
    drawEdges();
  }
  function endDrag(event) {
    if (drag?.director) {
      const node = current();
      if (node && drag.moved) {
        node.director = object(node.director) ? node.director : {};
        node.director[drag.id] = {left:drag.actor.offsetLeft, top:drag.actor.offsetTop};
        markDirty();
      }
      drag = null;
      return;
    }
    if (!drag || drag.pointerId !== undefined && event.pointerId !== undefined && event.pointerId !== drag.pointerId) return;
    const moved = drag.moved;
    drag = null;
    if (moved) { markDirty(); renderCanvas(); }
  }
  function render() {
    if (!model) return;
    renderSteps();
    renderAssets();
    renderCanvas();
    renderInspector();
    updateControls();
  }
  function bind(element, type, handler) {
    if (!element) return;
    let events = bound.get(element);
    if (!events) { events = new Set(); bound.set(element,events); }
    if (events.has(type)) return;
    element.addEventListener(type,handler);
    events.add(type);
  }
  async function refreshProjects() {
    try {
      const response = await invoke('jingju.tools.projectList');
      projects = Array.isArray(response?.projects) ? response.projects : [{id:'default',title:'默认项目'}];
      renderProjectSelect();
    } catch (error) { setLine('读取项目列表失败：' + (error.message || error), true); }
  }
  function renderProjectSelect() {
    const select = el('projectSelect');
    if (!select) return;
    select.innerHTML = projects.map(project => `<option value="${escape(project.id)}">${escape(project.title || '未命名项目')}</option>`).join('');
    select.value = projects.some(project => project.id === currentProjectId) ? currentProjectId : 'default';
  }
  async function switchProject(id) {
    if (dirty && !(await save(false))) {
      renderProjectSelect();
      return;
    }
    currentProjectId = id || 'default';
    loaded = editable = false;
    model = null;
    selected = '';
    await load(true);
  }
  function seed() {
    if (!ensureEditable()) return;
    if (model.canvas.nodes.length) return notify('当前项目已有节点');
    addNode('text');
    const firstNode = current();
    if (firstNode) { firstNode.title = '项目故事'; firstNode.content = '在这里写一句话故事、核心冲突和读者期待。'; }
    addNode('character');
    addNode('scene');
    addNode('shot');
    markDirty();
    render();
  }
  async function createProject() {
    if (!ensureEditable()) return;
    if (dirty && !(await save(false))) return;
    currentProjectId = 'p-' + (window.crypto?.randomUUID?.() || Date.now().toString(36) + Math.random().toString(36).slice(2,8));
    model = normalize({
      project:{title:'', logline:'', genre:[], created_at:new Date().toISOString()},
      assets:[],
      canvas:{nodes:[],edges:[],viewport:{zoom:1}}
    });
    zoom = 1;
    selected = '';
    connecting = false;
    connectFrom = '';
    dirty = false;
    publish();
    markDirty();
    render();
    renderProjectSelect();
    void save(false);
  }
  function addAsset() {
    if (!ensureEditable()) return;
    const name = window.prompt('请输入资产名称（例如：林舟、旧车站、SH01）');
    if (!name || !name.trim()) return;
    model.assets = Array.isArray(model.assets) ? model.assets : [];
    model.assets.push({id:uid('asset'),name:name.trim(),kind:'custom',status:'draft'});
    markDirty();
    render();
  }
  function action(name, target) {
    switch (name) {
      case 'add': addNode(target?.dataset.nodeType || el('nodeType')?.value || 'text'); break;
      case 'save': void save(true); break;
      case 'reload': void load(true); break;
      case 'zoom-in': setZoom(zoom + 0.1); break;
      case 'zoom-out': setZoom(zoom - 0.1); break;
      case 'fit': fitCanvas(); break;
      case 'connect': startConnect(); break;
      case 'create': if (typeof navigate === 'function') navigate('create'); break;
      case 'seed': seed(); break;
      case 'new-project': void createProject(); break;
      case 'asset': addAsset(); break;
      case 'send': if (current()) sendNode(current()); break;
      case 'delete': {
        if (!ensureEditable()) break;
        const id = target?.dataset?.deleteNodeId || target?.dataset?.nodeId || selected;
        const node = model.canvas.nodes.find(item => item.id === id);
        if (!node || !window.confirm('删除节点“' + node.title + '”及其连线？')) break;
        model.canvas.nodes = model.canvas.nodes.filter(item => item.id !== id);
        model.canvas.edges = model.canvas.edges.filter(edge => text(edge?.from ?? edge?.source) !== id && text(edge?.to ?? edge?.target) !== id);
        if (selected === id) selected = '';
        markDirty();
        render();
        break;
      }
    }
  }
  function bindControls() {
    bind(el('projectSelect'),'change',event => { void switchProject(event.currentTarget.value); });
    const buttons = {saveProject:'save',projectSave:'save',workspaceSave:'save',reloadProject:'reload',workspaceReload:'reload',zoomIn:'zoom-in',canvasZoomIn:'zoom-in',zoomOut:'zoom-out',canvasZoomOut:'zoom-out',fitCanvas:'fit',canvasFit:'fit',connectNodes:'connect',connectMode:'connect',canvasConnect:'connect',addNode:'add',seedProject:'seed',newProject:'new-project',addAsset:'asset'};
    for (const [id,name] of Object.entries(buttons)) bind(el(id),'click',event => {
      if (!event.currentTarget.matches('[data-workspace-action],[data-add-node]')) action(name,event.currentTarget);
    });
    for (const type of Object.keys(TYPES)) {
      const title = type[0].toUpperCase() + type.slice(1);
      for (const id of ['add'+title+'Node','add'+title,'addNode'+title,'add-'+type]) bind(el(id),'click',event => {
        if (!event.currentTarget.matches('[data-workspace-action],[data-add-node]')) addNode(type);
      });
    }
    for (const id of ['canvasZoom','zoomRange']) bind(el(id),'input',event => {
      const control = event.currentTarget;
      setZoom(finite(control.value,1) / (Number(control.max) > 3 ? 100 : 1));
    });
    const surface = el('canvasSurface');
    bind(surface,window.PointerEvent ? 'pointerdown' : 'mousedown',startDrag);
    bind(document,window.PointerEvent ? 'pointerdown' : 'mousedown',event => { startDirectorDrag(event); });
    bind(document,window.PointerEvent ? 'pointermove' : 'mousemove',moveDrag);
    bind(document,window.PointerEvent ? 'pointerup' : 'mouseup',endDrag);
    if (window.PointerEvent) bind(document,'pointercancel',endDrag);
    bind(window,'blur',() => { if (drag) endDrag({}); });
    bind(document,'click',event => {
      const target = event.target.closest?.('[data-add-node],[data-workspace-action],[data-workspace-step],[data-connect-node],[data-mention-name],[data-asset-name],[data-node-id]');
      if (!target) {
        if (event.target === el('canvasSurface') && !connecting) { selected = ''; render(); }
        return;
      }
      if (target.hasAttribute('data-add-node')) return addNode(target.dataset.addNode);
      if (target.hasAttribute('data-workspace-action')) return action(target.dataset.workspaceAction,target);
      if (target.hasAttribute('data-asset-name')) {
        if (!current()) addNode('text');
        mentionTarget = el('workspaceNodeContent');
        insertMention(target.dataset.assetName);
        return;
      }
      if (target.hasAttribute('data-workspace-step')) {
        if (!ensureEditable()) return;
        model.progress.current_step = target.dataset.workspaceStep;
        markDirty();
        renderSteps();
        return;
      }
      if (target.hasAttribute('data-connect-node')) return startConnect(target.dataset.connectNode);
      if (target.hasAttribute('data-mention-name')) return insertMention(target.dataset.mentionName);
      if (el('canvasSurface')?.contains(target)) selectNode(target.dataset.nodeId);
    });
    bind(document,'input',event => {
      const target = event.target;
      if (target.matches?.('#inspector [data-node-field]')) {
        updateNodeField(target);
        if (target.dataset.nodeField === 'content') {
          mentionTarget = target;
          const match = mentionQuery(target);
          if (match) showMentions(match[1]); else hideMentions();
        }
      } else if (target.matches?.('[data-director-field]')) {
        const node = current();
        if (node?.type === 'director' && ensureEditable()) { node.director = object(node.director) ? node.director : {}; node.director[target.dataset.directorField] = target.value; markDirty(); renderCanvas(); }
      } else if (target.id === 'assetMention' && target.matches('input,textarea')) showMentions(target.value.replace(/^@/,''));
      else if (['projectTitle','workspaceTitle'].includes(target.id) && target.matches('input,textarea') && ensureEditable()) {
        model.project.title = target.value;
        markDirty();
      }
    });
    bind(document,'change',event => {
      if (event.target.matches?.('#inspector select[data-node-field]')) updateNodeField(event.target);
    });
    bind(document,'keydown',event => {
      if (event.key === 'Escape') { connecting = false; connectFrom = ''; hideMentions(); renderCanvas(); updateControls(); }
      if ((event.key === 'Enter' || event.key === ' ') && event.target.matches?.('[data-node-id]')) {
        event.preventDefault();
        selectNode(event.target.dataset.nodeId);
      }
    });
    bind(document,'focusin',event => { if (event.target.id === 'workspaceNodeContent') mentionTarget = event.target; });
    bind(window,'resize',drawEdges);
    bind(window,'beforeunload',event => { if (dirty) { event.preventDefault(); event.returnValue = ''; } });
  }
  window.renderWorkspace = function renderWorkspace() {
    bindControls();
    if (model) render();
    return load();
  };
})();
