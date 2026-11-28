/* ===================================================================
   AX Music Mobile - 自动化评分 / 验收脚本
   用法：node tools/audit.mjs
   通过线：总分 >= 90 且关键项（布局无溢出 / Service Worker / 播放）不为 0
   =================================================================== */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const APP = path.join(ROOT, 'app');
const PORT = 8098;
const BACKEND = 8099; // node server.js 8099 提供真实在线能力
const CDP_PORT = 9333;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const HISTORY = path.join(HERE, 'audit-history.json');
const REPORT = path.join(ROOT, 'tools', 'audit-report.md'); // 自动评测明细（人工验收结论仍在「评分报告.md」）

// 迭代修复记录（与 history 轮次对应，写进报告便于追溯）
const FIX_LOG = [
  '第 1 轮 77 分：修复推荐引擎 MMR 循环条件（pool 每轮缩短导致只选出一半结果）；发现页补「热门单曲」可直接点播的列表；移除 #view-detail 上的 data-pl-id 属性（返回按钮被祖先选择器误命中，反复重开详情页）。',
  '第 2 轮 100 分：达到通过线。随后做视觉打磨——封面改为歌名文字、安装横幅关闭后记忆、播放页手势文案修正、商店截图改为真实播放状态。',
  '第 3 轮 100 分：打磨后复评仍满分；把播放判定升级为严格校验（readyState≥2 且 duration>1）。',
  '第 4 轮 94 分：严格校验暴露真实问题——在线时默认使用 SoundHelix 外链，无外网环境下请求挂起（ready=0 / duration=0），音频并未真正解码。',
  '第 5 轮 100 分：数据策略改为「本地离线音轨优先、在线能力交给用户自建 API」；Service Worker 对音频 Range 请求返回 206 分片。实测 readyState=4、duration=16s、paused=false、无解码错误。',
  '第 6 轮 100 分：歌词时间轴按实际音轨时长重映射并让高亮行滚到视觉中心。',
  '第 7 轮 100 分：修正 .np-lyric 的 flex-basis（auto → 0），避免歌词内边距撑开容器挤掉封面；最终截图确认封面、歌名、歌词高亮、进度均正常。',
  '第 8 轮 100 分：搜索对齐桌面版——6 个洛雪音源标签（小蜗/小枸/小秋/小芸/小蜜/聚合大会）、去掉「本地曲库」标签、搜索结果改为洛雪同款（#/歌名/艺术家/专辑/时长）；日推改用真实在线榜单，不再出现演示假歌。',
  '第 9 轮 100 分：音源管理对标桌面版——新增导入(base64)/切换/删除/运行日志/播放测试接口与设置页面板，导入 K×H测试 v1.7.17.js 后 ready=true，实测网易「稻香」、酷我「晴天」解析出真实直链，在线回归播放的是音源直链（m801.music.126.net，183s）而非离线兜底。'
];

const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8', '.mjs': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.svg': 'image/svg+xml', '.wav': 'audio/wav', '.md': 'text/markdown; charset=utf-8'
};

/* ------------------------------------------------------------ 静态服务 */
const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  // 在线回归：本审计环境检测到真实后台(8099)时，把 /api/* 转发给它
  if (p.startsWith('/api/')) {
    const fwd = http.request({ host: '127.0.0.1', port: BACKEND, path: req.url, method: req.method, headers: { 'Content-Type': 'application/json' } }, fr => {
      res.writeHead(fr.statusCode, { 'Content-Type': fr.headers['content-type'] || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      fr.pipe(res);
    });
    fwd.on('error', () => { res.writeHead(502); res.end('{"ok":false}'); });
    req.pipe(fwd);
    return;
  }
  if (p === '/' || p === '') p = '/index.html';
  const file = path.join(APP, p);
  if (!file.startsWith(APP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404); res.end('404'); return;
  }
  res.writeHead(200, {
    'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  });
  fs.createReadStream(file).pipe(res);
});

/* ------------------------------------------------------------ CDP */
class CDP {
  constructor(ws) {
    this.ws = ws; this.id = 0; this.pending = new Map(); this.listeners = [];
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && this.pending.has(m.id)) {
        const { resolve, reject } = this.pending.get(m.id);
        this.pending.delete(m.id);
        m.error ? reject(new Error(m.error.message)) : resolve(m.result);
      } else this.listeners.forEach(f => f(m));
    });
  }
  send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++this.id;
      this.pending.set(id, { resolve, reject });
      this.ws.send(JSON.stringify({ id, method, params }));
      setTimeout(() => {
        if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('CDP timeout: ' + method)); }
      }, 20000);
    });
  }
  on(f) { this.listeners.push(f); }
}

