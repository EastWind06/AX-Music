/**
 * AmbientFX - 动态氛围效果引擎（重做版）
 * 特性：
 * - HiDPI (devicePixelRatio) 高清渲染，杜绝高分屏发糊
 * - 零帧内布局回流（缓存播放栏顶部 groundY，仅在 resize 时更新）
 * - 窗口最小化/隐藏时自动暂停 rAF，切回无跳帧
 * - 5 套精致氛围：细雨 / 飘雪 / 樱花 / 秋叶 / 萤火，自适应 6 套主题与低配机降级
 */
window.AmbientFX = (() => {
  const { $, $$, showToast } = window.UIUtils;

  const FX_MODES = [
    { id: 'none', name: '无', icon: '⚪', desc: '关闭动态效果' },
    { id: 'rain', name: '下雨', icon: '🌧', desc: '三层景深细雨斜落，在播放栏上缘溅起水花与涟漪' },
    { id: 'snow', name: '下雪', icon: '❄', desc: '轻盈通透的四层景深雪晶与柔光雪尘缓漂，边缘轻柔融化' },
    { id: 'sakura', name: '樱花', icon: '🌸', desc: '带花瓣缺口的立体樱花瓣随风滑翔翻滚，落到播放栏轻缓停歇' },
    { id: 'leaf', name: '落叶', icon: '🍂', desc: '五角枫叶、银杏叶与秋叶随风摆荡飘落，带叶脉与自然翻滚轨迹' },
    { id: 'firefly', name: '萤火', icon: '✨', desc: '柔和微光萤火虫随风轻舞，呼吸闪烁，静谧治愈' }
  ];

  const FX_COUNTS = { rain: 86, snow: 92, sakura: 38, leaf: 22, firefly: 34 };

  let canvas = null;
  let ctx = null;
  let width = 0;
  let height = 0;
  let dpr = 1;
  let groundY = 0;

  let fxMode = 'none';
  let particles = [];
  let hits = [];
  let rafId = 0;
  let lastT = 0;
  let snowDepth = 0;
  let rainMist = 0;
  let pausedByHidden = false;

  // 自适应性能控制
  let quality = 1;
  let lock30 = false;
  let frameSkip = 0;
  let fpsSamples = 0;
  let fpsAccum = 0;

  // 离屏雪花 & 萤火虫柔光精灵缓存（避免每帧创建大量 RadialGradient）
  let glowCacheDark = null;
  let glowCacheLight = null;
  let fireflySpriteCache = { dark: null, light: null };

  function updateGround() {
    const bar = $('#playerbar');
    if (!bar) { groundY = height; return; }
    const r = bar.getBoundingClientRect();
    groundY = r.top > 0 ? r.top : height;
  }

  function resizeCanvas() {
    if (!canvas || !ctx) return;
    dpr = Math.min(window.devicePixelRatio || 1, 2);
    width = window.innerWidth;
    height = window.innerHeight;
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    canvas.style.width = width + 'px';
    canvas.style.height = height + 'px';
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    updateGround();
  }

  function buildGlowSprite(rgbaCenter, rgbaMid) {
    const size = 64;
    const c = document.createElement('canvas');
    c.width = c.height = size;
    const gctx = c.getContext('2d');
    const half = size / 2;
    const grad = gctx.createRadialGradient(half, half, 0, half, half, half);
    grad.addColorStop(0, rgbaCenter);
    grad.addColorStop(0.36, rgbaMid);
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    gctx.fillStyle = grad;
    gctx.fillRect(0, 0, size, size);
    return c;
  }

  function getGlowSprite(dark) {
    if (dark) {
      if (!glowCacheDark) glowCacheDark = buildGlowSprite('rgba(255,255,255,0.96)', 'rgba(218,238,255,0.34)');
      return glowCacheDark;
    }
    if (!glowCacheLight) glowCacheLight = buildGlowSprite('rgba(255,255,255,0.95)', 'rgba(138,178,224,0.36)');
    return glowCacheLight;
  }

  function getFireflySprites(P) {
    const key = P.dark ? 'dark' : 'light';
    if (!fireflySpriteCache[key]) {
      fireflySpriteCache[key] = P.firefly.map(fp => buildGlowSprite(fp.core, fp.glow));
    }
    return fireflySpriteCache[key];
  }

  function ensureCanvas() {
    if (canvas) return;
    canvas = document.createElement('canvas');
    canvas.id = 'weatherFx';
    canvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:85;';
    document.body.appendChild(canvas);
    ctx = canvas.getContext('2d');
    resizeCanvas();
    window.addEventListener('resize', resizeCanvas);
    document.addEventListener('visibilitychange', () => {
      if (fxMode === 'none') return;
      if (document.hidden) {
        pausedByHidden = true;
        cancelAnimationFrame(rafId);
        rafId = 0;
      } else if (pausedByHidden) {
        pausedByHidden = false;
        lastT = performance.now();
        if (!rafId) rafId = requestAnimationFrame(frame);
      }
    });
  }

  function isDarkTheme() {
    return document.documentElement.dataset.theme === 'dark';
  }

  function palette() {
    const dark = isDarkTheme();
    return dark ? {
      dark: true,
      rain: a => `rgba(182, 214, 248, ${a})`,
      rainHead: a => `rgba(225, 240, 255, ${a})`,
      snow: a => `rgba(255, 255, 255, ${a})`,
      snowBankTop: 'rgba(235, 245, 255, 0.36)',
      snowBankBot: 'rgba(210, 230, 250, 0.08)',
      sakura: [
        { base: '#f48fb1', tip: '#fce4ec', back: '#c9688b' },
        { base: '#f7a6c1', tip: '#fff0f5', back: '#cf7494' },
        { base: '#ee7ca5', tip: '#fad4e2', back: '#bd5a7e' },
        { base: '#f9bfd3', tip: '#ffffff', back: '#d486a2' }
      ],
      leaf: ['#d98e3a', '#c95c34', '#e3b24c', '#98a645', '#b87644', '#dc7439'],
      ginkgo: ['#ebc24f', '#dfab3b', '#f2d06b'],
      vein: 'rgba(90, 48, 18, 0.52)',
      firefly: [
        { core: 'rgba(255, 248, 196, 1)', glow: 'rgba(255, 218, 102, 0.48)' },
        { core: 'rgba(215, 255, 224, 1)', glow: 'rgba(110, 238, 170, 0.42)' },
        { core: 'rgba(255, 236, 175, 1)', glow: 'rgba(255, 196, 86, 0.42)' }
      ]
    } : {
      dark: false,
      rain: a => `rgba(62, 112, 184, ${Math.min(1, a * 1.15)})`,
      rainHead: a => `rgba(42, 92, 168, ${Math.min(1, a * 1.25)})`,
      snow: a => `rgba(92, 134, 192, ${Math.min(1, a * 0.95)})`,
      snowBankTop: 'rgba(130, 168, 218, 0.32)',
      snowBankBot: 'rgba(160, 192, 232, 0.06)',
      sakura: [
        { base: '#d86688', tip: '#f9d3df', back: '#ad4868' },
        { base: '#e27b9b', tip: '#fce4ec', back: '#b85777' },
        { base: '#cc587c', tip: '#f4c2d3', back: '#9e3e5d' },
        { base: '#e890ab', tip: '#fff0f5', back: '#be6682' }
      ],
      leaf: ['#b86d1c', '#a1431e', '#bd8116', '#6d781d', '#8e542a', '#b04d1b'],
      ginkgo: ['#c99214', '#d8a520', '#b58010'],
      vein: 'rgba(78, 42, 12, 0.58)',
      firefly: [
        { core: 'rgba(230, 168, 24, 0.95)', glow: 'rgba(242, 192, 62, 0.38)' },
        { core: 'rgba(32, 174, 130, 0.92)', glow: 'rgba(56, 206, 160, 0.34)' },
        { core: 'rgba(236, 140, 48, 0.92)', glow: 'rgba(248, 176, 82, 0.34)' }
      ]
    };
  }

  function spawn(mode, first) {
    const W = width || window.innerWidth;
    const H = groundY || height || window.innerHeight;
    const y0 = first ? Math.random() * H * 0.95 : -36;

    if (mode === 'rain') {
      const layer = Math.random(); // 0..1 景深
      const near = layer > 0.72;
      const far = layer < 0.35;
      return {
        x: Math.random() * (W + 220) - 110,
        y: y0,
        z: near ? 1.25 : far ? 0.62 : 0.95,
        len: near ? 18 + Math.random() * 14 : far ? 8 + Math.random() * 7 : 12 + Math.random() * 10,
        sp: near ? 980 + Math.random() * 340 : far ? 520 + Math.random() * 200 : 740 + Math.random() * 260,
        w: near ? 1.45 : far ? 0.8 : 1.1,
        a: near ? 0.42 + Math.random() * 0.25 : far ? 0.16 + Math.random() * 0.14 : 0.28 + Math.random() * 0.2
      };
    }

    if (mode === 'snow') {
      // 参考反重力对话界面的轻盈漂浮雪：四层视差景深 + 柔和双频摆荡 + 微弱星光闪烁
      const z = Math.random();
      if (z > 0.92) {
        return {
          x: Math.random() * W, y: y0, kind: 'bokeh',
          r: 14 + Math.random() * 20, sp: 7 + Math.random() * 8,
          ph: Math.random() * 6.28, sw: 18 + Math.random() * 26,
          freq: 0.45 + Math.random() * 0.35, drift: (Math.random() - 0.5) * 6,
          a: 0.06 + Math.random() * 0.08
        };
      }
      if (z > 0.78) {
        return {
          x: Math.random() * W, y: y0, kind: 'crystal',
          r: 2.8 + Math.random() * 2.4, sp: 14 + Math.random() * 14,
          ph: Math.random() * 6.28, sw: 12 + Math.random() * 18,
          freq: 0.55 + Math.random() * 0.4, drift: (Math.random() - 0.5) * 8,
          rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.55,
          a: 0.46 + Math.random() * 0.32
        };
      }
      if (z > 0.44) {
        return {
          x: Math.random() * W, y: y0, kind: 'mid',
          r: 1.5 + Math.random() * 1.5, sp: 15 + Math.random() * 15,
          ph: Math.random() * 6.28, sw: 10 + Math.random() * 16,
          freq: 0.6 + Math.random() * 0.45, drift: (Math.random() - 0.5) * 7,
          a: 0.45 + Math.random() * 0.32
        };
      }
      return {
        x: Math.random() * W, y: y0, kind: 'far',
        r: 0.7 + Math.random() * 1.0, sp: 8 + Math.random() * 11,
        ph: Math.random() * 6.28, sw: 5 + Math.random() * 9,
        freq: 0.5 + Math.random() * 0.4, drift: (Math.random() - 0.5) * 4,
        a: 0.24 + Math.random() * 0.34
      };
    }

    if (mode === 'sakura') {
      const z = 0.42 + Math.random() * 0.68;
      return {
        x: Math.random() * W, y: y0, z,
        ci: (Math.random() * 4) | 0,
        sp: (18 + Math.random() * 22) * z,
        ph: Math.random() * 6.28,
        freq: 0.75 + Math.random() * 0.55,
        sw: (26 + Math.random() * 36) * z,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 1.15,
        flip: Math.random() * 6.28, vf: 0.75 + Math.random() * 1.3,
        s: (6.2 + Math.random() * 6.2) * z,
        a: 0.56 + z * 0.36
      };
    }

    if (mode === 'leaf') {
      const rShape = Math.random();
      const shape = rShape < 0.34 ? 'maple' : rShape < 0.68 ? 'ginkgo' : 'pointed';
      const z = 0.65 + Math.random() * 0.45;
      return {
        x: Math.random() * W, y: y0, z,
        shape,
        ci: (Math.random() * 6) | 0,
        sp: (26 + Math.random() * 28) * z,
        ph: Math.random() * 6.28,
        sw: (38 + Math.random() * 46) * z,
        freq: 0.8 + Math.random() * 0.65,
        rot: Math.random() * 6.28, vr: (Math.random() - 0.5) * 0.95,
        flip: Math.random() * 6.28, vf: 0.55 + Math.random() * 1.0,
        s: (9.2 + Math.random() * 6.2) * z,
        a: 0.8 + Math.random() * 0.16
      };
    }

    // firefly（萤火虫：全屏缓漂 + 呼吸微光）
    return {
      x: Math.random() * W,
      y: first ? Math.random() * H * 0.92 : H - 10 - Math.random() * 60,
      vx: (Math.random() - 0.5) * 18,
      vy: -(6 + Math.random() * 16),
      ph: Math.random() * 6.28,
      pulseSp: 1.2 + Math.random() * 2.0,
      pulsePh: Math.random() * 6.28,
      r: 1.6 + Math.random() * 2.2,
      glowR: 12 + Math.random() * 16,
      ci: (Math.random() * 3) | 0
    };
  }

  function respawn(p, mode) {
    const W = width || window.innerWidth;
    if (mode === 'firefly') {
      p.x = Math.random() * W;
      p.y = groundY - 8 - Math.random() * 40;
      return;
    }
    p.y = -32;
    p.x = mode === 'rain' ? Math.random() * (W + 220) - 110 : Math.random() * W;
  }

  /* ---------- 精致绘制函数 ---------- */

  /** 六角冰晶雪花 */
  function drawSnowCrystal(x, y, r, rot, color) {
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.strokeStyle = color;
    ctx.lineWidth = Math.max(0.75, r * 0.18);
    ctx.lineCap = 'round';
    ctx.beginPath();
    for (let i = 0; i < 6; i++) {
      const ang = (i * Math.PI) / 3;
      const ca = Math.cos(ang), sa = Math.sin(ang);
      ctx.moveTo(0, 0);
      ctx.lineTo(ca * r, sa * r);
      // 细小侧枝
      const bx = ca * r * 0.58, by = sa * r * 0.58;
      const b1 = ang + 0.55, b2 = ang - 0.55;
      const br = r * 0.34;
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(b1) * br, by + Math.sin(b1) * br);
      ctx.moveTo(bx, by);
      ctx.lineTo(bx + Math.cos(b2) * br, by + Math.sin(b2) * br);
    }
    ctx.stroke();
    ctx.restore();
  }

  /** 带经典 V 型缺口的樱花单瓣（支持正反面翻转明暗） */
  function drawSakuraPetal(x, y, rot, size, pal, alpha, flipCos) {
    const s = size;
    const scaleY = Math.max(0.18, Math.abs(flipCos));
    const isBack = flipCos < 0;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, scaleY);
    ctx.globalAlpha = alpha;

    if (isBack) {
      ctx.fillStyle = pal.back;
    } else {
      const grad = ctx.createLinearGradient(-s, 0, s, 0);
      grad.addColorStop(0, pal.base);
      grad.addColorStop(0.55, pal.base);
      grad.addColorStop(1, pal.tip);
      ctx.fillStyle = grad;
    }

    // 左端为花蒂尖端，右端为圆润双叶 + V 形小缺口
    ctx.beginPath();
    ctx.moveTo(-s * 0.95, 0);
    ctx.bezierCurveTo(-s * 0.45, -s * 0.72, s * 0.48, -s * 0.76, s * 0.92, -s * 0.2);
    ctx.quadraticCurveTo(s * 0.98, -s * 0.08, s * 0.68, 0); // 上瓣收进缺口
    ctx.quadraticCurveTo(s * 0.98, s * 0.08, s * 0.92, s * 0.2); // 缺口展开下瓣
    ctx.bezierCurveTo(s * 0.48, s * 0.76, -s * 0.45, s * 0.72, -s * 0.95, 0);
    ctx.closePath();
    ctx.fill();

    // 淡雅中脉高光
    if (!isBack) {
      ctx.strokeStyle = 'rgba(255,255,255,0.28)';
      ctx.lineWidth = Math.max(0.6, s * 0.07);
      ctx.beginPath();
      ctx.moveTo(-s * 0.7, 0);
      ctx.lineTo(s * 0.48, 0);
      ctx.stroke();
    }
    ctx.restore();
  }

  /** 披针形秋叶（带叶柄与主/侧叶脉） */
  function drawPointedLeaf(x, y, rot, size, color, alpha, vein, flipCos) {
    const s = size;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, Math.max(0.28, Math.abs(flipCos)));
    ctx.globalAlpha = alpha;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.quadraticCurveTo(s * 0.22, -s * 0.64, -s * 0.62, -s * 0.16);
    ctx.quadraticCurveTo(-s * 0.92, -s * 0.04, -s * 0.94, 0);
    ctx.quadraticCurveTo(-s * 0.92, s * 0.04, -s * 0.62, s * 0.16);
    ctx.quadraticCurveTo(s * 0.22, s * 0.64, s, 0);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = vein;
    ctx.lineWidth = Math.max(0.7, s * 0.075);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-s * 1.08, 0); ctx.lineTo(s * 0.84, 0);
    ctx.moveTo(-s * 0.36, 0); ctx.lineTo(-s * 0.14, -s * 0.28);
    ctx.moveTo(-s * 0.36, 0); ctx.lineTo(-s * 0.14, s * 0.28);
    ctx.moveTo(s * 0.06, 0); ctx.lineTo(s * 0.24, -s * 0.24);
    ctx.moveTo(s * 0.06, 0); ctx.lineTo(s * 0.24, s * 0.24);
    ctx.stroke();

    ctx.fillStyle = 'rgba(255,255,255,0.18)';
    ctx.beginPath();
    ctx.moveTo(s * 0.8, 0);
    ctx.quadraticCurveTo(s * 0.15, -s * 0.42, -s * 0.48, -s * 0.1);
    ctx.quadraticCurveTo(s * 0.12, -s * 0.12, s * 0.8, 0);
    ctx.fill();
    ctx.restore();
  }

  /** 银杏扇形叶（带浅裂口与放射状叶脉） */
  function drawGinkgoLeaf(x, y, rot, size, color, alpha, vein, flipCos) {
    const s = size * 0.95;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, Math.max(0.28, Math.abs(flipCos)));
    ctx.globalAlpha = alpha;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-s * 0.72, 0);
    ctx.quadraticCurveTo(-s * 0.1, -s * 0.72, s * 0.68, -s * 0.62);
    ctx.quadraticCurveTo(s * 0.92, -s * 0.24, s * 0.54, 0); // 扇顶浅裂口
    ctx.quadraticCurveTo(s * 0.92, s * 0.24, s * 0.68, s * 0.62);
    ctx.quadraticCurveTo(-s * 0.1, s * 0.72, -s * 0.72, 0);
    ctx.closePath();
    ctx.fill();

    // 叶柄与放射脉
    ctx.strokeStyle = vein;
    ctx.lineWidth = Math.max(0.7, s * 0.07);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-s * 1.12, 0); ctx.lineTo(-s * 0.68, 0);
    ctx.moveTo(-s * 0.68, 0); ctx.lineTo(s * 0.52, -s * 0.36);
    ctx.moveTo(-s * 0.68, 0); ctx.lineTo(s * 0.42, 0);
    ctx.moveTo(-s * 0.68, 0); ctx.lineTo(s * 0.52, s * 0.36);
    ctx.stroke();
    ctx.restore();
  }

  /** 五角枫叶（带尖裂瓣、叶柄与掌状叶脉） */
  function drawMapleLeaf(x, y, rot, size, color, alpha, vein, flipCos) {
    const s = size * 1.02;
    ctx.save();
    ctx.translate(x, y);
    ctx.rotate(rot);
    ctx.scale(1, Math.max(0.28, Math.abs(flipCos)));
    ctx.globalAlpha = alpha;

    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(0, -s * 0.96);
    ctx.lineTo(s * 0.18, -s * 0.42);
    ctx.lineTo(s * 0.72, -s * 0.56);
    ctx.lineTo(s * 0.46, -s * 0.1);
    ctx.lineTo(s * 0.88, s * 0.12);
    ctx.lineTo(s * 0.36, s * 0.3);
    ctx.lineTo(s * 0.44, s * 0.64);
    ctx.lineTo(0, s * 0.42);
    ctx.lineTo(-s * 0.44, s * 0.64);
    ctx.lineTo(-s * 0.36, s * 0.3);
    ctx.lineTo(-s * 0.88, s * 0.12);
    ctx.lineTo(-s * 0.46, -s * 0.1);
    ctx.lineTo(-s * 0.72, -s * 0.56);
    ctx.lineTo(-s * 0.18, -s * 0.42);
    ctx.closePath();
    ctx.fill();

    ctx.strokeStyle = vein;
    ctx.lineWidth = Math.max(0.65, s * 0.065);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(0, s * 0.88); ctx.lineTo(0, -s * 0.72);
    ctx.moveTo(0, s * 0.2); ctx.lineTo(s * 0.52, -s * 0.36);
    ctx.moveTo(0, s * 0.2); ctx.lineTo(-s * 0.52, -s * 0.36);
    ctx.moveTo(0, s * 0.28); ctx.lineTo(s * 0.58, s * 0.08);
    ctx.moveTo(0, s * 0.28); ctx.lineTo(-s * 0.58, s * 0.08);
    ctx.stroke();
    ctx.restore();
  }

  /** 播放栏上缘的自然起伏积雪带 */
  function drawSnowDrift(g, depth, P) {
    if (depth < 0.5) return;
    const grad = ctx.createLinearGradient(0, g - depth * 1.6, 0, g);
    grad.addColorStop(0, P.snowBankTop);
    grad.addColorStop(1, P.snowBankBot);
    ctx.fillStyle = grad;
    ctx.beginPath();
    ctx.moveTo(0, g);
    const step = 48;
    for (let x = 0; x <= width + step; x += step) {
      const wave = Math.sin(x * 0.008) * 0.35 + Math.sin(x * 0.021 + 1.4) * 0.2;
      const h = Math.max(0.5, depth * (0.85 + wave));
      ctx.lineTo(x, g - h);
    }
    ctx.lineTo(width, g);
    ctx.closePath();
    ctx.fill();
  }

  function rainSplash(x, g, wind) {
    const n = 2 + ((Math.random() * 2) | 0);
    for (let i = 0; i < n; i++) {
      hits.push({
        type: 'rain-drop',
        x, y: g - 1,
        vx: (Math.random() - 0.5) * 120 - wind * 0.6,
        vy: -(55 + Math.random() * 105),
        life: 0.34 + Math.random() * 0.1
      });
    }
    hits.push({
      type: 'rain-ripple',
      x, y: g,
      w: 11 + Math.random() * 10,
      life: 0.48, max: 0.48
    });
    rainMist = Math.min(1, rainMist + 0.012);
  }

  function resizeParticles() {
    const target = Math.max(8, Math.round((FX_COUNTS[fxMode] || 40) * quality));
    if (particles.length > target) particles.length = target;
    else while (particles.length < target) particles.push(spawn(fxMode, false));
  }

  function frame(t) {
    rafId = requestAnimationFrame(frame);

    if (lastT) {
      const rawDt = t - lastT;
      fpsAccum += rawDt;
      fpsSamples++;
      if (fpsSamples >= 120) {
        const avgFps = 1000 / (fpsAccum / fpsSamples);
        fpsAccum = 0;
        fpsSamples = 0;
        if (avgFps < 30 && quality > 0.3) {
          quality = 0.3;
          lock30 = true;
          resizeParticles();
          document.documentElement.classList.add('low-perf');
        } else if (avgFps < 44 && quality > 0.55) {
          quality = 0.55;
          resizeParticles();
        }
      }
      if (lock30 && (++frameSkip & 1)) return;
    }

    const dt = Math.min(0.05, (t - lastT) / 1000 || 0.016);
    lastT = t;

    const g = groundY || height;
    const mode = fxMode;
    const P = palette();
    const wind = Math.sin(t / 2800) * 18 + Math.sin(t / 950) * 6;

    ctx.clearRect(0, 0, width, height);

    // 下雨：播放栏上缘淡淡湿润水雾
    if (mode === 'rain' && rainMist > 0.05) {
      rainMist = Math.max(0.18, rainMist - dt * 0.06);
      const mg = ctx.createLinearGradient(0, g - 10, 0, g);
      mg.addColorStop(0, P.rain(0));
      mg.addColorStop(1, P.rain(0.16 * rainMist));
      ctx.fillStyle = mg;
      ctx.fillRect(0, g - 10, width, 10);
    }

    // 下雪：播放栏上缘极淡薄霜光晕（克制通透，不遮挡操作区）
    if (mode === 'snow' && snowDepth > 0.3) {
      snowDepth = Math.max(0.6, snowDepth - dt * 0.025);
      drawSnowDrift(g, Math.min(3.4, snowDepth), P);
    }

    const glowSprite = mode === 'snow' ? getGlowSprite(P.dark) : null;
    const fireflySprites = mode === 'firefly' ? getFireflySprites(P) : null;

    for (const p of particles) {
      if (mode === 'rain') {
        const dx = wind * 1.6 * p.z * dt;
        const dy = p.sp * dt;
        p.x += dx;
        p.y += dy;
        const tx = p.x - wind * 0.13 * p.z;
        const ty = p.y - p.len;
        const grad = ctx.createLinearGradient(tx, ty, p.x, p.y);
        grad.addColorStop(0, P.rain(0));
        grad.addColorStop(0.75, P.rain(p.a));
        grad.addColorStop(1, P.rainHead(Math.min(1, p.a * 1.35)));
        ctx.strokeStyle = grad;
        ctx.lineWidth = p.w;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(tx, ty);
        ctx.lineTo(p.x, p.y);
        ctx.stroke();
        if (p.y >= g) {
          if (p.z > 0.75) rainSplash(p.x, g, wind);
          respawn(p, mode);
        }
      } else if (mode === 'snow') {
        // 反重力对话风格飘雪：轻盈缓降 + 双频柔和摆荡 + 上下边缘淡入融化
        const phase = t * 0.00085 * (p.freq || 0.6) + p.ph;
        p.y += (p.sp + Math.cos(phase * 1.3) * 2.2) * dt;
        p.x += (wind * 0.2 + (p.drift || 0)) * dt;
        if (p.x < -80) p.x += width + 160;
        else if (p.x > width + 80) p.x -= width + 160;
        const sway = Math.sin(phase) * p.sw + Math.sin(phase * 0.47 + 1.1) * (p.sw * 0.35);
        const px = p.x + sway;

        // 顶部柔和淡入、靠近播放栏轻柔融化淡出
        const fadeIn = p.y < 52 ? Math.max(0, (p.y + 24) / 76) : 1;
        const fadeOut = (g - p.y) < 56 ? Math.max(0, (g - p.y) / 56) : 1;
        const twinkle = 0.72 + 0.28 * Math.sin(t * 0.0018 + p.ph * 2.3);
        const alpha = p.a * fadeIn * fadeOut * twinkle;

        if (alpha > 0.01) {
          if (p.kind === 'bokeh') {
            ctx.save();
            ctx.globalAlpha = alpha;
            ctx.drawImage(glowSprite, px - p.r, p.y - p.r, p.r * 2, p.r * 2);
            ctx.restore();
          } else if (p.kind === 'crystal') {
            p.rot += p.vr * dt;
            // 外圈微弱柔光 + 精致六角冰晶
            ctx.save();
            ctx.globalAlpha = alpha * 0.35;
            const halo = p.r * 3.6;
            ctx.drawImage(glowSprite, px - halo / 2, p.y - halo / 2, halo, halo);
            ctx.restore();
            drawSnowCrystal(px, p.y, p.r, p.rot, P.snow(alpha));
          } else if (p.kind === 'mid') {
            ctx.save();
            ctx.globalAlpha = alpha;
            const sz = p.r * 3.8;
            ctx.drawImage(glowSprite, px - sz / 2, p.y - sz / 2, sz, sz);
            ctx.restore();
          } else {
            ctx.fillStyle = P.snow(alpha);
            ctx.beginPath();
            ctx.arc(px, p.y, p.r, 0, Math.PI * 2);
            ctx.fill();
          }
        }

        if (p.y >= g) {
          if (p.kind !== 'bokeh') snowDepth = Math.min(3.4, snowDepth + 0.025);
          respawn(p, mode);
        }
      } else if (mode === 'sakura') {
        const glide = Math.sin(t * 0.0011 * (p.freq || 1) + p.ph);
        p.y += (p.sp * (0.82 + 0.26 * Math.abs(Math.cos(t * 0.0011 * (p.freq || 1) + p.ph)))) * dt;
        p.x += (wind * 0.4 * p.z + glide * p.sw * 0.55) * dt;
        if (p.x < -50) p.x += width + 100;
        else if (p.x > width + 50) p.x -= width + 100;
        p.rot += p.vr * dt;
        p.flip += p.vf * dt;
        const fc = Math.cos(p.flip);
        const pal = P.sakura[p.ci % P.sakura.length];
        const fadeIn = p.y < 40 ? Math.max(0, (p.y + 24) / 64) : 1;
        drawSakuraPetal(p.x, p.y, p.rot + glide * 0.52, p.s, pal, p.a * fadeIn, fc);
        if (p.y >= g) {
          hits.push({
            type: 'sakura', x: p.x, y: g - 2,
            rot: p.rot, s: p.s, ci: p.ci, fc,
            vx: (Math.random() - 0.5) * 20 + wind * 0.25,
            life: 2.0
          });
          respawn(p, mode);
        }
      } else if (mode === 'leaf') {
        // 真实摆荡飘落：水平极值处微顿翻转再滑落，支持五角枫叶 / 银杏叶 / 披针秋叶
        const swingAngle = Math.sin(t * 0.0013 * p.freq + p.ph);
        const verticalFactor = 0.65 + 0.45 * Math.abs(Math.cos(t * 0.0013 * p.freq + p.ph));
        p.y += p.sp * verticalFactor * dt;
        p.x += (wind * 0.35 + swingAngle * p.sw * 0.85) * dt;
        if (p.x < -60) p.x += width + 120;
        else if (p.x > width + 60) p.x -= width + 120;
        p.rot += p.vr * dt;
        p.flip += p.vf * dt;
        const fc = Math.cos(p.flip);
        const angle = p.rot + swingAngle * 0.68;
        const col = p.shape === 'ginkgo'
          ? P.ginkgo[p.ci % P.ginkgo.length]
          : P.leaf[p.ci % P.leaf.length];
        const fadeIn = p.y < 44 ? Math.max(0, (p.y + 24) / 68) : 1;
        if (p.shape === 'maple') drawMapleLeaf(p.x, p.y, angle, p.s, col, p.a * fadeIn, P.vein, fc);
        else if (p.shape === 'ginkgo') drawGinkgoLeaf(p.x, p.y, angle, p.s, col, p.a * fadeIn, P.vein, fc);
        else drawPointedLeaf(p.x, p.y, angle, p.s, col, p.a * fadeIn, P.vein, fc);
        if (p.y >= g) {
          hits.push({
            type: 'leaf', x: p.x, y: g - 2,
            rot: angle, s: p.s, shape: p.shape, ci: p.ci, fc,
            vx: 8 + Math.random() * 16 + wind * 0.22,
            life: 2.2
          });
          respawn(p, mode);
        }
      } else if (mode === 'firefly') {
        p.x += (p.vx + Math.sin(t * 0.00065 + p.ph) * 14 + wind * 0.14) * dt;
        p.y += (p.vy + Math.cos(t * 0.00085 + p.ph) * 8) * dt;
        if (p.x < -30) p.x = width + 20;
        else if (p.x > width + 30) p.x = -20;
        if (p.y < -30 || p.y > g + 20) respawn(p, mode);

        const pulse = 0.22 + 0.78 * (0.5 + 0.5 * Math.sin(t * 0.0018 * p.pulseSp + p.pulsePh));
        const fp = P.firefly[p.ci % P.firefly.length];
        const sprite = fireflySprites[p.ci % fireflySprites.length];
        const gr = p.glowR * (0.78 + 0.36 * pulse);

        ctx.save();
        ctx.globalAlpha = pulse;
        ctx.drawImage(sprite, p.x - gr, p.y - gr, gr * 2, gr * 2);
        ctx.fillStyle = fp.core;
        ctx.beginPath();
        ctx.arc(p.x, p.y, p.r * (0.78 + 0.24 * pulse), 0, Math.PI * 2);
        ctx.fill();
        ctx.restore();
      }
    }

    // 命中播放栏上缘的交互粒子
    for (let i = hits.length - 1; i >= 0; i--) {
      const h = hits[i];
      h.life -= dt;
      if (h.life <= 0) { hits.splice(i, 1); continue; }

      if (h.type === 'rain-drop') {
        h.vy += 640 * dt;
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        ctx.fillStyle = P.rainHead(Math.min(0.8, h.life * 2.2));
        ctx.beginPath();
        ctx.arc(h.x, h.y, 1.25, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'rain-ripple') {
        const k = 1 - h.life / h.max;
        const rx = 3 + k * h.w;
        ctx.strokeStyle = P.rain((h.life / h.max) * 0.58);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(h.x, h.y, rx, rx * 0.28, 0, Math.PI, Math.PI * 2);
        ctx.stroke();
      } else if (h.type === 'flake') {
        ctx.fillStyle = P.snow(Math.min(0.7, h.life * 0.45));
        ctx.beginPath();
        ctx.ellipse(h.x, h.y, h.r * 1.8, h.r * 0.5, 0, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'bounce') {
        h.vy += 320 * dt;
        h.x += h.vx * dt;
        h.y += h.vy * dt;
        ctx.fillStyle = P.snow(Math.min(0.75, h.life * 1.6));
        ctx.beginPath();
        ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2);
        ctx.fill();
      } else if (h.type === 'sakura') {
        h.x += h.vx * dt;
        h.vx *= 0.985;
        h.rot += 0.35 * dt;
        const pal = P.sakura[h.ci % P.sakura.length];
        drawSakuraPetal(h.x, h.y, h.rot, h.s, pal, Math.min(0.82, h.life * 0.42), h.fc);
      } else if (h.type === 'leaf') {
        h.x += h.vx * dt;
        h.vx *= 0.982;
        h.rot += 0.45 * dt;
        const col = h.shape === 'ginkgo'
          ? P.ginkgo[h.ci % P.ginkgo.length]
          : P.leaf[h.ci % P.leaf.length];
        const a = Math.min(0.84, h.life * 0.45);
        if (h.shape === 'maple') drawMapleLeaf(h.x, h.y, h.rot, h.s, col, a, P.vein, h.fc);
        else if (h.shape === 'ginkgo') drawGinkgoLeaf(h.x, h.y, h.rot, h.s, col, a, P.vein, h.fc);
        else drawPointedLeaf(h.x, h.y, h.rot, h.s, col, a, P.vein, h.fc);
      }
    }
  }

  function applyWeatherFx(mode) {
    if (!FX_MODES.some(m => m.id === mode)) mode = 'none';
    fxMode = mode;
    cancelAnimationFrame(rafId);
    rafId = 0;
    hits = [];
    snowDepth = 0;
    rainMist = 0;
    pausedByHidden = false;
    quality = 1;
    lock30 = false;
    frameSkip = 0;
    fpsSamples = 0;
    fpsAccum = 0;
    document.documentElement.classList.remove('low-perf');

    if (mode === 'none') {
      if (canvas && ctx) ctx.clearRect(0, 0, width, height);
      return;
    }

    ensureCanvas();
    updateGround();
    particles = Array.from({ length: FX_COUNTS[mode] || 40 }, () => spawn(mode, true));
    lastT = performance.now();
    if (!document.hidden) rafId = requestAnimationFrame(frame);
  }

  function setWeatherFx(mode) {
    Store.setSetting('weatherFx', mode);
    applyWeatherFx(mode);
    $$('.fx-card').forEach(c => c.classList.toggle('active', c.dataset.fx === mode));
    const m = FX_MODES.find(x => x.id === mode);
    showToast('动态效果：' + (m ? m.name : mode));
  }

  return { FX_MODES, applyWeatherFx, setWeatherFx, getMode: () => fxMode };
})();
