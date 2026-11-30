/**
 * 桌面歌词同步控制模块
 */
window.DesktopLyric = (() => {
  const { $, DEFAULT_THEME, showToast } = window.UIUtils;

  let lyricWinOn = false;
  let dlTimer = null;
  let _getLyricLines = () => [];

  function init(options = {}) {
    if (options.getLyricLines) _getLyricLines = options.getLyricLines;
  }

  function desktopLyricLines() {
    const cur = Player.currentSong();
    const meta = /^(作词|作曲|编曲|制作人|制作|出品人|出品|监制|混音|母带|录音|吉他|贝斯|鼓|和声|弦乐|词曲|词|曲|演唱|原唱|OP|SP|发行|统筹|企划|总监|特别鸣谢)\s*[:：]/i;
    return (_getLyricLines() || []).filter(l => {
      const t = (l.text || '').trim();
      if (!t) return true;
      if (meta.test(t)) return false;
      if (cur && t.length < 60 && !/[，,。！？!?、]/.test(t) &&
          t.includes(cur.title) && /[-–—·]/.test(t)) return false;
      return true;
    }).map(l => ({ t: l.time, s: l.text }));
  }

  function lyricStatePayload() {
    const s = Player.currentSong();
    const a = Player.getAudio();
    return {
      lines: desktopLyricLines(),
      song: s ? { title: s.title, artist: s.artist } : null,
      time: a ? (a.currentTime || 0) : 0,
      playing: !!(a && !a.paused && !a.ended && a.currentTime > 0),
      theme: document.documentElement.dataset.theme || DEFAULT_THEME
    };
  }

  function push() {
    if (!lyricWinOn) return;
    if (!window.melody || !window.melody.lyricSync) return;
    try { window.melody.lyricSync(lyricStatePayload()); } catch (_) {}
  }

  async function toggle(force) {
    const on = force === undefined ? !lyricWinOn : !!force;
    if (on) {
      await window.melody.lyricOpen();
      lyricWinOn = true;
      push();
      showToast('桌面歌词已开启，拖动歌词可移动位置');
    } else {
      await window.melody.lyricClose();
      lyricWinOn = false;
    }
    const btn = $('#wordLyricBtn');
    if (btn) btn.classList.toggle('active', lyricWinOn);
  }

  function startPush() {
    clearInterval(dlTimer);
    dlTimer = setInterval(push, 250);
  }

  function setOpen(on) {
    lyricWinOn = !!on;
    const btn = $('#wordLyricBtn');
    if (btn) btn.classList.toggle('active', lyricWinOn);
  }

  function isOpen() {
    return lyricWinOn;
  }

  return { init, toggle, push, startPush, setOpen, isOpen };
})();
