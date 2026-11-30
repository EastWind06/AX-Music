/**
 * 动态天气/氛围效果模块（下雨 / 下雪 / 樱花 / 落叶）
 * 粒子落到播放栏上缘产生溅射/积雪/停歇交互，支持低配机自动降级
 */
window.AmbientFX = (() => {
  const { $, $$, showToast } = window.UIUtils;

  const FX_MODES = [
    { id: 'none', name: '无', icon: '⚪', desc: '关闭动态效果' },
    { id: 'rain', name: '下雨', icon: '🌧', desc: '雨滴斜落，在播放栏上缘溅起水花' },
    { id: 'snow', name: '下雪', icon: '❄', desc: '雪花三层景深飘落，远处细密、近处有失焦光斑，落到播放栏上缘慢慢消融' },
    { id: 'sakura', name: '樱花', icon: '🌸', desc: '粉色花瓣翻滚飘舞，翻转时有立体明暗，落到播放栏上缘打旋停歇' },
    { id: 'leaf', name: '落叶', icon: '🍂', desc: '落叶打着旋飘下，落在播放栏上缘翻滚停留' }
  ];

  const FX_COUNTS = { rain: 70, snow: 70, sakura: 34, leaf: 14 };
  let fxCanvas = null, fxCtx = null, fxMode = 'none';
  let fxParticles = [], fxHits = [], fxRaf = 0, fxLastT = 0;
  let fxSnowDepth = 0;
  let fxQuality = 1, fxLock30 = false, fxFrameSkip = 0, fxFpsSamples = 0, fxFpsAccum = 0;

  function fxGround() {
    const bar = $('#playerbar');
    if (!bar) return innerHeight;
    const r = bar.getBoundingClientRect();
    return r.top > 0 ? r.top : innerHeight;
  }

  function ensureFxCanvas() {
    if (fxCanvas) return;
    fxCanvas = document.createElement('canvas');
    fxCanvas.id = 'weatherFx';
    fxCanvas.style.cssText = 'position:fixed;inset:0;pointer-events:none;z-index:85;';
    document.body.appendChild(fxCanvas);
    fxCtx = fxCanvas.getContext('2d');
    const resize = () => { fxCanvas.width = innerWidth; fxCanvas.height = innerHeight; };
    resize();
    window.addEventListener('resize', resize);
  }

  function fxMixWhite(hex, k) {
    try {
      const n = parseInt(hex.slice(1), 16);
      const f = v => Math.round(v * (1 - k) + 255 * k);
      return `rgb(${f((n >> 16) & 255)},${f((n >> 8) & 255)},${f(n & 255)})`;
    } catch (_) { return '#ffffff'; }
  }

  // 调色板缓存：按主题只构建一次，避免每帧重建对象
  let fxPal = null;
  let fxPalTheme = '';

  function buildPalette(theme) {
    const dark = theme === 'dark';
    return dark ? {
      dark: true,
      rain: a => `rgba(174, 202, 236, ${a})`,
      snow: a => `rgba(255, 255, 255, ${a})`,
      leaf: ['#c98a3d', '#b9552f', '#d8a94e', '#8f9a3f', '#a86f43', '#cf6b35'],
      sakura: ['#f6a5c2', '#f8bccf', '#f191b2', '#fdd3e0'],
      vein: 'rgba(110, 66, 28, .55)'
    } : {
      dark: false,
      rain: a => `rgba(59, 104, 176, ${Math.min(1, a * 1.25)})`,
      snow: a => `rgba(88, 128, 186, ${Math.min(1, a * 1.1)})`,
      leaf: ['#b06a1c', '#96431d', '#ad7714', '#67711b', '#84502a', '#a04a1a'],
      sakura: ['#d9718f', '#c95f86', '#e39ab6', '#b95177'],
      vein: 'rgba(88, 50, 16, .65)'
    };
  }

  function fxPalette() {
    const theme = document.documentElement.dataset.theme || '';
    if (fxPal && fxPalTheme === theme) return fxPal;
    fxPalTheme = theme;
    fxPal = buildPalette(theme);
    return fxPal;
  }

  function fxSpawn(mode, first) {
    const y0 = first ? Math.random() * innerHeight * 0.9 : -40;
    if (mode === 'rain') return {
      x: Math.random() * (innerWidth + 160) - 80, y: y0,
      len: 11 + Math.random() * 14, sp: 780 + Math.random() * 460, a: .26 + Math.random() * .3
    };
    if (mode === 'snow') {
      const z = Math.random();
      if (z > .92) {
        return {
          x: Math.random() * innerWidth, y: y0, kind: 'bokeh',
          r: 20 + Math.random() * 34, sp: 10 + Math.random() * 14,
          ph: Math.random() * 6.28, sw: 30 + Math.random() * 44, a: .05 + Math.random() * .09
        };
      }
      if (z > .68) {
        return {
          x: Math.random() * innerWidth, y: y0, kind: 'mid',
          r: 2 + Math.random() * 1.8, sp: 24 + Math.random() * 22,
          ph: Math.random() * 6.28, sw: 14 + Math.random() * 20, a: .55 + Math.random() * .3
        };
      }
      return {
        x: Math.random() * innerWidth, y: y0, kind: 'far',
        r: .8 + Math.random() * 1.3, sp: 15 + Math.random() * 18,
        ph: Math.random() * 6.28, sw: 5 + Math.random() * 9, a: .3 + Math.random() * .4
      };
    }
    if (mode === 'sakura') {
      const hues = fxPalette().sakura;
      const z = .35 + Math.random() * .65;
      const c = hues[(Math.random() * hues.length) | 0];
      return {
        x: Math.random() * innerWidth, y: y0, z,
        sp: (20 + Math.random() * 26) * z, ph: Math.random() * 6.28,
        sw: (22 + Math.random() * 40) * z,
        rot: Math.random() * 6.28, vr: (Math.random() - .5) * 1.6,
        flip: Math.random() * 6.28, vf: .5 + Math.random() * 1.2,
        s: (4 + Math.random() * 7) * z, c, hi: fxMixWhite(c, .5), a: .55 + z * .4
      };
    }
    const hues = fxPalette().leaf;
    return {
      x: Math.random() * innerWidth, y: y0,
      sp: 36 + Math.random() * 40, ph: Math.random() * 6.28, sw: 42 + Math.random() * 58,
      rot: Math.random() * 6.28, vr: (Math.random() - .5) * 2.4,
      s: 6.5 + Math.random() * 5.5, c: hues[(Math.random() * hues.length) | 0], a: .92
    };
  }

  function fxRespawn(p, mode) {
    p.y = -40;
    p.x = mode === 'rain' ? Math.random() * (innerWidth + 160) - 80 : Math.random() * innerWidth;
  }

  function drawLeaf(ctx, x, y, rot, size, color, alpha, vein) {
    const s = size;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(rot); ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(s, 0);
    ctx.quadraticCurveTo(s * .18, -s * .68, -s * .62, -s * .16);
    ctx.quadraticCurveTo(-s * .92, -s * .05, -s * .92, 0);
    ctx.quadraticCurveTo(-s * .92, s * .05, -s * .62, s * .16);
    ctx.quadraticCurveTo(s * .18, s * .68, s, 0);
    ctx.fill();
    ctx.strokeStyle = vein || 'rgba(110, 66, 28, .55)';
    ctx.lineWidth = Math.max(.7, s * .09);
    ctx.lineCap = 'round';
    ctx.beginPath();
    ctx.moveTo(-s * .92, 0); ctx.lineTo(s * .82, 0);
    ctx.moveTo(-s * .42, 0); ctx.lineTo(-s * .2, -s * .3);
    ctx.moveTo(-s * .42, 0); ctx.lineTo(-s * .2, s * .3);
    ctx.moveTo(-s * .02, 0); ctx.lineTo(s * .14, -s * .26);
    ctx.moveTo(-s * .02, 0); ctx.lineTo(s * .14, s * .26);
    ctx.stroke();
    ctx.fillStyle = 'rgba(255, 255, 255, .22)';
    ctx.beginPath();
    ctx.moveTo(s * .78, 0);
    ctx.quadraticCurveTo(s * .12, -s * .42, -s * .5, -s * .1);
    ctx.quadraticCurveTo(s * .1, -s * .12, s * .78, 0);
    ctx.fill();
    ctx.restore();
  }

  function drawPetal(ctx, x, y, rot, size, color, alpha, flip, hi) {
    const s = size;
    ctx.save();
    ctx.translate(x, y); ctx.rotate(rot);
    ctx.scale(flip == null ? 1 : Math.max(.16, flip), 1);
    ctx.globalAlpha = alpha;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(-s, 0);
    ctx.quadraticCurveTo(-s * .45, -s * .82, s * .28, -s * .64);
    ctx.quadraticCurveTo(s * .78, -s * .42, s * .96, -s * .1);
    ctx.quadraticCurveTo(s * 1.02, s * .02, s * .84, s * .1);
    ctx.quadraticCurveTo(s * .34, s * .16, -s * .12, s * .13);
    ctx.quadraticCurveTo(-s * .62, s * .1, -s, 0);
    ctx.fill();
    if (hi) {
      ctx.fillStyle = hi;
      ctx.beginPath();
      ctx.moveTo(-s * .55, -s * .1);
      ctx.quadraticCurveTo(-s * .2, -s * .6, s * .3, -s * .5);
      ctx.quadraticCurveTo(s * .6, -s * .34, s * .72, -s * .16);
      ctx.quadraticCurveTo(s * .3, -s * .32, -s * .2, -s * .26);
      ctx.quadraticCurveTo(-s * .45, -s * .18, -s * .55, -s * .1);
      ctx.fill();
      ctx.fillStyle = 'rgba(120, 30, 60, .16)';
      ctx.beginPath();
      ctx.moveTo(s * .8, s * .07);
      ctx.quadraticCurveTo(s * .3, s * .13, -s * .1, s * .11);
      ctx.quadraticCurveTo(-s * .5, s * .08, -s * .72, s * .02);
      ctx.quadraticCurveTo(s * .2, s * .06, s * .8, s * .07);
      ctx.fill();
    }
    ctx.restore();
  }

  function fxRainHit(x, g, wind) {
    const n = 2 + (Math.random() * 2 | 0);
    for (let i = 0; i < n; i++) {
      fxHits.push({ type: 'rain-drop', x, y: g - 1, vx: (Math.random() - .5) * 130 - wind, vy: -(60 + Math.random() * 110), life: .38 });
    }
    fxHits.push({ type: 'rain-ripple', x, y: g, w: 10 + Math.random() * 8, life: .5, max: .5 });
  }

  function fxResizeParticles() {
    const target = Math.max(6, Math.round((FX_COUNTS[fxMode] || 40) * fxQuality));
    if (fxParticles.length > target) fxParticles.length = target;
    else while (fxParticles.length < target) fxParticles.push(fxSpawn(fxMode, false));
  }

  function fxFrame(t) {
    fxRaf = requestAnimationFrame(fxFrame);
    if (fxLastT) {
      fxFpsAccum += (t - fxLastT); fxFpsSamples++;
      if (fxFpsSamples >= 120) {
        const avgFps = 1000 / (fxFpsAccum / fxFpsSamples);
        fxFpsAccum = 0; fxFpsSamples = 0;
        if (avgFps < 30 && fxQuality > .25) {
          fxQuality = .25; fxLock30 = true; fxResizeParticles();
          document.documentElement.classList.add('low-perf');
        } else if (avgFps < 42 && fxQuality > .5) {
          fxQuality = .5; fxResizeParticles();
        }
      }
      if (fxLock30 && (++fxFrameSkip & 1)) return;
    }
    const dt = Math.min(.05, (t - fxLastT) / 1000 || .016);
    fxLastT = t;
    const g = fxGround(), ctx = fxCtx, mode = fxMode;
    const P = fxPalette();
    ctx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
    const wind = Math.sin(t / 2400) * 16 + Math.sin(t / 800) * 5;

    if (mode === 'snow' && fxSnowDepth > .4) {
      fxSnowDepth = Math.max(0, fxSnowDepth - dt * .04);
      const sg = ctx.createLinearGradient(0, g - fxSnowDepth, 0, g);
      sg.addColorStop(0, P.snow(.34));
      sg.addColorStop(1, P.snow(.1));
      ctx.fillStyle = sg;
      ctx.fillRect(0, g - fxSnowDepth, fxCanvas.width, fxSnowDepth);
    }

    for (const p of fxParticles) {
      if (mode === 'rain') {
        p.y += p.sp * dt; p.x += wind * 1.7 * dt;
        ctx.strokeStyle = P.rain(p.a);
        ctx.lineWidth = 1.3;
        ctx.lineCap = 'round';
        ctx.beginPath();
        ctx.moveTo(p.x, p.y);
        ctx.lineTo(p.x - wind * .14, p.y - p.len);
        ctx.stroke();
        if (p.y >= g) { fxRainHit(p.x, g, wind); fxRespawn(p, mode); }
      } else if (mode === 'snow') {
        p.y += p.sp * dt;
        p.x += wind * .3 * dt;
        if (p.x < -80) p.x += innerWidth + 120; else if (p.x > innerWidth + 80) p.x -= innerWidth + 120;
        const sway = Math.sin(t / 1000 + p.ph) * p.sw;
        if (p.kind === 'bokeh') {
          // 渐变对象缓存复用：以 (0,0) 为中心创建，绘制时 translate 到粒子位置（主题切换才重建）
          if (!p.gr || p.grTheme !== fxPalTheme) {
            const g = ctx.createRadialGradient(0, 0, 0, 0, 0, p.r);
            g.addColorStop(0, P.snow(p.a * 1.6));
            g.addColorStop(.55, P.snow(p.a));
            g.addColorStop(1, P.snow(0));
            p.gr = g;
            p.grTheme = fxPalTheme;
          }
          ctx.save();
          ctx.translate(p.x + sway, p.y);
          ctx.fillStyle = p.gr;
          ctx.beginPath(); ctx.arc(0, 0, p.r, 0, Math.PI * 2); ctx.fill();
          ctx.restore();
        } else {
          const tw = p.kind === 'far' ? .7 + .3 * Math.sin(t / 320 + p.ph * 3.1) : 1;
          ctx.fillStyle = P.snow(p.a * tw);
          ctx.beginPath(); ctx.arc(p.x + sway, p.y, p.r, 0, Math.PI * 2); ctx.fill();
          if (p.kind === 'mid') {
            ctx.fillStyle = P.snow(p.a * .3);
            ctx.beginPath(); ctx.arc(p.x + sway, p.y, p.r * 1.9, 0, Math.PI * 2); ctx.fill();
          }
        }
        if (p.y >= g) {
          if (p.kind !== 'bokeh') {
            fxSnowDepth = Math.min(5, fxSnowDepth + .045);
            fxHits.push({ type: 'flake', x: p.x + sway, y: g - 1, r: Math.min(p.r, 2.5), life: 1.2 + Math.random() });
            if (p.kind === 'mid') fxHits.push({ type: 'bounce', x: p.x + sway, y: g - 1, vx: (Math.random() - .5) * 30, vy: -(12 + Math.random() * 20), r: p.r * .6, life: .45 });
          }
          fxRespawn(p, mode);
        }
      } else if (mode === 'sakura') {
        p.y += (p.sp + Math.sin(t / 1000 + p.ph) * 8) * dt;
        const sway = Math.sin(t / 1200 + p.ph) * p.sw;
        p.rot += p.vr * dt;
        p.flip += p.vf * dt;
        const fw = Math.max(.16, Math.abs(Math.cos(p.flip)));
        drawPetal(ctx, p.x + sway, p.y, p.rot + Math.sin(t / 800 + p.ph) * .6, p.s * 1.9, p.c, p.a, fw, p.hi);
        if (p.y >= g) {
          fxHits.push({ type: 'sakura', x: p.x + sway, y: g - 2, rot: p.rot, s: p.s * 1.9, c: p.c, hi: p.hi, flip: fw, life: 2.4, vx: (Math.random() - .5) * 30 });
          fxRespawn(p, mode);
        }
      } else if (mode === 'leaf') {
        p.y += (p.sp + Math.sin(t / 900 + p.ph) * 12) * dt;
        const sway = Math.sin(t / 1100 + p.ph) * p.sw;
        p.rot += p.vr * dt;
        drawLeaf(ctx, p.x + sway, p.y, p.rot + Math.sin(t / 700 + p.ph) * .7, p.s * 1.5, p.c, p.a, P.vein);
        if (p.y >= g) {
          fxHits.push({ type: 'leaf', x: p.x + sway, y: g - 2, rot: p.rot, s: p.s * 1.5, c: p.c, life: 2.6, vx: 14 + Math.random() * 22 });
          fxRespawn(p, mode);
        }
      }
    }

    for (let i = fxHits.length - 1; i >= 0; i--) {
      const h = fxHits[i];
      h.life -= dt;
      if (h.life <= 0) { fxHits.splice(i, 1); continue; }
      if (h.type === 'rain-drop') {
        h.vy += 620 * dt; h.x += h.vx * dt; h.y += h.vy * dt;
        ctx.fillStyle = P.rain(Math.min(.75, h.life * 2));
        ctx.beginPath(); ctx.arc(h.x, h.y, 1.2, 0, Math.PI * 2); ctx.fill();
      } else if (h.type === 'rain-ripple') {
        const k = 1 - h.life / h.max;
        ctx.strokeStyle = P.rain((h.life / h.max) * .6);
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.ellipse(h.x, h.y, 3 + k * h.w, (3 + k * h.w) * .3, 0, Math.PI, Math.PI * 2);
        ctx.stroke();
      } else if (h.type === 'flake') {
        ctx.fillStyle = P.snow(Math.min(.75, h.life * .55));
        ctx.beginPath(); ctx.ellipse(h.x, h.y, h.r * 1.6, h.r * .55, 0, 0, Math.PI * 2); ctx.fill();
      } else if (h.type === 'bounce') {
        h.vy += 320 * dt; h.x += h.vx * dt; h.y += h.vy * dt;
        ctx.fillStyle = P.snow(Math.min(.8, h.life * 1.6));
        ctx.beginPath(); ctx.arc(h.x, h.y, h.r, 0, Math.PI * 2); ctx.fill();
      } else if (h.type === 'sakura') {
        h.x += h.vx * dt; h.rot += .4 * dt;
        drawPetal(ctx, h.x, h.y, h.rot, h.s, h.c, Math.min(.85, h.life * .45), h.flip, h.hi);
      } else if (h.type === 'leaf') {
        h.x += h.vx * dt; h.rot += .6 * dt;
        drawLeaf(ctx, h.x, h.y, h.rot, h.s, h.c, Math.min(.85, h.life * .5), P.vein);
      }
    }
  }

  function applyWeatherFx(mode) {
    if (!FX_MODES.some(m => m.id === mode)) mode = 'none';
    fxMode = mode;
    cancelAnimationFrame(fxRaf); fxRaf = 0; fxHits = []; fxSnowDepth = 0;
    fxQuality = 1; fxLock30 = false; fxFrameSkip = 0; fxFpsSamples = 0; fxFpsAccum = 0;
    document.documentElement.classList.remove('low-perf');
    if (mode === 'none') {
      if (fxCanvas) fxCtx.clearRect(0, 0, fxCanvas.width, fxCanvas.height);
      return;
    }
    ensureFxCanvas();
    fxParticles = Array.from({ length: FX_COUNTS[mode] || 40 }, () => fxSpawn(mode, true));
    fxLastT = performance.now();
    fxRaf = requestAnimationFrame(fxFrame);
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
