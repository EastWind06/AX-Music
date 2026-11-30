/**
 * 桌面歌词同步控制模块
 * 优化：歌词数组只在变化时随包推送（平时传 null），切歌/歌词加载完成才重建；
 * interval 仅在歌词窗开启时运行，关闭即停，主窗口隐藏时歌词窗照常工作
 */
window.DesktopLyric = (() => {
  const { $, DEFAULT_THEME, showToast } = window.UIUtils;

  let lyricWinOn = false;
  let dlTimer = null;
  let _getLyricLines = () => [];

  let cachedLines = [];     // desktopLyricLines() 结果缓存（同一签名返回同一引用）
  let cachedSig = '';
  let lastSentLinesRef = null;

  function init(options = {}) {
    if (options.getLyricLines) _getLyricLines = options.getLyricLines;
  }

  /** 过滤元信息行/标题行后的歌词（签名不变时直接返回缓存，引用不变 → 不重推） */
  function desktopLyricLines() {
    const raw = _getLyricLines() || [];
    const cur = Player.currentSong();
    const sig = (cur ? String(cur.id) : '') + '|' + raw.length + '|' + (raw[0] ? raw[0].time : '');
    if (sig === cachedSig) return cachedLines;
    cachedSig = sig;
    const meta = /^(作词|作曲|编曲|制作人|制作|出品人|出品|监制|混音|母带|录音|吉他|贝斯|鼓|和声|弦乐|词曲|词|曲|演唱|原唱|OP|SP|发行|统筹|企划|总监|特别鸣谢)\s*[:：]/i;
    cachedLines = raw.filter(l => {
      const t = (l.text || '').trim();
      if (!t) return true;
      if (meta.test(t)) return false;
      if (cur && t.length < 60 && !/[，,。！？!?、]/.test(t) &&
          t.includes(cur.title) && /[-–—·]/.test(t)) return false;
      return true;
    }).map(l => ({ t: l.time, s: l.text }));
    return cachedLines;
  }

  function lyricStatePayload() {
    const s = Player.currentSong();
    const a = Player.getAudio();
    return {
      song: s ? { title: s.title, artist: s.artist } : null,
      time: a ? (a.currentTime || 0) : 0,
      playing: !!(a && !a.paused && !a.ended && a.currentTime > 0),
      theme: document.documentElement.dataset.theme || DEFAULT_THEME
    };
  }

  function push() {
    if (!lyricWinOn) return;
    if (!window.melody || !window.melody.lyricSync) return;
    try {
      const payload = lyricStatePayload();
      const linesNow = desktopLyricLines();
      // 歌词数组只在变化时随包发送，其余包传 null（歌词窗沿用上次）
      payload.lines = (linesNow !== lastSentLinesRef) ? linesNow : null;
      lastSentLinesRef = linesNow;
      window.melody.lyricSync(payload);
    } catch (_) {}
  }

  function startPush() {
    clearInterval(dlTimer);
    dlTimer = setInterval(push, 400);
  }
  function stopPush() {
    clearInterval(dlTimer);
    dlTimer = null;
    lastSentLinesRef = null;
  }

  async function toggle(force) {
    const on = force === undefined ? !lyricWinOn : !!force;
    if (on) {
      await window.melody.lyricOpen();
      lyricWinOn = true;
      startPush();
      push();
      showToast('桌面歌词已开启，拖动歌词可移动位置');
    } else {
      await window.melody.lyricClose();
      lyricWinOn = false;
      stopPush();
    }
    const btn = $('#wordLyricBtn');
    if (btn) btn.classList.toggle('active', lyricWinOn);
  }

  /** 主进程通知：歌词窗被托盘/快捷键开启或关闭 */
  function setOpen(on) {
    lyricWinOn = !!on;
    if (lyricWinOn) { startPush(); push(); }
    else stopPush();
    const btn = $('#wordLyricBtn');
    if (btn) btn.classList.toggle('active', lyricWinOn);
  }

  function isOpen() {
    return lyricWinOn;
  }

  return { init, toggle, push, startPush, stopPush, setOpen, isOpen };
})();
