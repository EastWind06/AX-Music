/**
 * 渲染进程公共 UI 工具、主题管理与状态占位模板
 */
window.UIUtils = (() => {
  const $ = sel => document.querySelector(sel);
  const $$ = sel => Array.from(document.querySelectorAll(sel));

  const DEFAULT_THEME = 'jade';
  const THEMES = [
    { id: 'coral', name: '珊瑚', color: '#e8604c', desc: '经典暖红' },
    { id: 'azure', name: '晴空', color: '#3b7cf6', desc: '清爽蓝调' },
    { id: 'jade', name: '竹青', color: '#12a179', desc: '默认主题 · 静谧青绿' },
    { id: 'violet', name: '紫鸢', color: '#7c5cf7', desc: '柔和紫调' },
    { id: 'amber', name: '暖阳', color: '#dd8a15', desc: '暖杏橘色' },
    { id: 'dark', name: '暗夜', color: '#f0654f', desc: '深色护眼' }
  ];

  const MODE_ICON_PATHS = {
    loop: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4z',
    shuffle: 'M10.59 9.17L5.41 4 4 5.41l5.17 5.17 1.42-1.41zM14.5 4l2.04 2.04L4 18.59 5.41 20 17.96 7.46 20 9.5V4h-5.5zm.33 7.83l-1.41 1.41 3.13 3.13L14.5 20H20v-5.5l-2.04 2.04-3.13-3.14z',
    single: 'M7 7h10v3l4-4-4-4v3H5v6h2V7zm10 10H7v-3l-4 4 4 4v-3h12v-6h-2v4zM11.3 15.6v-5l-1.4.5V9.5l2.5-.9h1.3v7z',
    smart: 'M12 3l1.7 4.6 4.6 1.7-4.6 1.7L12 15.6l-1.7-4.6L5.7 9.3l4.6-1.7L12 3zm7 10l.8 2.2 2.2.8-2.2.8-.8 2.2-.8-2.2-2.2-.8 2.2-.8.8-2.2z'
  };

  let toastTimer = null;
  const colorCache = {};

  function applyTheme(id) {
    if (!THEMES.some(t => t.id === id)) id = DEFAULT_THEME;
    document.documentElement.dataset.theme = id;
    try { localStorage.setItem('ax-theme', id); } catch (_) {}
    $$('.theme-card').forEach(c => c.classList.toggle('active', c.dataset.themeId === id));
  }

  function showToast(msg) {
    const t = $('#toast');
    if (!t) return;
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
  }

  function updateModeIcon(mode) {
    const path = $('#modeIconPath');
    if (path && MODE_ICON_PATHS[mode]) path.setAttribute('d', MODE_ICON_PATHS[mode]);
  }

  function esc(str) {
    return String(str || '').replace(/[&<>"']/g, c => (
      { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]
    ));
  }

  function fmtPlayCount(n) {
    if (!n) return '';
    if (n > 100000000) return (n / 100000000).toFixed(1) + '亿';
    if (n > 10000) return (n / 10000).toFixed(1) + '万';
    return String(n);
  }

  function paintRange(el) {
    if (!el) return;
    const min = Number(el.min) || 0;
    const max = Number(el.max) || 100;
    const pct = ((Number(el.value) - min) / ((max - min) || 1)) * 100;
    el.style.setProperty('--fill', pct + '%');
  }

  function setTint(rgb) {
    document.documentElement.style.setProperty('--imm-rgb', rgb.join(','));
    document.documentElement.style.setProperty(
      '--imm-accent',
      `rgb(${Math.min(255, Math.round(rgb[0] * 1.9 + 70))},${Math.min(255, Math.round(rgb[1] * 1.9 + 100))},${Math.min(255, Math.round(rgb[2] * 1.9 + 110))})`
    );
  }

  function applyCoverTint(coverUrl, fallback) {
    if (!coverUrl) { setTint(fallback || [43, 36, 34]); return; }
    if (colorCache[coverUrl]) { setTint(colorCache[coverUrl]); return; }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const cv = document.createElement('canvas');
        cv.width = cv.height = 24;
        const cx = cv.getContext('2d');
        cx.drawImage(img, 0, 0, 24, 24);
        const px = cx.getImageData(0, 0, 24, 24).data;
        let r = 0, g = 0, b = 0, n = 0;
        for (let i = 0; i < px.length; i += 4) {
          const R = px[i], G = px[i + 1], B = px[i + 2];
          const max = Math.max(R, G, B), min = Math.min(R, G, B);
          if (max < 25 || min > 235 || max - min < 12) continue;
          r += R; g += G; b += B; n++;
        }
        if (!n) { setTint(fallback || [43, 36, 34]); return; }
        r = Math.round(r / n); g = Math.round(g / n); b = Math.round(b / n);
        const k = 0.32;
        const tint = [
          Math.round(Math.min(255, r * k + 18)),
          Math.round(Math.min(255, g * k + 14)),
          Math.round(Math.min(255, b * k + 14))
        ];
        colorCache[coverUrl] = tint;
        // 简单上限：长期听歌缓存无限增长，超 300 条清空重来
        if (Object.keys(colorCache).length > 300) {
          for (const k of Object.keys(colorCache)) delete colorCache[k];
          colorCache[coverUrl] = tint;
        }
        setTint(tint);
      } catch (_) {
        setTint(fallback || [43, 36, 34]);
      }
    };
    img.onerror = () => setTint(fallback || [43, 36, 34]);
    img.src = coverUrl;
    setTint(fallback || [43, 36, 34]);
  }

  function defaultTintFor(song) {
    const tags = (song && song.tags) || [];
    if (tags.includes('电子') || tags.includes('舞曲')) return [52, 38, 78];
    if (tags.includes('古风') || tags.includes('古典')) return [58, 50, 74];
    if (tags.includes('民谣') || tags.includes('轻音乐')) return [40, 58, 52];
    if (tags.includes('摇滚') || tags.includes('励志')) return [72, 42, 40];
    if (tags.includes('伤感') || tags.includes('抒情')) return [44, 44, 68];
    return [43, 36, 34];
  }

  /** 生成歌曲列表骨架屏占位 */
  function skeletonSongs(count = 6) {
    const rows = Array.from({ length: count }, () => `
      <div class="skeleton-row">
        <div class="sk-box sk-num"></div>
        <div class="sk-box sk-cover"></div>
        <div class="sk-meta">
          <div class="sk-box sk-title"></div>
          <div class="sk-box sk-sub"></div>
        </div>
        <div class="sk-box sk-dur"></div>
      </div>`).join('');
    return `<div class="skeleton-list">${rows}</div>`;
  }

  /** 生成歌单卡片网格骨架屏占位（避免宝藏歌单加载时高度跳动） */
  function skeletonCards(count = 6) {
    return Array.from({ length: count }, () => `
      <div class="treasure-card sk-card">
        <div class="tc-cover sk-box"></div>
        <div class="sk-box sk-card-title"></div>
        <div class="sk-box sk-card-sub"></div>
      </div>`).join('');
  }

  /** 生成统一空状态视图 */
  function emptyStateHtml(title, desc = '', icon = '♪') {
    return `
      <div class="empty-state">
        <div class="empty-icon">${icon}</div>
        <div class="empty-title">${esc(title)}</div>
        ${desc ? `<div class="empty-desc">${esc(desc)}</div>` : ''}
      </div>`;
  }

  /** 初始化侧边栏轻量即时浮层 Tooltip 与展开/收起状态 */
  function initSidebarUX() {
    let tipEl = $('#axNavTooltip');
    if (!tipEl) {
      tipEl = document.createElement('div');
      tipEl.id = 'axNavTooltip';
      tipEl.className = 'ax-nav-tooltip';
      document.body.appendChild(tipEl);
    }

    const sidebar = $('#sidebar');
    const toggleBtn = $('#sidebarToggle');
    if (sidebar && toggleBtn) {
      const savedExpanded = localStorage.getItem('ax-sidebar-expanded') === '1';
      document.body.classList.toggle('sidebar-expanded', savedExpanded);
      toggleBtn.addEventListener('click', () => {
        const next = !document.body.classList.contains('sidebar-expanded');
        document.body.classList.toggle('sidebar-expanded', next);
        try { localStorage.setItem('ax-sidebar-expanded', next ? '1' : '0'); } catch (_) {}
        tipEl.classList.remove('show');
      });
    }

    const targets = $$('#sidebar .nav-item, #sidebar #sourceQuick, #sidebar #sidebarToggle');
    targets.forEach(el => {
      const rawTitle = el.getAttribute('title');
      if (rawTitle) {
        el.dataset.tip = rawTitle;
        el.removeAttribute('title');
      }
      el.addEventListener('mouseenter', () => {
        if (document.body.classList.contains('sidebar-expanded')) return;
        const text = el.dataset.tip || (el.querySelector('span') && el.querySelector('span').textContent) || '';
        if (!text) return;
        const r = el.getBoundingClientRect();
        tipEl.textContent = text;
        tipEl.style.top = Math.round(r.top + r.height / 2) + 'px';
        tipEl.style.left = Math.round(r.right + 10) + 'px';
        tipEl.classList.add('show');
      });
      el.addEventListener('mouseleave', () => tipEl.classList.remove('show'));
      el.addEventListener('mousedown', () => tipEl.classList.remove('show'));
    });
  }

  return {
    $,
    $$,
    DEFAULT_THEME,
    THEMES,
    MODE_ICON_PATHS,
    applyTheme,
    showToast,
    updateModeIcon,
    esc,
    fmtPlayCount,
    paintRange,
    setTint,
    applyCoverTint,
    defaultTintFor,
    skeletonSongs,
    skeletonCards,
    emptyStateHtml,
    initSidebarUX
  };
})();