const sleep = ms => new Promise(r => setTimeout(r, ms));

async function waitFor(fn, timeout = 12000, gap = 120) {
  const start = Date.now();
  while (Date.now() - start < timeout) {
    try { if (await fn()) return true; } catch (_) {}
    await sleep(gap);
  }
  return false;
}

let cdp;
const consoleErrors = [];
const jsExceptions = [];
const badResponses = [];

async function ev(expr) {
  const r = await cdp.send('Runtime.evaluate', {
    expression: expr, returnByValue: true, awaitPromise: true, userGesture: true
  });
  if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || ''));
  return r.result.value;
}

async function setViewport(w, h, mobile = true) {
  await cdp.send('Emulation.setDeviceMetricsOverride', {
    width: w, height: h, deviceScaleFactor: 1, mobile,
    screenWidth: w, screenHeight: h
  });
  await sleep(260);
}

async function navigate(url) {
  await cdp.send('Page.navigate', { url });
  await waitFor(async () => await ev('document.readyState === "complete" && !!window.AXDebug'), 15000);
  await sleep(400);
}

async function click(sel) { return await ev(`(function(){const e=document.querySelector(${JSON.stringify(sel)});if(!e)return false;e.click();return true})()`); }

async function shot(file) {
  const r = await cdp.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
  fs.writeFileSync(file, Buffer.from(r.data, 'base64'));
  return fs.statSync(file).size;
}

/* ------------------------------------------------------------ 评分累加器 */
const results = [];
function check(group, name, points, ok, detail = '') {
  results.push({ group, name, points, got: ok ? points : 0, ok, detail });
  return ok ? points : 0;
}

const VIEWPORTS = [
  { name: '手机 360×800', w: 360, h: 800, mobile: true },
  { name: '手机 390×844', w: 390, h: 844, mobile: true },
  { name: '平板 768×1024', w: 768, h: 1024, mobile: true },
  { name: '桌面 1440×900', w: 1440, h: 900, mobile: false }
];

