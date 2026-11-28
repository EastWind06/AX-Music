/* 发现页对齐桌面版验证：大卡封面/宝藏歌单库/点击进详情/播放loading */
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.dirname(HERE);
const APP = path.join(ROOT, 'app');
const PORT = 8097, CDP_PORT = 9343;
const EDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const MIME = { '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json', '.png': 'image/png', '.svg': 'image/svg+xml', '.wav': 'audio/wav' };

const server = http.createServer((req, res) => {
  let p = decodeURIComponent(new URL(req.url, 'http://x').pathname);
  if (p.startsWith('/api/')) {
    const fwd = http.request({ host: '127.0.0.1', port: 8080, path: req.url, method: req.method, headers: { 'Content-Type': 'application/json' } }, fr => {
      res.writeHead(fr.statusCode, { 'Content-Type': fr.headers['content-type'] || 'application/json; charset=utf-8', 'Access-Control-Allow-Origin': '*' });
      fr.pipe(res);
    });
    fwd.on('error', () => { res.writeHead(502); res.end('{"ok":false}'); });
    req.pipe(fwd); return;
  }
  if (p === '/' || p === '') p = '/index.html';
  const file = path.join(APP, p);
  if (!file.startsWith(APP) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) { res.writeHead(404); res.end('404'); return; }
  res.writeHead(200, { 'Content-Type': MIME[path.extname(file).toLowerCase()] || 'application/octet-stream', 'Cache-Control': 'no-cache' });
  fs.createReadStream(file).pipe(res);
});

class CDP {
  constructor(ws) { this.ws = ws; this.id = 0; this.pending = new Map(); ws.addEventListener('message', e => { const m = JSON.parse(e.data); if (m.id && this.pending.has(m.id)) { const { resolve, reject } = this.pending.get(m.id); this.pending.delete(m.id); m.error ? reject(new Error(m.error.message)) : resolve(m.result); } }); }
  send(method, params = {}) { return new Promise((resolve, reject) => { const id = ++this.id; this.pending.set(id, { resolve, reject }); this.ws.send(JSON.stringify({ id, method, params })); setTimeout(() => { if (this.pending.has(id)) { this.pending.delete(id); reject(new Error('timeout ' + method)); } }, 40000); }); }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 15000, gap = 150) { const s = Date.now(); while (Date.now() - s < timeout) { try { if (await fn()) return true; } catch (_) {} await sleep(gap); } return false; }
let cdp;
async function ev(expr) { const r = await cdp.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true, userGesture: true }); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text + ' ' + (r.exceptionDetails.exception?.description || '')); return r.result.value; }

async function main() {
  await new Promise(r => server.listen(PORT, '127.0.0.1', r));
  const profile = path.join(os.tmpdir(), 'ax-verify2-' + Date.now());
  const edge = spawn(EDGE, ['--headless=new', '--disable-gpu', '--no-first-run', '--no-default-browser-check', '--autoplay-policy=no-user-gesture-required', '--allow-running-insecure-content', '--remote-debugging-port=' + CDP_PORT, '--user-data-dir=' + profile, '--window-size=390,844', 'about:blank'], { stdio: 'ignore' });
  let page;
  await waitFor(async () => { try { const r = await fetch(`http://127.0.0.1:${CDP_PORT}/json/list`); page = (await r.json()).find(p => p.type === 'page'); return !!page; } catch (_) { return false; } }, 20000, 250);
  const ws = new WebSocket(page.webSocketDebuggerUrl);
  await new Promise((res, rej) => { ws.addEventListener('open', res, { once: true }); ws.addEventListener('error', rej, { once: true }); });
  cdp = new CDP(ws);
  await cdp.send('Runtime.enable');
  await cdp.send('Page.enable');
  await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: "try{localStorage.setItem('ax_agreement_mobile_v1','1')}catch(e){}" });
  await cdp.send('Page.navigate', { url: 'http://127.0.0.1:' + PORT + '/' });
  await waitFor(async () => await ev('document.readyState === "complete" && !!window.AXDebug'), 20000);
  await sleep(4000); // 等 boot + 预加载榜单 + 宝藏歌单异步渲染

  const out = {};

  // 1) 发现页：大卡封面 / 宝藏歌单库（真实网易云歌单）
  out.discover = await ev(`(function(){
    const dc=document.querySelector('#heroDailyCover img'), nc=document.querySelector('#heroNewCover img');
    const cards=[...document.querySelectorAll('#treasureGrid .pl-card.treasure')];
    const badges=cards.slice(0,3).map(c=>{const b=c.querySelector('.pl-badge');return b?b.textContent.trim():''});
    return {
      dailyCover: !!dc, newCover: !!nc,
      treasureCount: cards.length,
      treasureFirst3: cards.slice(0,3).map(c=>{const n=c.querySelector('.pl-name');return n?n.textContent.trim():''}),
      playCountBadges: badges,
      hasRefreshBtn: !!document.querySelector('#treasureMore')
    };
  })()`);

  // 2) 点宝藏歌单卡 → 加载详情进页
  await ev(`(function(){const c=document.querySelector('#treasureGrid .pl-card.treasure');if(c)c.click();return true})()`);
  await waitFor(async () => (await ev(`document.querySelector('#view-detail') && (document.querySelector('#view-detail').hidden === false || document.querySelector('#view-detail').offsetParent !== null || !!document.querySelector('#view-detail .pl-hero'))`)), 15000);
  await sleep(1200);
  out.detail = await ev(`(function(){
    const v=document.querySelector('#view-detail');
    const rows=[...document.querySelectorAll('#view-detail [data-play-id]')];
    const title=document.querySelector('#view-detail .pl-hero h2, #view-detail h2');
    return { visible: !!v && v.offsetParent !== null, title: title?title.textContent.trim():'', songs: rows.length };
  })()`);

  // 3) 回发现页 → 点榜单行播放 → 检查 loading 动画类存在 + 播放成功
  await ev(`window.AXDebug.showView('discover')`);
  await sleep(600);
  await ev(`(function(){const r=document.querySelector('#view-discover [data-play-id]');if(r)r.click();return true})()`);
  await sleep(400);
  out.loading = await ev(`(function(){
    const mp=document.querySelector('#miniPlay');
    return { loadingClass: mp ? mp.classList.contains('loading') : false, miniText: mp?mp.textContent.trim():'' };
  })()`);
  await waitFor(async () => await ev(`(function(){const a=document.getElementById('audio');return a && a.readyState >= 2 && a.duration > 1})()`), 30000, 400);
  out.play = await ev(`(function(){const a=document.getElementById('audio');return {readyState:a.readyState, duration:Math.round(a.duration*10)/10, paused:a.paused, src:(a.currentSrc||'').slice(0,70)}})()`);

  console.log(JSON.stringify(out, null, 2));
  edge.kill();
  server.close();
  process.exit(0);
}
main().catch(e => { console.error('验证失败:', e.message); process.exit(1); });
