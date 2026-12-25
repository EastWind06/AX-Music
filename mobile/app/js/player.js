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
  let onNoSource = null;
  let autoSkipNoSource = false;
  let playStartTime = 0;
  let countedComplete = false;
  let skipTriggeredByUser = false;
  let loadFailCount = 0;   // 连续加载失败次数（防止死循环）
  let loadToken = 0;       // 区分每次加载，避免上一首的错误事件误触发
  let lastPosition = 0;    // 最近播放进度（退出后恢复）
  let pendingSeek = 0;     // 启动恢复时待跳转的进度

  audio.volume = 0.7;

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

  /** 下一首播放：插到当前曲目后面（已在队列里则先挪位置） */
  function insertNext(song) {
    if (!song) return false;
    if (String(currentSong() && currentSong().id) === String(song.id)) return false;
    const exist = queue.findIndex(q => String(q.song.id) === String(song.id));
    if (exist >= 0) {
      queue.splice(exist, 1);
      if (exist < current) current -= 1;
    }
    queue.splice(current + 1, 0, { song, url: null });
    onUpdate({});
    return true;
  }

  async function loadCurrent(autoPlay = true) {
    const item = queue[current];
    if (!item) return;
    const token = ++loadToken;
    countedComplete = false;
    skipTriggeredByUser = false;
    lastPosition = 0;
    // 立即停掉上一首，避免取新链接期间继续播旧歌；通知 UI 进入加载状态
    audio.pause();
    onUpdate({ playing: false, loading: true });
    onSongChange(item.song, current);
    syncMediaSession(item.song, false);   // 立即把新歌信息推给系统媒体卡片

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
      showNoSource();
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

  /** 启动恢复：不取链接不自动播放，只摆好队列/当前歌/模式/进度，UI 立即显示上次听的歌 */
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
    syncMediaSession(queue[current].song, false);   // 恢复会话时同步媒体卡片（不标记为正在播放）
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

  /** 无音源处理：支持推荐/漫游模式自动跳过并拉黑，普通模式保持提示不强切 */
  function showNoSource() {
    const failedSong = currentSong();
    const token = ++loadToken;
    clearTimeout(audio._validityTimer);
    if (audio._errorHandler) {
      audio.removeEventListener('error', audio._errorHandler);
      audio._errorHandler = null;
    }
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    if (typeof onNoSource === 'function' && failedSong) {
      try { onNoSource(failedSong); } catch (e) {}
    }
    onUpdate({ playing: false, loading: false });
    if (autoSkipNoSource && queue.length > 1 && loadFailCount < Math.min(5, queue.length - 1)) {
      loadFailCount++;
      if (typeof showToast === 'function') showToast('该歌曲暂无音源，正在切下一首…');
      setTimeout(() => {
        if (token === loadToken) next(false);
      }, 360);
      return;
    }
    if (typeof showToast === 'function') showToast('该歌曲暂无音源');
  }

  async function handleLoadFailure(url) {
    const item = queue[current];
    if (!item || item.url !== url) return;
    const song = item.song;
    const token = loadToken;

    // 在线歌曲 CDN 链接失效时，强制清缓存并重新跨平台取一次新链（最多重试 1 次）
    if (song && song.online && !item._freshRetryTried) {
      item._freshRetryTried = true;
      item.url = null;
      if (MusicAPI.invalidateSongUrl) MusicAPI.invalidateSongUrl(song);
      onUpdate({ loading: true });
      let freshUrl = null;
      try {
        freshUrl = await MusicAPI.getSongUrl(song.id, song, { forceFresh: true, excludeUrl: url });
      } catch (e) { freshUrl = null; }
      if (token !== loadToken) return;
      if (freshUrl && freshUrl !== url) {
        item.url = freshUrl;
        clearTimeout(audio._validityTimer);
        if (audio._errorHandler) audio.removeEventListener('error', audio._errorHandler);
        audio._errorHandler = () => {
          if (token !== loadToken || audio.currentSrc !== freshUrl) return;
          handleLoadFailure(freshUrl);
        };
        audio.addEventListener('error', audio._errorHandler);
        onUpdate({ loading: false });
        audio.src = freshUrl;
        audio.load();
        audio.play().catch(() => {});
        audio._validityTimer = setTimeout(() => {
          if (token !== loadToken) return;
          if (audio.paused && (!audio.duration || audio.duration < 0.1)) handleLoadFailure(freshUrl);
        }, 8000);
        return;
      }
    }

    // 移动端增强：非在线曲目加载失败 → 回落到内置离线音轨（仅尝试一次，避免死循环）
    const fallback = MusicAPI.getFallbackUrl ? MusicAPI.getFallbackUrl(song, url) : null;
    if (fallback && fallback !== url && !item._fallbackTried) {
      item._fallbackTried = true;
      item.url = fallback;
      clearTimeout(audio._validityTimer);
      if (audio._errorHandler) audio.removeEventListener('error', audio._errorHandler);
      audio._errorHandler = () => {
        if (token !== loadToken || audio.currentSrc !== fallback) return;
        showNoSource();
      };
      audio.addEventListener('error', audio._errorHandler);
      audio.src = fallback;
      audio.load();
      audio.play().catch(() => {});
      if (typeof showToast === 'function') showToast('已切换离线演示音轨');
      return;
    }
    item.url = null;
    if (MusicAPI.invalidateSongUrl) MusicAPI.invalidateSongUrl(song);
    showNoSource();
  }

  /* ---- 系统媒体控制（MediaSession：通知栏 / 锁屏 / 控制中心媒体卡片） ---- */
  let mediaBound = false;
  function bindMediaSession() {
    if (mediaBound || !('mediaSession' in navigator)) return;
    mediaBound = true;
    const ms = navigator.mediaSession;
    const act = (name, fn) => { try { ms.setActionHandler(name, fn); } catch (e) {} };
    act('play', () => play());
    act('pause', () => pause());
    act('previoustrack', () => prev());
    act('nexttrack', () => next());
    act('stop', () => pause());
    act('seekbackward', d => { try { audio.currentTime = Math.max(0, audio.currentTime - ((d && d.seekOffset) || 10)); } catch (e) {} });
    act('seekforward', d => { try { audio.currentTime = Math.min(audio.duration || 1e9, audio.currentTime + ((d && d.seekOffset) || 10)); } catch (e) {} });
    act('seekto', d => { if (d && d.seekTime != null) { try { audio.currentTime = d.seekTime; } catch (e) {} } });
  }
  function syncMediaSession(song, playing) {
    if (!('mediaSession' in navigator)) return;
    bindMediaSession();
    try {
      if (song) {
        navigator.mediaSession.metadata = new MediaMetadata({
          title: song.title || '未知歌曲',
          artist: song.artist || 'AX Music',
          album: song.album || 'AX Music',
          artwork: song.cover ? [{ src: song.cover, sizes: '512x512', type: 'image/jpeg' }] : []
        });
      }
      if (playing !== undefined) navigator.mediaSession.playbackState = playing ? 'playing' : 'paused';
    } catch (e) {}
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
    // 单曲循环：播完重头再来，不切歌（与桌面版一致）
    if (mode === 'single') {
      audio.currentTime = 0;
      audio.play().catch(() => {});
      return;
    }
    next(false);
  });

  audio.addEventListener('play', () => { loadFailCount = 0; syncMediaSession(currentSong(), true); onUpdate({ playing: true, loading: false }); });
  audio.addEventListener('pause', () => { syncMediaSession(currentSong(), false); onUpdate({ playing: false }); });

  function setCallbacks(update, songChange) {
    onUpdate = update; onSongChange = songChange;
  }
  function setAutoSkipNoSource(flag) { autoSkipNoSource = !!flag; }
  function setOnNoSource(fn) { onNoSource = fn; }

  return {
    setQueue, addToQueue, insertNext, play, pause, toggle, next, prev, playAt,
    seek, setVolume, setMode, getMode, getQueue, getCurrentIndex,
    currentSong, getAudio, setCallbacks, setAutoSkipNoSource, setOnNoSource, fmtTime, restore, getState
  };
})();
