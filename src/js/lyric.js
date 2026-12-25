/**
 * 桌面歌词窗口：两行滚动（当前句逐字扫光 + 下一句）
 * 时间轴由主界面推送，这里按本地时钟平滑外推，保证扫光连续
 */
(() => {
  const $ = s => document.querySelector(s);
  const body = document.body;
  const curRow = $('#dlCurRow');
  const nextRow = $('#dlNextRow');
  const curBase = $('#dlCurBase');
  const curFill = $('#dlCurFill');
  const nextTxt = $('#dlNextTxt');
  const THEME_ACCENTS = {
    jade: '#2ee6a8',
    coral: '#ff7e67',
    azure: '#6ea8ff',
    violet: '#a98eff',
    amber: '#fbbd36',
    dark: '#ff7e67'
  };

  let lines = [];          // [{ t: 秒, s: 文本 }]
  let baseTime = 0;
  let baseAt = performance.now();
  let playing = false;
  let idx = -2;
  let lastCur = null;
  let fontSize = Number(localStorage.getItem('ax-dl-size')) || 38;
  let locked = false;

  const cvs = document.createElement('canvas');
  const ctx = cvs.getContext('2d');

  function measure(text, size) {
    ctx.font = '800 ' + size + 'px "PingFang SC","Microsoft YaHei",system-ui,sans-serif';
    return ctx.measureText(text).width;
  }

  /** 长句自动缩字号，保证一行放得下 */
  function fitSize(text) {
    const avail = Math.max(140, window.innerWidth - 60);
    const w = measure(text, fontSize);
    if (w > avail) return Math.max(19, Math.floor(fontSize * (avail / w)));
    return fontSize;
  }

  function estTime() {
    return playing ? baseTime + (performance.now() - baseAt) / 1000 : baseTime;
  }

  /** 间奏/空白行时沿用上一句，避免歌词突然消失 */
  function textAt(i) {
    return (lines[i] && lines[i].s && lines[i].s.trim()) ? lines[i].s : '';
  }
  function lastBefore(i) {
    for (let k = Math.min(i, lines.length - 1); k >= 0; k--) {
      const t = textAt(k);
      if (t) return t;
    }
    return '';
  }
  function nextAfter(i) {
    for (let k = i + 1; k < lines.length; k++) {
      const t = textAt(k);
      if (t) return t;
    }
    return '';
  }

  function renderLines(force) {
    const cur = textAt(idx) || lastBefore(idx);
    const nxt = nextAfter(idx);
    const text = cur || (lines.length ? '♪' : '暂无歌词');
    const size = fitSize(text);
    curRow.style.fontSize = size + 'px';
    if (nextRow) nextRow.style.fontSize = Math.max(16, Math.round(fontSize * 0.65)) + 'px';
    if (force || text !== lastCur) {
      curBase.textContent = text;
      curFill.textContent = text;
      lastCur = text;
      curRow.classList.remove('anim');
      void curRow.offsetWidth;
      curRow.classList.add('anim');
    }
    nextTxt.textContent = nxt;
  }

  function tick() {
    const t = estTime();
    let n = -1;
    for (let i = 0; i < lines.length; i++) {
      if (lines[i].t <= t + 0.12) n = i; else break;
    }
    if (n !== idx) { idx = n; renderLines(); }
    if (n >= 0) {
      const st = lines[n].t;
      const nx = lines[n + 1] ? lines[n + 1].t : st + 4;
      const span = Math.max(0.6, nx - st);
      const p = Math.min(100, Math.max(0, ((t - st) / span) * 100));
      curRow.style.setProperty('--p', p.toFixed(1) + '%');
    }
    requestAnimationFrame(tick);
  }

  /** 主界面每 250ms 推一次：时间以主界面为准，但保持本地连续性避免扫光跳动 */
  window.melody.onLyricState(s => {
    if (!s) return;
    const est = estTime();
    const incoming = Number(s.time) || 0;
    const now = performance.now();
    if (Math.abs(est - incoming) > 0.25) baseAt = now;
    else baseAt = now - (est - incoming) * 1000;
    baseTime = incoming;

    playing = !!s.playing;
    body.classList.toggle('playing', playing);
    body.classList.toggle('idle', !playing);
    if (s.theme && THEME_ACCENTS[s.theme]) {
      document.documentElement.style.setProperty('--dl-accent', THEME_ACCENTS[s.theme]);
    }

    // lines 为 null 表示歌词未变化（增量推送优化），沿用上次数组
    if (Array.isArray(s.lines)) {
      const next = s.lines;
      const changed = next.length !== lines.length ||
        (next[0] && lines[0] && next[0].t !== lines[0].t);
      if (changed) {
        lines = next;
        idx = -2;
        renderLines(true);
      }
    }
  });

  // 锁定状态下鼠标移动事件仍会被 forward 进来：
  // 悬停在控制条/按钮上时通知主进程临时放开点击，其余区域保持穿透
  let uiHover = false;
  window.addEventListener('mousemove', e => {
    if (!locked) {
      if (uiHover) { uiHover = false; window.melody.lyricLockHover(false); }
      return;
    }
    // 底部控制区整域 + 命中按钮都算 UI 区，避免边界抖动
    const el = document.elementFromPoint(e.clientX, e.clientY);
    const ui = !!(el && (el.closest('.dl-tools, .dl-btn') || e.clientY > innerHeight - 56));
    if (ui !== uiHover) {
      uiHover = ui;
      window.melody.lyricLockHover(ui);
    }
  });

  window.melody.onLyricLock(on => {
    locked = !!on;
    uiHover = false;
    body.classList.toggle('locked', locked);
    const tip = document.getElementById('dlTip');
    if (on) {
      if (tip) tip.textContent = '已锁定：鼠标指到控制条仍可点按钮 · Ctrl+Alt+L 解锁';
      body.classList.add('hint');
      setTimeout(() => body.classList.remove('hint'), 6000);
    } else if (tip) {
      tip.textContent = '拖动歌词可换位置 · Ctrl+Alt+L 锁定穿透';
    }
  });

  let sizeTipTimer = null;
  function setSize(v) {
    fontSize = Math.max(22, Math.min(64, v));
    localStorage.setItem('ax-dl-size', String(fontSize));
    lastCur = null;
    renderLines(true);
    const tip = document.getElementById('dlTip');
    if (tip) {
      tip.textContent = `歌词字号：${fontSize}px`;
      body.classList.add('hint');
      clearTimeout(sizeTipTimer);
      sizeTipTimer = setTimeout(() => body.classList.remove('hint'), 1600);
    }
  }

  document.addEventListener('click', e => {
    const btn = e.target.closest('[data-cmd]');
    if (!btn) return;
    const cmd = btn.dataset.cmd;
    if (cmd === 'font-') return setSize(fontSize - 2);
    if (cmd === 'font+') return setSize(fontSize + 2);
    window.melody.lyricCmd(cmd);
  });

  // 首次出现给一次位置/锁定提示
  body.classList.add('hint');
  setTimeout(() => body.classList.remove('hint'), 5000);

  renderLines(true);
  requestAnimationFrame(tick);
})();
