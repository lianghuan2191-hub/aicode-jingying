(function (root, factory) {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  else root.JingyingProduction = api;
})(typeof globalThis !== 'undefined' ? globalThis : this, function () {
  'use strict';

  function countDone(shots) {
    return shots.reduce((count, shot) => count + Number(shot.image === 'done') + Number(shot.video === 'done'), 0);
  }

  function createProductionJob(pack, title, selection, idFactory, now = Date.now(), episodeId = '') {
    const mediaSelection = typeof selection === 'string' ? { image: { profileId: selection }, video: { profileId: selection } } : JSON.parse(JSON.stringify(selection));
    const shots = pack.shots.map(shot => ({
      shotNo: shot.shotNo,
      image: shot.imageAsset ? 'done' : 'pending',
      video: shot.videoAsset && shot.videoAsset.status !== 'failed' ? 'done' : 'pending',
      referenceAssetIds: Array.isArray(shot.referenceAssetIds) ? shot.referenceAssetIds.slice() : [],
      referenceImages: Array.isArray(shot.referenceSnapshot) && shot.referenceSnapshot.length ? shot.referenceSnapshot.filter(value => /^https?:\/\//i.test(String(value))).slice(0, 4) : Array.isArray(shot.referenceImages) ? shot.referenceImages.filter(value => /^https?:\/\//i.test(String(value))).slice(0, 4) : [],
      attempts: 0, error: ''
    }));
    return {
      id: idFactory('production'),
      title: `${title} / ${pack.episodeTitle || '第一集'}`,
      status: 'running',
      profileId: mediaSelection.video.profileId,
      episodeId,
      mediaSelection,
      visualBible: pack.visualBible && typeof pack.visualBible === 'object' ? JSON.parse(JSON.stringify(pack.visualBible)) : null,
      startedAt: now,
      completed: countDone(shots),
      total: shots.length * 2,
      message: '准备逐镜生成图片并创建视频任务。',
      shots
    };
  }

  function resumeProductionJob(job) {
    const next = JSON.parse(JSON.stringify(job));
    next.status = 'running';
    next.completed = countDone(next.shots);
    for (const shot of next.shots) {
      if (shot.image === 'failed' || shot.image === 'running') shot.image = 'pending';
      if (shot.video === 'failed' || shot.video === 'running') shot.video = 'pending';
      shot.error = '';
    }
    return next;
  }

  function markProductionStep(job, shotIndex, kind, status, error = '') {
    const next = JSON.parse(JSON.stringify(job));
    const shot = next.shots[shotIndex];
    if (!shot || !['image', 'video'].includes(kind) || !['running', 'done', 'failed', 'pending'].includes(status)) throw new Error('invalid production step');
    shot[kind] = status;
    shot.error = error;
    next.completed = countDone(next.shots);
    if (status === 'failed') {
      next.status = 'paused';
      next.message = `镜头 ${shot.shotNo} ${kind === 'image' ? '图片' : '视频任务'}失败：${error}`;
    }
    return next;
  }

  function productionPercent(job) {
    const done = Array.isArray(job?.shots) ? countDone(job.shots) : Number(job?.completed) || 0;
    return Math.min(100, Math.round(done / Math.max(1, Number(job?.total) || 1) * 100));
  }

  return { createProductionJob, resumeProductionJob, markProductionStep, productionPercent };
});
