const pollingTasks = new Set();

function taskState(t) {
  switch (t.status) {
    case 'SUCCESS': return ['done', '已完成'];
    case 'completed':
      if (t.save !== false && (t.media_complete === false || (t.save === true && !t.media_complete && !t.files?.length))) {
        return ['issue', '下载未完成', '重试下载'];
      }
      return ['done', '已完成'];
    case 'abandoned': return ['closed', '已放弃'];
    case 'submitting': return ['busy', '提交中'];
    case 'pending':
    case 'PROCESSING': return ['busy', '进行中', '查询进度'];
    case 'DOWNLOADING': return ['busy', '下载中', '查询进度'];
    case 'POLL_ERROR': return ['issue', '查询失败', '重试查询'];
    case 'DOWNLOAD_ERROR': return ['issue', '下载失败', '重试下载'];
    case 'FAIL':
    case 'failed': return ['issue', '生成失败'];
    case 'submission_unknown': return ['issue', '提交结果未知'];
    case 'result_unavailable': return ['issue', '未获取到结果'];
    case 'RECORD_ERROR': return ['issue', '本地保存失败'];
    default: return ['issue', t.status || '状态未知'];
  }
}

function taskEntry(t, custom) {
  const id = custom ? t.id : t.taskId;
  const platform = custom ? 'custom' : t.platform;
  const [group, label, action] = taskState(t);
  const kind = t.kind === 'image' ? '图片' : t.kind === 'audio' ? '音频' : t.kind === 'comfy' ? 'ComfyUI' : '视频';
  const service = custom ? jj.config?.[t.kind]?.profiles?.find(p => p.id === t.profile_id)?.name || t.profile_id
    : state.platforms.find(p => p.id === platform)?.name || platform;
  const title = [kind, custom && '自定义', service].filter(Boolean).join(' · ');
  const shot = [t.episode_id && '集 ' + t.episode_id, t.scene_id && '场 ' + t.scene_id, t.shot_id && '镜 ' + t.shot_id].filter(Boolean).join(' · ');
  const prompt = String(t.prompt || t.prompt_preview || '');
  const files = t.files?.length ? t.files : t.path ? [t.path] : [];
  const time = new Date(t.updatedAt || t.updated_at || t.createdAt || t.created_at || 0).getTime() || 0;
  return {t, id, platform, group, label, action, title, shot, prompt, files, time, custom};
}

function taskCard({t, id, platform, group, label, action, title, shot, prompt, files, time, custom}) {
  const busy = pollingTasks.has(platform + ':' + id);
  const info = [t.model, t.mode && '模式：' + t.mode, t.progress != null && '进度：' + t.progress,
    time && new Date(time).toLocaleString()].filter(Boolean).join(' · ');
  const reason = !custom && group === 'issue' ? taskMessage(t) : t.error || t.message;
  const message = [reason, t.status === 'submission_unknown' && '请先在服务商控制台核实，不要重复提交。',
    ...(t.warnings || [])].filter(Boolean).join('\n');
  const poll = action && id && platform ? `<button class="primary" data-act="pollTask" data-platform="${esc(platform)}" data-task-id="${esc(id)}"${busy ? ' disabled' : ''}>${busy ? '查询中…' : action}</button>` : '';
  return `<article class="task">
    <div class="row spread"><strong>${esc(title)}</strong><span class="tag ${group}">${esc(label)}</span></div>
    ${shot ? `<div class="meta">${esc(shot)}</div>` : ''}
    ${prompt ? `<p class="excerpt">${esc(prompt.slice(0, 120))}${prompt.length > 120 ? '…' : ''}</p>` : ''}
    ${info ? `<div class="meta">${esc(info)}</div>` : ''}
    <div class="meta">任务 ID：${esc(id || '未返回')}</div>
    ${custom && t.task_id ? `<div class="meta">上游任务 ID：${esc(t.task_id)}</div>` : ''}
    ${message ? `<div class="message">${esc(message)}</div>` : ''}
    ${files.map(path => `<div class="file"><span class="meta">${esc(path)}</span><button class="plain" data-act="copyPath" data-path="${esc(path)}">复制本地路径</button></div>`).join('')}
    <div class="actions">${poll}${id ? `<button data-act="copyTaskId" data-task-id="${esc(id)}">复制任务 ID</button>` : ''}</div>
  </article>`;
}

function renderTasks() {
  const all = [...(state.tasks || []).map(t => taskEntry(t, false)),
    ...(jj.tasks || jj.history || []).map(t => taskEntry(t, true))].sort((a, b) => b.time - a.time);
  const query = $('taskSearch').value.trim().toLowerCase();
  const filter = $('taskFilter').value;
  const matches = all.filter(({t, group, id, title, shot, prompt, label, files}) => {
    if (filter !== 'all' && group !== filter) return false;
    return !query || [id, t.task_id, title, t.platform, t.model, shot, prompt, t.mode, label, ...files].join(' ').toLowerCase().includes(query);
  });
  const busy = all.filter(item => item.group === 'busy').length;
  const issues = all.filter(item => item.group === 'issue').length;
  $('recent').hidden = !all.length;
  $('recentLabel').textContent = all.length ? `最近任务 ${all.length} · 进行中 ${busy} · 需处理 ${issues}` : '';
  $('taskCount').textContent = `${query || filter !== 'all' ? `匹配 ${matches.length} 条 · ` : ''}共 ${all.length} 条`;
  $('tasks').innerHTML = matches.map(taskCard).join('') || (all.length
    ? '<div class="empty">没有匹配的任务<button data-act="clearTaskFilter">清除筛选</button></div>'
    : '<div class="empty">暂无任务，提交创作后可在这里查看进度和结果。</div>');
}

document.getElementById('taskSearch').addEventListener('input', renderTasks);
document.getElementById('taskFilter').addEventListener('change', renderTasks);
document.addEventListener('click', async event => {
  const button = event.target.closest('button');
  if (!button || button.disabled) return;
  const action = button.getAttribute('data-act');
  if (action === 'clearTaskFilter') {
    $('taskSearch').value = '';
    $('taskFilter').value = 'all';
    renderTasks();
    return;
  }
  const taskId = button.getAttribute('data-task-id');
  if (action === 'copyPath' || action === 'copyTaskId') {
    try {
      await window.aicode.clipboard.write(action === 'copyPath' ? button.getAttribute('data-path') : taskId);
      toast(action === 'copyPath' ? '已复制本地路径' : '已复制任务 ID');
    } catch (e) { toast('复制失败：' + (e.message || e)); }
    return;
  }
  if (action !== 'pollTask') return;
  const platform = button.getAttribute('data-platform');
  const key = platform + ':' + taskId;
  if (!taskId || !platform || pollingTasks.has(key)) return;
  pollingTasks.add(key);
  button.disabled = true;
  button.textContent = '查询中…';
  $('taskLine').textContent = `正在查询任务 ${taskId}…`;
  let message;
  try {
    if (platform === 'custom') {
      const result = await invoke('jingju.tools.taskStatus', {id: taskId, wait_seconds: 0});
      message = [taskState(result)[1], result.error || result.message].filter(Boolean).join('：');
    } else {
      message = taskMessage(await invoke('ui.poll', {platform, taskId, waitSeconds: 0}));
    }
    await load();
  } catch (e) {
    message = '查询失败，可重试：' + (e.message || e);
  } finally {
    pollingTasks.delete(key);
    renderTasks();
  }
  $('taskLine').textContent = `${taskId}：${message}`;
  toast(message);
});
