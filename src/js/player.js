/**
 * Player - 音频播放控制器
 * 负责：播放/暂停、切歌、进度、音量、播放模式、行为埋点
 */
const Player = (() => {
  const audio = document.getElementById('audio');
  let queue = [];        // 播放队列 [{song, url}]
  let current = 0;
  let mode = 'loop';     // loop | single | shuffle | smart
  let onUpdate = () => {};
  let onSongChange = () => {};
  let playStartTime = 0;
  let countedComplete = false;
  let skipTriggeredByUser = false;
  let loadFailCount = 0;   // 连续加载失败次数（防止死循环）
  let loadToken = 0;       // 区分每次加载，避免上一首的错误事件误触发
  let lastPosition = 0;    // 最近播放进度（用于退出后恢复）
  let pendingSeek = 0;     // 启动恢复时待跳转的进度
  let extender = null;     // 队列快耗尽时的自动续播回调（QQ 音乐式：放完自动接新歌）
  let extending = false;   // 防止并发扩展
  let autoSkipOnNoSource = false; // 推荐/漫游播放时遇暂无音源自动跳下一首
  let onNoSourceCb = null; // 通知上层记录不可播歌曲（避免推荐重复推）
  let prefetchTimer = null;

  audio.volume = 0.7;

  /** 预取下一首播放链接：当前歌曲稳定播放 2.5s 后静默预热，切歌秒播 */
  function schedulePrefetchNext() {
    clearTimeout(prefetchTimer);
    if (!queue.length || mode === 'single') return;
    const nextIdx = mode === 'shuffle' ? -1 : (current + 1) % queue.length;
    if (nextIdx < 0 || nextIdx === current) return;
    const nextItem = queue[nextIdx];
    if (!nextItem || !nextItem.song || nextItem.url || nextItem._prefetching) return;
    prefetchTimer = setTimeout(() => {
      if (!queue[nextIdx] || queue[nextIdx] !== nextItem || nextItem.url || nextItem._prefetching) return;
      nextItem._prefetching = true;
      // 同步预热下一首封面图片，切歌时封面零闪烁秒出
      if (nextItem.song.cover) {
        try { const preImg = new Image(); preImg.src = nextItem.song.cover; } catch (e) {}
      }
      Promise.resolve(MusicAPI.getSongUrl(nextItem.song.id, nextItem.song))
        .then(u => { if (u && queue.includes(nextItem)) nextItem.url = u; })
        .catch(() => {})
        .finally(() => { nextItem._prefetching = false; });
    }, 2500);
  }
  function setAutoSkipNoSource(on) { autoSkipOnNoSource = !!on; }
  function setOnNoSource(fn) { onNoSourceCb = typeof fn === 'function' ? fn : null; }

  /** 队列只剩最后 3 首时触发一次扩展（异步、去重防抖） */
  function maybeExtend() {
    if (!extender || extending || !queue.length) return;
    if (current < queue.length - 3) return;
    extending = true;
    Promise.resolve()
      .then(() => extender(queue.map(q => q.song)))
      .catch(() => {})
      .finally(() => { extending = false; });
  }
  function setExtender(fn) { extender = typeof fn === 'function' ? fn : null; }

  function fmtTime(sec) {
    if (!isFinite(sec) || sec < 0) sec = 0;
    const m = Math.floor(sec / 60), s = Math.floor(sec % 60);
    return `${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}`;
  }

  function currentSong() { return queue[current] ? queue[current].song : null; }

  function setQueue(songs, startIndex = 0, urls = null) {
    queue = songs.map((song, i) => ({ song, url: urls ? urls[song.id] : null }));
    current = Math.max(0, Math.min(startIndex, queue.length - 1));
    loadCurrent();
    onUpdate({});
  }

  function addToQueue(songs) {
    songs.forEach(s => {
      if (!queue.some(q => String(q.song.id) === String(s.id))) queue.push({ song: s, url: null });
    });
    onUpdate({});
  }

  async function loadCurrent(autoPlay = true) {
    const item = queue[current];
    if (!item) return;
    maybeExtend();
    const token = ++loadToken;
    countedComplete = false;
    skipTriggeredByUser = false;
    lastPosition = 0;
    // 立即停掉上一首，避免取新链接期间继续播旧歌；通知 UI 进入加载状态
    audio.pause();
    onUpdate({ playing: false, loading: true });
    onSongChange(item.song, current);

    // 记录播放行为
    Store.recordEvent('play', item.song, { from: 'player' });

    // 获取播放链接
    if (!item.url) {
      try { item.url = await MusicAPI.getSongUrl(item.song.id, item.song); }
      catch (e) { item.url = null; }
    }
    if (token !== loadToken) return; // 用户已切歌，丢弃这次过期结果

    // 与洛雪行为一致：没有音源就提示，不替换歌曲、不自动切歌
    if (!item.url) {
      showNoSource(MusicAPI.getLastFailReason && MusicAPI.getLastFailReason());
      return;
    }

    clearTimeout(audio._validityTimer);
    if (audio._errorHandler) audio.removeEventListener('error', audio._errorHandler);
    const url = item.url;
    audio._errorHandler = () => {
      if (token !== loadToken || audio.currentSrc !== url) return;
      handleLoadFailure(url);
    };
    audio.addEventListener('error', audio._errorHandler);
    onUpdate({ loading: false });
    audio.src = url;
    audio.load();
    // 启动恢复：跳回上次听到的位置
    if (pendingSeek > 0) {
      const ps = pendingSeek;
      pendingSeek = 0;
      audio.addEventListener('loadedmetadata', () => {
        try { if (isFinite(audio.duration) && ps < audio.duration - 2) audio.currentTime = ps; } catch (e) {}
      }, { once: true });
    }
    if (autoPlay) {
      try { await audio.play(); } catch (e) { /* 自动播放被阻止 */ }
    }
    playStartTime = Date.now();
    // 无效在线链接检测：8秒后仍无有效时长且暂停，则提示暂无音源
    if (item.song && item.song.online && !item.song.demo) {
      audio._validityTimer = setTimeout(() => {
        if (token !== loadToken) return;
        if (audio.paused && (!audio.duration || audio.duration < 0.1)) handleLoadFailure(url);
      }, 8000);
    }
  }

  function play() {
    if (!queue.length) return;
    if (!audio.src) { loadCurrent(true); return; }
    audio.play().catch(() => {});
  }

  function pause() { audio.pause(); }

  function toggle() {
    if (audio.paused) play(); else pause();
  }

  function next(userTriggered = true) {
    if (!queue.length) return;
    if (userTriggered) {
      const dur = audio.duration || 0;
      const played = audio.currentTime || 0;
      if (dur > 0 && played < dur * 0.75) {
        Store.recordEvent('skip', currentSong(), { playedSec: played, duration: dur });
      }
    }
    if (mode === 'single' && userTriggered) {
      audio.currentTime = 0; audio.play(); return;
    }
    if (mode === 'shuffle') {
      current = Math.floor(Math.random() * queue.length);
    } else {
      current = (current + 1) % queue.length;
    }
    loadCurrent(true);
  }

  function prev() {
    if (!queue.length) return;
    if (audio.currentTime > 3) { audio.currentTime = 0; return; }
    current = (current - 1 + queue.length) % queue.length;
    loadCurrent(true);
  }

  function playAt(index) {
    if (index < 0 || index >= queue.length) return;
    if (index === current) { toggle(); return; }
    current = index;
    loadCurrent(true);
  }

  function seek(percent) {
    if (audio.duration) audio.currentTime = (percent / 100) * audio.duration;
  }

  function setVolume(v) { audio.volume = v / 100; }
  function setMode(m) { mode = m; return mode; }
  function getMode() { return mode; }
  function getQueue() { return queue; }
  function getCurrentIndex() { return current; }
  function getAudio() { return audio; }

  /** 启动恢复：不取链接不自动播放，只把队列/当前歌/模式/进度摆好，UI 立即显示上次听的歌曲 */
  function restore(songs, index, position, m) {
    if (!Array.isArray(songs) || !songs.length) return;
    queue = songs.filter(Boolean).map(s => ({ song: s, url: null }));
    if (!queue.length) return;
    current = Math.max(0, Math.min(index || 0, queue.length - 1));
    if (m) mode = m;
    pendingSeek = position || 0;
    lastPosition = 0;
    onUpdate({});
    onSongChange(queue[current].song, current);
  }

  /** 当前状态快照（用于持久化会话） */
  function getState() {
    return {
      songs: queue.map(q => q.song),
      index: current,
      mode,
      position: lastPosition || 0
    };
  }

  /** 音源无效处理：通知上层记录黑名单；漫游/推荐模式下自动跳过（最多连跳 3 首防死循环） */
  function showNoSource(reason) {
    const failedSong = currentSong();
    loadToken++;
    clearTimeout(audio._validityTimer);
    clearTimeout(prefetchTimer);
    if (audio._errorHandler) {
      audio.removeEventListener('error', audio._errorHandler);
      audio._errorHandler = null;
    }
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (onNoSourceCb && failedSong) {
      try { onNoSourceCb(failedSong, reason); } catch (e) {}
    }
    if (autoSkipOnNoSource && queue.length > 1 && loadFailCount < 3) {
      loadFailCount++;
      if (typeof showToast === 'function') {
        showToast(reason === 'mismatch' ? '跳过非原唱版本，切换下一首' : '暂无音源，已自动切换下一首');
      }
      onUpdate({ playing: false, loading: false });
      setTimeout(() => next(false), 320);
      return;
    }
    if (typeof showToast === 'function') {
      // 音源只给了同名错版（现场/翻唱/DJ 版）时，宁可不出声也不冒充原曲
      showToast(reason === 'mismatch' ? '未找到原版音源，已跳过非原唱版本' : '该歌曲暂无音源');
    }
    onUpdate({ playing: false, loading: false });
  }

  async function handleLoadFailure(url) {
    const item = queue[current];
    if (!item || item.url !== url) return;
    item.url = null;
    // 让 API 层也失效这首歌的缓存链接，下次重试会重新获取
    if (MusicAPI.invalidateSongUrl) MusicAPI.invalidateSongUrl(item.song);
    // 若 CDN 链接返回 403/404 或失效，自动跨平台重取一次备用链接，避免直接报暂无音源
    if (!item._retriedUrl && item.song && item.song.online && !item.song.demo) {
      item._retriedUrl = true;
      const token = loadToken;
      onUpdate({ loading: true });
      try {
        const freshUrl = await MusicAPI.getSongUrl(item.song.id, item.song, {
          forceFresh: true,
          excludeUrl: url,
          skipPrimary: true
        });
        if (token !== loadToken || queue[current] !== item) return;
        if (freshUrl && freshUrl !== url) {
          item.url = freshUrl;
          loadCurrent(true);
          return;
        }
      } catch (e) { /* 回落提示 */ }
      if (token !== loadToken || queue[current] !== item) return;
    }
    showNoSource();
  }

  // 音频事件（error 在 loadCurrent 中按 src 绑定，避免旧错误误触发）

  audio.addEventListener('timeupdate', () => {
    lastPosition = audio.currentTime || 0;
    const pct = audio.duration ? (audio.currentTime / audio.duration) * 100 : 0;
    onUpdate({
      currentTime: fmtTime(audio.currentTime),
      totalTime: fmtTime(audio.duration),
      progress: pct,
      playing: !audio.paused
    });
  });

  audio.addEventListener('ended', () => {
    if (!countedComplete) {
      Store.recordEvent('complete', currentSong(), { playedSec: audio.duration });
      countedComplete = true;
    }
    // 单曲循环：播完重头再来，不切歌
    if (mode === 'single') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    next(false);
  });

  audio.addEventListener('play', () => {
    loadFailCount = 0;
    onUpdate({ playing: true, loading: false });
    schedulePrefetchNext();
  });
  audio.addEventListener('pause', () => onUpdate({ playing: false }));

  function setCallbacks(update, songChange) {
    onUpdate = update; onSongChange = songChange;
  }

  return {
    setQueue, addToQueue, play, pause, toggle, next, prev, playAt,
    seek, setVolume, setMode, getMode, getQueue, getCurrentIndex,
    currentSong, getAudio, setCallbacks, fmtTime, restore, getState,
    setExtender, setAutoSkipNoSource, setOnNoSource
  };
})();