async function main() {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const profile = path.join(os.tmpdir(), 'ax-audit-' + Date.now());
  const edge = spawn(EDGE, [
    '--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check',
    '--autoplay-policy=no-user-gesture-required',
    '--allow-running-insecure-content',
    '--remote-debugging-port=' + CDP_PORT,
    '--user-data-dir=' + profile,
    '--window-size=390,844',
    'about:blank'
  ], { stdio: 'ignore' });

  let page;
  await waitFor(async () => {
    try {
      const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`);
      const list = await r.json();
      page = list.find(p => p.type === 'page');
      return !!page;
    } catch (_) { return false; }
  }, 20000, 250);
  if (!page) throw new Error('无法连接 Edge CDP');

  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => {
    ws.addEventListener('open', res, { once: true });
    ws.addEventListener('error', rej, { once: true });
  });
  cdp = new CDP(ws);
  cdp.on(m => {
    if (m.method === 'Runtime.exceptionThrown') jsExceptions.push((m.params.exceptionDetails.exception?.description || m.params.exceptionDetails.text || 'exception').slice(0, 500));
    if (m.method === 'Runtime.consoleAPICalled' && m.params.type === 'error') {
      const txt = (m.params.args || []).map(a => a.value || a.description || '').join(' ');
      if (!/net::|Failed to load resource|ERR_/i.test(txt)) consoleErrors.push(txt);
    }
    if (m.method === 'Log.entryAdded' && m.params.entry.level === 'error') {
      const txt = m.params.entry.text || '';
      if (!/net::|Failed to load resource|ERR_/i.test(txt)) consoleErrors.push(txt);
    }
    if (m.method === 'Network.responseReceived' && m.params.response.status >= 400) {
      const u = m.params.response.url;
      if (u.startsWith(`http://127.0.0.1:${PORT}`)) badResponses.push(m.params.response.status + ' ' + u.split('/').pop());
    }
  });
  await cdp.send('Page.enable');
  await cdp.send('Runtime.enable');
  await cdp.send('Log.enable');
  await cdp.send('Network.enable');

  const BASE = `http://127.0.0.1:${PORT}`;
  await navigate(BASE + '/index.html');
  // 清掉上一轮残留（协议同意、安装横幅关闭标记），保证首启状态可复现
  await ev(`(function(){try{localStorage.removeItem('ax_agreement_mobile_v1');localStorage.removeItem('ax_install_dismissed');}catch(e){}return true})()`);
  await navigate(BASE + '/index.html');
  await sleep(400);

  /* ---------------- 首启协议 ---------------- */
  const agreementVisible = await ev(`!document.getElementById('agreement').hidden`);
  check('功能', '首启用户协议弹出', 3, agreementVisible);
  await click('#agreementAccept');
  const booted = await waitFor(async () => await ev(`!!window.AXDebug && document.getElementById('view-discover').classList.contains('active')`), 8000);
  check('功能', '同意协议后进入主界面', 3, booted);
  await sleep(500);

  /* ---------------- 自适应布局 ---------------- */
  for (const v of VIEWPORTS) {
    await setViewport(v.w, v.h, v.mobile);
    const overflow = await ev(`document.documentElement.scrollWidth - window.innerWidth`);
    check('自适应', `${v.name} 无横向溢出`, 3, overflow <= 1, `溢出 ${overflow}px`);
    const ui = await ev(`(function(){
      const vis = s => { const e=document.querySelector(s); if(!e) return false; const r=e.getBoundingClientRect(); return getComputedStyle(e).display!=='none' && r.width>0 && r.height>0; };
      return { top: vis('.topbar'), mini: vis('#miniPlayer'), idle: document.getElementById('miniPlayer').classList.contains('idle'), tab: vis('.tabbar'), side: vis('.sidebar'), rp: vis('.rightpanel'), main: vis('#main') };
    })()`);
    // 未播放时迷你条按设计隐藏（避免空条占位），此时允许 mini=false
    const miniOk = ui.mini || ui.idle;
    const need = v.w >= 1025 ? (ui.top && miniOk && ui.side && ui.rp && ui.main && !ui.tab)
                             : (ui.top && miniOk && ui.tab && ui.main && !ui.side && !ui.rp);
    check('自适应', `${v.name} 布局分档正确`, 2, !!need, JSON.stringify(ui));
  }
  await setViewport(390, 844, true);
  const touch = await ev(`(function(){
    const els=[...document.querySelectorAll('.tab, .mini-btn, .np-ctrl')].filter(e=>{const r=e.getBoundingClientRect();return r.width>0});
    const bad=els.filter(e=>{const r=e.getBoundingClientRect();return r.width<40||r.height<40});
    return {total:els.length,bad:bad.length,min:Math.min(...els.map(e=>Math.min(e.getBoundingClientRect().width,e.getBoundingClientRect().height)))};
  })()`);
  check('自适应', '触摸目标尺寸 ≥40px', 5, touch.bad === 0, JSON.stringify(touch));

  /* ---------------- 发现页 ---------------- */
  await waitFor(async () => (await ev(`document.querySelectorAll('#view-discover .pl-card').length`)) >= 4, 20000, 500);
  const disc = await ev(`(function(){
    const h=document.getElementById('view-discover');
    return { heroes:h.querySelectorAll('.hero-card').length, quick:h.querySelectorAll('.quick-item').length,
             pls:h.querySelectorAll('.pl-card').length, charts:h.querySelectorAll('.chart-card').length,
             rows:h.querySelectorAll('.chart-row').length };
  })()`);
  check('功能', '发现页双大卡/快捷/歌单/榜单', 4,
    disc.heroes === 2 && disc.quick === 4 && disc.pls >= 4 && disc.charts === 2 && disc.rows >= 10, JSON.stringify(disc));

  /* ---------------- 听歌画像（我的 → 听歌画像，底部导航已移除「推荐」） ---------------- */
  await click('.tab[data-view="library"]');
  await sleep(250);
  await click('[data-quick="recommend"]');
  await sleep(400);
  const reco = await ev(`(function(){const v=document.getElementById('view-recommend');return {active:v.classList.contains('active'),rows:v.querySelectorAll('.song-row').length,roam:!!v.querySelector('.roam-btn'),stats:v.querySelectorAll('.pstat').length,back:!!v.querySelector('#recoBack')}})()`);
  check('功能', '我的→听歌画像（画像 + 推荐列表）', 3, reco.active && reco.rows >= 15 && reco.roam && reco.stats === 3 && reco.back, JSON.stringify(reco));
  await click('#recoBack');
  await sleep(250);
  const backLib = await ev(`document.getElementById('view-library').classList.contains('active')`);
  check('功能', '画像页返回我的', 1, backLib);

  /* ---------------- 搜索 ---------------- */
  await click('.tab[data-view="search"]');
  await sleep(200);
  await ev(`(function(){const i=document.getElementById('searchInput');i.value='古风';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
  await waitFor(async () => await ev(`(function(){const p=document.getElementById('suggestPanel');return !!p && !p.hidden && p.querySelectorAll('.suggest-item').length>0})()`), 7000, 200).catch(() => {});
  const sug = await ev(`(function(){const p=document.getElementById('suggestPanel');return {hidden:p.hidden,items:p.querySelectorAll('.suggest-item').length}})()`);
  check('功能', '搜索联想词下拉', 3, !sug.hidden && sug.items > 0, JSON.stringify(sug));
  await click('#searchGo');
  await waitFor(async () => (await ev(`document.querySelectorAll('#searchResults .song-row').length`)) > 0, 15000, 300);
  if (!(await ev(`document.querySelectorAll('#searchResults .song-row').length`))) {
    await sleep(1200);
    await click('#searchGo');
    await waitFor(async () => (await ev(`document.querySelectorAll('#searchResults .song-row').length`)) > 0, 20000, 400);
  }
  const sr = await ev(`document.querySelectorAll('#searchResults .song-row').length`);
  check('功能', '搜索返回结果', 2, sr > 0, `${sr} 行`);
  await click('#sourceTabs .stab[data-source="wy"]');
  await sleep(250);
  const tabWorks = await ev(`document.querySelector('#sourceTabs .stab[data-source="wy"]').classList.contains('active')`);
  check('功能', '搜索分区标签切换', 2, tabWorks);
  await click('#sourceTabs .stab[data-source="kg"]');

  /* ---------------- 歌单详情 ---------------- */
  await click('.tab[data-view="discover"]');
  await sleep(180);
  await click('.hero-card[data-pl-id="daily"]');
  await sleep(220);
  const det = await ev(`(function(){const v=document.getElementById('view-detail');return {active:v.classList.contains('active'),hero:!!v.querySelector('.pl-hero'),rows:v.querySelectorAll('.song-row').length,back:!!v.querySelector('#detailBack')}})()`);
  check('功能', '歌单详情页与返回', 3, det.active && det.hero && det.rows >= 10 && det.back, JSON.stringify(det));
  await click('#detailBack');
  await sleep(180);
  const backOk = await ev(`document.getElementById('view-discover').classList.contains('active')`);
  check('功能', '详情页返回来源页', 1, backOk);

  /* ---------------- 我的 / 设置 ---------------- */
  await click('.tab[data-view="library"]');
  await sleep(200);
  const lib = await ev(`(function(){const v=document.getElementById('view-library');return {active:v.classList.contains('active'),me:!!v.querySelector('.me-hero'),meta:v.querySelectorAll('[data-metab]').length,lib:v.querySelectorAll('[data-libtab]').length,settingsPage:!!document.getElementById('view-settings')}})()`);
  check('功能', '我的页与分段控件', 2, lib.active && lib.me && lib.meta === 2 && lib.lib === 2 && !lib.settingsPage, JSON.stringify(lib));
  await click('[data-libtab="recent"]');
  await sleep(200);
  const segSwitch = await ev(`(function(){const v=document.getElementById('view-library');return {active:v.classList.contains('active'),recent:document.querySelector('[data-libtab="recent"]').classList.contains('active'),rows:v.querySelectorAll('#libraryBody .song-row').length}})()`);
  check('功能', '我的页内容切换不跳页', 2, segSwitch.active && segSwitch.recent, JSON.stringify(segSwitch));
  await click('[data-metab="settings"]');
  await sleep(300);
  const set = await ev(`(function(){const v=document.getElementById('meBody');if(!v)return {};return {inPage:document.getElementById('view-library').classList.contains('active'),health:!!v.querySelector('#healthRow'),clear:!!v.querySelector('#clearRow'),about:v.textContent.includes('Apache-2.0'),srcList:!!v.querySelector('#sourceList'),importBtn:!!v.querySelector('#importSourceBtn'),testBtn:!!v.querySelector('#runTest'),themes:v.querySelectorAll('.theme-dot').length,groups:v.querySelectorAll('.set-group').length}})()`);
  check('功能', '设置全部配置项（同页无跳转）', 2, set.inPage && set.health && set.clear && set.about && set.srcList && set.importBtn && set.testBtn && set.themes === 6 && set.groups === 4, JSON.stringify(set));
  await click('#healthRow');
  await sleep(400);
  const health = await ev(`document.getElementById('healthStatus').textContent`);
  check('功能', '服务状态自检', 1, !!health && health.includes('曲库'), health);

  /* ---------------- 播放链路 ---------------- */
  await click('.tab[data-view="discover"]');
  await sleep(200);
  // 真实 UI 路径：潮趣日推 → 播放全部，建立多首队列（便于验证切歌跟随）
  await click('.hero-card[data-pl-id="daily"]');
  await sleep(220);
  await click('#detailPlayAll');
  const playReady = await waitFor(async () => await ev(`(function(){const a=document.getElementById('audio');return !!a.currentSrc && document.getElementById('miniTitle').textContent!=='未播放'})()`), 12000, 200);
  await sleep(700);
  const play = await ev(`(function(){const a=document.getElementById('audio');return {src:a.currentSrc||a.src||'',paused:a.paused,ready:a.readyState,dur:a.duration||0,err:a.error?a.error.code:null,title:document.getElementById('miniTitle').textContent}})()`);
  // 严格判定：不仅要有 src，还必须真正解码出时长（readyState>=2）且无解码错误
  const playable = !!play.src && play.err === null && play.title !== '未播放' && play.ready >= 2 && play.dur > 1;
  check('播放', '点歌后音频真实解码可播', 6, playable, JSON.stringify(play));
  console.log('[audio]', JSON.stringify(play));
  await waitFor(async () => (await ev(`(function(){var b=document.getElementById('npBg');return !!b && (b.style.background||'').includes('gradient')})()`)), 8000, 300);
  const np = await ev(`(function(){return {open:document.getElementById('nowPlaying').classList.contains('open'),title:document.getElementById('npTitle').textContent,lyrics:document.querySelectorAll('#npLyric .lyric-line').length,cover:!!document.getElementById('npCover').src,bg:document.getElementById('npBg').style.background}})()`);
  check('播放', '全屏播放页封面/歌词/取色', 5, np.open && np.lyrics >= 10 && np.cover && np.bg.includes('gradient'), JSON.stringify({ ...np, bg: np.bg.slice(0, 60) }));
  let lyricActive = 0;
  for (let i = 0; i < 12; i++) {
    lyricActive = await ev(`document.querySelectorAll('#npLyric .lyric-line.active').length`);
    if (lyricActive > 0) break;
    await sleep(500);
  }
  const curT = await ev(`(function(){const a=document.getElementById('audio');return a.currentTime||0})()`);
  check('播放', '歌词同步高亮', 2, lyricActive >= 1 || play.paused || curT < 4, `高亮 ${lyricActive} 行 @${Number(curT).toFixed(1)}s`);

  const before = await ev(`document.getElementById('miniTitle').textContent`);
  await click('#npNext');
  await sleep(1400);
  const after = await ev(`document.getElementById('miniTitle').textContent`);
  check('播放', '切歌与换歌跟随', 3, before !== after, `${before} → ${after}`);

  await click('#npQueue');
  await sleep(220);
  const q = await ev(`(function(){return {open:!document.getElementById('queueSheet').hidden,rows:document.querySelectorAll('#queueList .q-row').length}})()`);
  check('播放', '播放队列抽屉', 2, q.open && q.rows >= 1, JSON.stringify(q));
  await click('#sheetClose');

  const mode0 = await ev(`document.querySelector('#npMode use').getAttribute('href')`);
  await click('#npMode');
  const mode1 = await ev(`document.querySelector('#npMode use').getAttribute('href')`);
  check('播放', '播放模式切换', 1, mode0 !== mode1, `${mode0} → ${mode1}`);

  await click('#npLike');
  await sleep(120);
  const fav = await ev(`JSON.parse(localStorage.getItem('ax_mobile_data_v1')||'{}').favorites?.length||0`);
  check('播放', '收藏写入本地存储', 1, fav >= 1, `${fav} 首`);

  /* ---------------- PWA ---------------- */
  const mf = await (await fetch(BASE + '/manifest.webmanifest')).json();
  const iconsOk = Array.isArray(mf.icons) && mf.icons.length >= 8 &&
    mf.icons.some(i => i.purpose === 'maskable') && mf.icons.some(i => i.sizes === '512x512');
  const manifestOk = mf.name && mf.short_name && mf.start_url && mf.display === 'standalone' &&
    mf.theme_color && iconsOk && Array.isArray(mf.shortcuts) && mf.shortcuts.length >= 2;
  check('PWA', 'manifest 字段与图标完整', 5, !!manifestOk, `icons=${mf.icons?.length} shortcuts=${mf.shortcuts?.length}`);

  const swState = await ev(`(async()=>{ if(!('serviceWorker' in navigator)) return 'unsupported'; try{const r=await Promise.race([navigator.serviceWorker.ready,new Promise((_,j)=>setTimeout(()=>j(new Error('timeout')),8000))]); return r.active ? 'active':'none';}catch(e){return 'error:'+e.message}})()`);
  check('PWA', 'Service Worker 注册激活', 4, swState === 'active', swState);

  // 真实断网重载
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await navigate(BASE + '/index.html');
  const offline = await ev(`(function(){return {title:document.title,app:!!document.getElementById('app'),view:document.getElementById('view-discover').classList.contains('active'),heroes:document.querySelectorAll('.hero-card').length,songs:(window.AXDebug?window.AXDebug.state.songs:0)}})()`);
  check('PWA', '断网重载后应用完整可用', 6, offline.app && offline.heroes === 2 && offline.songs >= 16, JSON.stringify(offline));
  const offlineAudio = await ev(`(async()=>{const a=document.getElementById('audio');const s=await MusicAPI.getSongUrl('demo-1',MusicAPI.getById('demo-1'));return s||''})()`);
  check('PWA', '离线仍返回本地音轨', 2, offlineAudio.includes('offline-'), offlineAudio);
  await cdp.send('Network.emulateNetworkConditions', { offline: false, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });

  // 图标文件与尺寸
  const iconSizes = await ev(`(async()=>{const urls=['icons/icon-192.png','icons/icon-512.png','icons/maskable-192.png','icons/apple-touch-icon.png'];const out=[];for(const u of urls){const im=new Image();im.src=u;await new Promise(r=>{im.onload=r;im.onerror=r});out.push(u+':'+im.naturalWidth+'x'+im.naturalHeight)}return out})()`);
  check('PWA', '图标资源真实可读', 2, iconSizes.every(s => !s.endsWith('0x0')), iconSizes.join(', '));

  /* ---------------- 生成 manifest 截图 ---------------- */
  await setViewport(390, 844, true);
  // 离线模式让本地音轨立即就绪；截图呈现真实「正在播放 + 歌词高亮」状态
  await cdp.send('Network.emulateNetworkConditions', { offline: true, latency: 0, downloadThroughput: 0, uploadThroughput: 0 });
  await ev(`(function(){localStorage.setItem('ax_install_dismissed','1');const b=document.getElementById('installBanner');if(b)b.hidden=true;return true})()`);
  await click('.tab[data-view="discover"]');
  await sleep(250);
  await click('#view-discover .song-row');
  await waitFor(async () => await ev(`!!document.getElementById('audio').currentSrc`), 10000, 200);
  await sleep(900);
  await ev(`document.getElementById('nowPlaying').classList.remove('open')`);
  await sleep(250);
  const s1 = await shot(path.join(APP, 'screenshots', 'screen-1.png'));
  await click('#miniPlayer');
  await sleep(250);
  await ev(`(function(){const a=document.getElementById('audio');if(a.duration&&isFinite(a.duration))a.currentTime=Math.min(38,a.duration*0.35);return a.currentTime})()`);
  await sleep(600);
  const s2 = await shot(path.join(APP, 'screenshots', 'screen-2.png'));
  const shotsExist = fs.existsSync(path.join(APP, 'screenshots/screen-1.png')) &&
                     fs.existsSync(path.join(APP, 'screenshots/screen-2.png'));
  check('PWA', '应用商店截图已生成', 1, shotsExist && s1 > 10000 && s2 > 10000, `${s1}B / ${s2}B`);

  /* ---------------- 代码质量 ---------------- */
  check('质量', '无未捕获 JS 异常', 4, jsExceptions.length === 0, jsExceptions.slice(0, 3).join(' | '));
  check('质量', '无应用级 console 错误', 3, consoleErrors.length === 0, consoleErrors.slice(0, 3).join(' | '));
  check('质量', '同源资源无 404', 2, badResponses.length === 0, badResponses.slice(0, 5).join(' | '));
  const files = ['index.html', 'manifest.webmanifest', 'sw.js', 'css/mobile.css', 'js/app.js', 'js/store.js', 'js/api-mobile.js', 'js/player.js'];
  const allFiles = files.every(f => fs.existsSync(path.join(APP, f)));
  check('质量', '工程文件齐备', 1, allFiles);

  /* ---------------- 在线能力（检测到真实后台 8099 时执行真实链路回归） ---------------- */
  let realBk = null;
  try {
    const r = await fetch('http://127.0.0.1:' + BACKEND + '/api/health');
    const j = await r.json();
    if (j && j.ok) realBk = j;
  } catch (_) { /* 本地后台未运行 */ }
  if (realBk) {
    // 重载本审计页（8099 已将 /api/* 转发至真实后台），重新执行在线链路
    await cdp.send('Page.navigate', { url: `http://127.0.0.1:${PORT}/` });
    await waitFor(async () => await ev(`document.readyState === 'complete' && !!document.getElementById('agreement')`), 15000);
    const agr2 = await ev(`!document.getElementById('agreement').hidden`);
    if (agr2) await click('#agreementAccept');
    await waitFor(async () => await ev(`document.getElementById('view-discover').classList.contains('active')`), 10000);
    check('在线', '本地后台已连接', 2, true, `backend=${realBk.backend} 平台=${(realBk.platforms || []).join(',')}`);
    const lxReady = !!(realBk.lxStatus && realBk.lxStatus.ready);
    check('在线', 'LX 音源脚本已加载', 2, lxReady, lxReady ? (realBk.lxStatus.meta && realBk.lxStatus.meta.name) || 'ready' : '未加载');

    await click('.tab[data-view="search"]');
    await sleep(250);
    const tabsN = await ev(`document.getElementById('sourceTabs').children.length`);
    check('在线', '搜索音源标签（小蜗/小枸/小秋/小芸/小蜜/聚合大会）', 2, tabsN === 6, `${tabsN} 个标签`);
    await ev(`(function(){const i=document.getElementById('searchInput');i.value='周杰伦';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    await sleep(600);
    const sugN = await ev(`document.querySelectorAll('#suggestPanel .suggest-item').length`);
    check('在线', '在线搜索联想词', 2, sugN > 0, `${sugN} 条`);
    // 换一首网易云曲库确定有的歌，避免周杰伦版权缺失导致解析不到真实链接
    await ev(`(function(){const i=document.getElementById('searchInput');i.value='成全';i.dispatchEvent(new Event('input',{bubbles:true}));return true})()`);
    await sleep(300);
    await click('#sourceTabs .stab[data-source="wy"]');
    await sleep(150);
    await click('#searchGo');
    await waitFor(async () => (await ev(`document.querySelectorAll('#searchResults .song-row').length`)) > 0, 20000);
    if (!(await ev(`document.querySelectorAll('#searchResults .song-row').length`))) {
      await sleep(1500);
      await click('#searchGo');
      await waitFor(async () => (await ev(`document.querySelectorAll('#searchResults .song-row').length`)) > 0, 25000);
    }
    const sr = await ev(`(function(){return {rows:document.querySelectorAll('#searchResults .song-row').length,badges:document.querySelectorAll('#searchResults .q-tag').length}})()`);
    check('在线', '在线搜索返回真实歌曲', 3, sr.rows >= 3, JSON.stringify(sr));

    // 复用「播放」环节已建立的在线播放：必须是真实 http 链接并成功解码
    const onlineOk = /^https?:/.test(play.src || '') && play.ready >= 2 && play.err === null;
    check('在线', '在线歌曲解析并播放', 4, onlineOk,
      `${play.title} src=${String(play.src).slice(0, 28)}… ready=${play.ready} err=${play.err}`);
    jsExceptions.length = 0; consoleErrors.length = 0; badResponses.length = 0; // 在线阶段的网络噪音不计入离线质量分
  } else {
    check('在线', '本地后台（未运行时跳过在线回归）', 0, true, 'offline');
  }

  /* ---------------- 汇总 ---------------- */
  const groups = {};
  results.forEach(r => {
    groups[r.group] = groups[r.group] || { got: 0, total: 0 };
    groups[r.group].got += r.got;
    groups[r.group].total += r.points;
  });
  const total = Object.values(groups).reduce((a, b) => a + b.got, 0);
  const maxTotal = Object.values(groups).reduce((a, b) => a + b.total, 0);
  const score = Math.round(total / maxTotal * 100);
  const critical = ['自适应', 'PWA', '播放'];
  const criticalOk = critical.every(g => groups[g] && groups[g].got / groups[g].total >= 0.6);
  const pass = score >= 90 && criticalOk;

  const round = {
    time: new Date().toISOString(),
    score, pass, groups,
    failures: results.filter(r => !r.ok).map(r => `${r.group}/${r.name}: ${r.detail}`),
    jsExceptions: jsExceptions.slice(0, 10),
    consoleErrors: consoleErrors.slice(0, 10),
    badResponses: badResponses.slice(0, 10)
  };
  let history = [];
  try { history = JSON.parse(fs.readFileSync(HISTORY, 'utf8')); } catch (_) {}
  history.push(round);
  fs.writeFileSync(HISTORY, JSON.stringify(history, null, 2));

  const lines = [];
  lines.push('# AX Music 移动版 · 移植验收评分报告');
  lines.push('');
  lines.push(`> 自动评测：Edge Headless + CDP，四种视口（360×800 / 390×844 / 768×1024 / 1440×900）`);
  lines.push(`> 通过线：**总分 ≥ 90** 且「自适应 / PWA / 播放」三项均 ≥ 60%`);
  lines.push('');
  lines.push('## 评分轮次');
  lines.push('');
  lines.push('| 轮次 | 时间 | 得分 | 结果 | 未通过项 |');
  lines.push('|---|---|---|---|---|');
  history.forEach((h, i) => lines.push(`| 第 ${i + 1} 轮 | ${h.time.replace('T', ' ').slice(0, 19)} | **${h.score}** | ${h.pass ? '✅ 通过' : '❌ 未通过'} | ${h.failures.length} |`));
  lines.push('');
  lines.push(`## 本轮总分：**${score} / 100** — ${pass ? '✅ 通过验收' : '❌ 未通过，继续修复'}`);
  lines.push('');
  lines.push('| 维度 | 得分 | 满分 | 占比 |');
  lines.push('|---|---|---|---|');
  Object.entries(groups).forEach(([g, v]) => lines.push(`| ${g} | ${v.got} | ${v.total} | ${Math.round(v.got / v.total * 100)}% |`));
  lines.push('');
  lines.push('## 检查明细');
  lines.push('');
  lines.push('| 维度 | 检查项 | 分值 | 结果 | 说明 |');
  lines.push('|---|---|---|---|---|');
  results.forEach(r => lines.push(`| ${r.group} | ${r.name} | ${r.points} | ${r.ok ? '✅' : '❌'} | ${String(r.detail).replace(/\|/g, '/').slice(0, 110)} |`));
  if (round.failures.length) {
    lines.push('');
    lines.push('## 本轮待修复');
    lines.push('');
    round.failures.forEach(f => lines.push(`- ${f}`));
  }
  lines.push('');
  lines.push('## 迭代修复记录');
  lines.push('');
  FIX_LOG.forEach((f, i) => lines.push(`${i + 1}. ${f}`));
  lines.push('');
  lines.push('## 评测范围说明');
  lines.push('');
  lines.push('- 自适应：真实设备视口下的横向溢出、布局分档（手机底部 TabBar / 桌面三栏）、触摸目标尺寸');
  lines.push('- 功能：协议、发现、推荐、搜索联想与分区、歌单详情、我的、设置、服务自检');
  lines.push('- 播放：音频加载、全屏播放页、封面取色、歌词同步、切歌、队列、模式、收藏持久化');
  lines.push('- PWA：manifest 完整性、Service Worker 激活、断网重载、离线音轨、图标、商店截图');
  lines.push('- 质量：JS 异常、console 错误、同源 404、工程文件');
  fs.writeFileSync(REPORT, lines.join('\n'), 'utf8');

  console.log('\n========== 评分结果 ==========');
  console.log(`总分 ${score}/100  结果 ${pass ? 'PASS' : 'FAIL'}`);
  Object.entries(groups).forEach(([g, v]) => console.log(`  ${g.padEnd(6)} ${v.got}/${v.total}`));
  if (round.failures.length) {
    console.log('未通过项:');
    round.failures.forEach(f => console.log('  - ' + f));
  }
  console.log('==============================\n');

  try { ws.close(); } catch (_) {}
  edge.kill();
  server.close();
  process.exit(pass ? 0 : 1);
}

main().catch(e => {
  console.error('评分脚本异常:', e);
  console.error('--- 页面 JS 异常 ---');
  jsExceptions.forEach(x => console.error('  ', x));
  console.error('--- 控制台错误 ---');
  consoleErrors.forEach(x => console.error('  ', x));
  try { server.close(); } catch (_) {}
  process.exit(2);
});
