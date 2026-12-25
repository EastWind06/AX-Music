/**
 * AX Music — 微交互与动态物理引擎（独立增强层，零业务侵入）
 * - 侧边栏弹簧滑动指示器
 * - 卡片克制 3D 磁吸倾斜与光标高光
 * - 主操作按钮触感涟漪
 * - 视图切换交错进场
 * - Ctrl+K 快捷聚焦搜索 & 播放态全局同步
 */
const UXMotion = (() => {
  let navSlider = null;
  let initialized = false;

  function isLowPerf() {
    return document.documentElement.classList.contains('low-perf') ||
      (window.matchMedia && window.matchMedia('(prefers-reduced-motion: reduce)').matches);
  }

  /** 1. 侧边栏弹簧滑动激活指示器 */
  function syncNavSlider() {
    const group = document.querySelector('#sidebar .nav-group');
    if (!group) return;
    if (!navSlider) {
      navSlider = document.createElement('div');
      navSlider.className = 'nav-slider';
      group.insertBefore(navSlider, group.firstChild);
      group.classList.add('has-slider');
    }
    const active = group.querySelector('.nav-item.active');
    if (!active) {
      navSlider.style.opacity = '0';
      return;
    }
    navSlider.style.opacity = '1';
    navSlider.style.transform = `translateY(${active.offsetTop}px)`;
    navSlider.style.height = `${active.offsetHeight}px`;
  }

  function bindNavObserver() {
    const group = document.querySelector('#sidebar .nav-group');
    if (!group) return;
    const obs = new MutationObserver(() => requestAnimationFrame(syncNavSlider));
    obs.observe(group, { subtree: true, attributes: true, attributeFilter: ['class'] });
    const bodyObs = new MutationObserver(() => {
      setTimeout(syncNavSlider, 60);
      setTimeout(syncNavSlider, 260);
    });
    bodyObs.observe(document.body, { attributes: true, attributeFilter: ['class'] });
    window.addEventListener('resize', () => requestAnimationFrame(syncNavSlider));
    requestAnimationFrame(syncNavSlider);
  }

  /** 2. 按钮触感涟漪反馈 */
  function bindRipples() {
    const SELECTOR = '.play-btn, .hero-btn, .disc-play, .dact, .agreement-btn, .close-choice, .batch-btn.primary, .sr-use, .empty-cta, .sp-pill, .detail-back, .pl-back';
    document.addEventListener('pointerdown', e => {
      if (isLowPerf()) return;
      const btn = e.target && e.target.closest ? e.target.closest(SELECTOR) : null;
      if (!btn || btn.disabled) return;
      btn.classList.add('ux-ripple-host');
      const rect = btn.getBoundingClientRect();
      const size = Math.max(rect.width, rect.height);
      const rip = document.createElement('span');
      rip.className = 'ux-ripple';
      rip.style.width = rip.style.height = `${size}px`;
      rip.style.left = `${e.clientX - rect.left - size / 2}px`;
      rip.style.top = `${e.clientY - rect.top - size / 2}px`;
      btn.appendChild(rip);
      setTimeout(() => rip.remove(), 560);
    }, { passive: true });
  }

  /** 3. 横幅与卡片光标追光（覆盖主页、设置、推荐画像与详情页 Hero） */
  function bindBannerSheen() {
    let activeEl = null;
    document.addEventListener('pointermove', e => {
      if (isLowPerf()) return;
      const card = e.target && e.target.closest
        ? e.target.closest('.disc-banner, .hero-banner, .profile-card, .artist-hero, .playlist-hero')
        : null;
      if (activeEl && activeEl !== card) {
        activeEl.style.removeProperty('--mx');
        activeEl.style.removeProperty('--my');
        activeEl.style.removeProperty('--ux-mx');
        activeEl.style.removeProperty('--ux-my');
        activeEl = null;
      }
      if (!card) return;
      activeEl = card;
      const r = card.getBoundingClientRect();
      const x = ((e.clientX - r.left) / Math.max(1, r.width)) * 100;
      const y = ((e.clientY - r.top) / Math.max(1, r.height)) * 100;
      card.style.setProperty('--mx', `${x.toFixed(1)}%`);
      card.style.setProperty('--my', `${y.toFixed(1)}%`);
      card.style.setProperty('--ux-mx', `${x.toFixed(1)}%`);
      card.style.setProperty('--ux-my', `${y.toFixed(1)}%`);
    }, { passive: true });
  }

  /** 4. 全视图内容交错进场 */
  function animateContentEntrance() {
    if (isLowPerf()) return;
    const content = document.getElementById('content');
    if (!content) return;
    const items = content.querySelectorAll(
      '.disc-banner, .treasure-card, .my-pl-card, .chart-col, .profile-card, .pl-result-card, .artist-card, .album-card, .artist-hero, .playlist-hero, .pl-detail-head, .source-row, .stat-item'
    );
    items.forEach((el, idx) => {
      if (el.dataset.uxEntered) return;
      el.dataset.uxEntered = '1';
      el.style.setProperty('--ux-delay', `${Math.min(idx, 12) * 26}ms`);
      el.classList.add('ux-stagger');
    });
  }

  function bindContentObserver() {
    const content = document.getElementById('content');
    if (!content) return;
    let raf = 0;
    const obs = new MutationObserver(() => {
      if (raf) cancelAnimationFrame(raf);
      raf = requestAnimationFrame(animateContentEntrance);
    });
    obs.observe(content, { childList: true, subtree: true });
    requestAnimationFrame(animateContentEntrance);
  }

  /** 5. 播放态同步 body.is-playing（驱动均衡器跳动与封面呼吸光晕） */
  function bindAudioState() {
    const audio = document.getElementById('audio');
    if (!audio) return;
    const setPlaying = on => document.body.classList.toggle('is-playing', !!on);
    audio.addEventListener('play', () => setPlaying(true));
    audio.addEventListener('pause', () => setPlaying(false));
    audio.addEventListener('ended', () => setPlaying(false));
  }

  /** 6. Ctrl+K / Cmd+K 快速聚焦搜索框 & Esc 快速收起悬浮抽屉/面板 */
  function bindShortcuts() {
    document.addEventListener('keydown', e => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        const input = document.getElementById('searchInput');
        if (input) {
          e.preventDefault();
          input.focus();
          input.select();
        }
        return;
      }
      if (e.key === 'Escape') {
        const drawer = document.getElementById('playlistDrawer');
        const lyric = document.getElementById('lyricPanel');
        const suggest = document.getElementById('suggestPanel');
        const sqm = document.querySelector('.source-quick-menu.open');
        if (drawer && drawer.classList.contains('open')) drawer.classList.remove('open');
        if (lyric && lyric.classList.contains('open')) lyric.classList.remove('open');
        if (suggest && suggest.classList.contains('open')) suggest.classList.remove('open');
        if (sqm) sqm.classList.remove('open');
      }
    });
  }

  function init() {
    if (initialized) return;
    initialized = true;
    bindNavObserver();
    bindRipples();
    bindBannerSheen();
    bindContentObserver();
    bindAudioState();
    bindShortcuts();
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  } else {
    init();
  }

  return { init, syncNavSlider };
})();
