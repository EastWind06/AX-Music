/**
 * verify-v13.mjs - v1.3.0 新增能力端到端验证（单机引擎模式）
 * 用 headless Edge + --disable-web-security + AXNet 垫片模拟 APK WebView 桥，
 * 验证：音源导入 → 搜索 → 歌单搜索(网易/酷狗/QQ) → 歌单详情 → 歌曲评论 → 详情页 UI。
 * 用法：先 python serve.py 8080，再 node tools/verify-v13.mjs
 */
import { spawn } from 'child_process';
import { readFileSync } from 'fs';

const PORT = 8080;
const URL_PAGE = 'http://127.0.0.1:' + PORT + '/';
const CDP_PORT = 9444;
const MSEDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const TMP = 'C:/Users/北先/AppData/Local/Temp/ax-verify-v13';
const SOURCE_FILE = 'D:/下载/新音源【2608】/K×H测试 v1.7.17.js';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 20000, step = 400) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) {
    if (await fn()) return true;
    await sleep(step);
  }
  return false;
}

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.handlers = new Map(); }
  static async connect(port) {
    const res = await fetch('http://127.0.0.1:' + port + '/json/list');
    const tabs = await res.json();
    const page = tabs.find(t => t.type === 'page');
    const ws = new WebSocket(page.webSocketDebuggerUrl);
    await new Promise((resolve, reject) => {
      ws.addEventListener('open', resolve, { once: true });
      ws.addEventListener('error', () => reject(new Error('WS connect failed')), { once: true });
    });
    const cdp = new CDP(ws);
    ws.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      if (msg.id && cdp.handlers.has(msg.id)) { cdp.handlers.get(msg.id)(msg); cdp.handlers.delete(msg.id); }
    });
    cdp.send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++cdp.seq;
      cdp.handlers.set(id, msg => msg.error ? reject(new Error(JSON.stringify(msg.error))) : resolve(msg.result));
      ws.send(JSON.stringify({ id, method, params }));
    });
    return cdp;
  }
  async ev(expr) {
    try {
      const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
      return r.result ? r.result.value : undefined;
    } catch (e) { return undefined; }
  }
}

const AXNET_SHIM = `
(function(){
  window.__AXNetSeq = 0;
  window.AXNet = {
    http: function(id, optsJson) {
      var o = JSON.parse(optsJson);
      var ctrl = new AbortController();
      var t = setTimeout(function(){ ctrl.abort(); }, o.timeout || 8000);
      var hdrs = {};
      for (var k in (o.headers || {})) { if (k.toLowerCase() !== 'content-length') hdrs[k] = o.headers[k]; }
      fetch(o.url, {
        method: o.method || 'GET',
        headers: hdrs,
        body: (o.method && o.method !== 'GET' && o.method !== 'HEAD') ? o.body : undefined,
        signal: ctrl.signal, redirect: 'follow'
      }).then(function(res){
        clearTimeout(t);
        var headers = {};
        res.headers.forEach(function(v, k){ headers[k.toLowerCase()] = v; });
        return res.text().then(function(body){
          window.__AXNetDone(id, { status: res.status, headers: headers, body: body });
        });
      }).catch(function(e){
        clearTimeout(t);
        window.__AXNetDone(id, { error: String((e && e.message) || e) });
      });
    }
  };
})();
`;

async function main() {
  const out = {};
  const proc = spawn(MSEDGE, [
    '--headless=new', '--remote-debugging-port=' + CDP_PORT,
    '--disable-web-security', '--disable-gpu', '--no-first-run',
    '--user-data-dir=' + TMP,
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    await waitFor(async () => {
      try { const r = await fetch('http://127.0.0.1:' + CDP_PORT + '/json/version'); return r.ok; } catch (e) { return false; }
    }, 15000);

    const cdp = await CDP.connect(CDP_PORT);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: AXNET_SHIM });
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });

    await cdp.send('Page.navigate', { url: URL_PAGE + '?v13=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete"'), 20000);
    await cdp.ev('localStorage.setItem("ax_agreement_mobile_v1","1")');
    await cdp.send('Page.navigate', { url: URL_PAGE + '?v13=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete" && !!window.AXDebug'), 25000);

    out.engineActive = await cdp.ev('!!window.AXEngine && typeof window.AXNet.http === "function"');

    // 导入音源
    const code = readFileSync(SOURCE_FILE, 'utf8');
    const b64 = Buffer.from(code, 'utf8').toString('base64');
    await cdp.ev(`window.__imp = AXEngine.importSource('K×H测试 v1.7.17.js', ${JSON.stringify(b64)})`);
    await waitFor(async () => await cdp.ev('window.__imp && window.__imp.ok'), 20000);
    out.importOk = await cdp.ev('!!(window.__imp && window.__imp.ok)');
    out.importName = await cdp.ev('(window.__imp && window.__imp.name) || ""');

    // 单曲搜索
    await cdp.ev(`MusicAPI.search('周杰伦','kg').then(r => { window.__s = { n: (r||[]).length, first: r && r[0] ? r[0].title : '' }; }).catch(e => { window.__s = { err: String(e && e.message) }; })`);
    await waitFor(async () => !!(await cdp.ev('window.__s')), 45000);
    out.search = await cdp.ev('JSON.stringify(window.__s)');

    // 歌单搜索：网易 / 酷狗 / QQ
    for (const pf of ['wy', 'kg', 'tx']) {
      // QQ 偶发限流，最多试两次
      for (let attempt = 0; attempt < 2; attempt++) {
        await cdp.ev(`window.__p${pf} = null; MusicAPI.searchPlaylists('周杰伦','${pf}',12)
          .then(r => { window.__p${pf} = { n:(r||[]).length, first: r&&r[0]?r[0].name:'', cover: !!(r&&r[0]&&r[0].cover), id: r&&r[0]?r[0].id:'' }; })
          .catch(e => { window.__p${pf} = { err: String(e && e.message) }; })`);
        await waitFor(async () => !!(await cdp.ev(`window.__p${pf}`)), 40000);
        const v = await cdp.ev(`JSON.stringify(window.__p${pf})`);
        out['pl_' + pf] = v;
        let n = 0;
        try { n = JSON.parse(v || '{}').n || 0; } catch (e) {}
        if (n > 0) break;
        await sleep(2000);
      }
    }

    // 歌单详情（网易）+ 歌曲列表
    out.plDetail = await cdp.ev(`(async function(){
      try {
        var p = await MusicAPI.searchPlaylists('周杰伦','wy',6);
        if (!p.length) return JSON.stringify({err:'no playlist'});
        var d = await MusicAPI.loadPlaylistDetail(p[0].id, 'wy');
        var songs = MusicAPI.getPlaylistSongs(p[0].id) || [];
        return JSON.stringify({ name: d && d.name, songs: songs.length, first: songs[0] ? songs[0].title + ' - ' + songs[0].artist : '' });
      } catch (e) { return JSON.stringify({ err: String(e && e.message) }); }
    })()`);

    // 评论（取搜索到的第一首歌）
    out.comments = await cdp.ev(`(async function(){
      try {
        var list = await MusicAPI.search('孤勇者','kg');
        var s = list[0];
        var c = await MusicAPI.getComments(s, { limit: 20, sort: 'hot' });
        return JSON.stringify({ total: c && c.total, n: (c && c.comments ? c.comments.length : 0),
          hot: (c && c.hotComments ? c.hotComments.length : 0),
          first: c && c.comments && c.comments[0] ? c.comments[0].content.slice(0, 24) : '' });
      } catch (e) { return JSON.stringify({ err: String(e && e.message) }); }
    })()`);

    // UI：单曲详情 → 评论 Tab
    await cdp.ev(`(function(){ var s = (MusicAPI.getCharts().hot || [])[0]; if (s) AXDebug.openSongDetail(s, MusicAPI.getCharts().hot); return !!s })()`);
    await sleep(1500);
    out.detailView = await cdp.ev('!!(document.getElementById("view-song") && document.getElementById("view-song").classList.contains("active"))');
    out.immersive = await cdp.ev('document.body.classList.contains("immersive-view") && document.body.classList.contains("imm-song")');
    await cdp.ev('document.querySelector("[data-sdtab=comments]").click()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#view-song .cmt").length')) > 0, 30000, 600);
    out.uiCommentRows = await cdp.ev('document.querySelectorAll("#view-song .cmt").length');
    out.uiCommentTotal = await cdp.ev('(document.querySelector("#view-song .cmt-total") || {}).textContent || ""');

    // UI：歌单搜索网格
    await cdp.ev('document.querySelector(".tab[data-view=search]").click()');
    await sleep(600);
    await cdp.ev('document.querySelector("[data-scope=playlist]").click()');
    await sleep(400);
    await cdp.ev('(function(){ var i=document.getElementById("searchInput"); i.value="周杰伦"; document.getElementById("searchGo").click(); return 1 })()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#searchResults .pl-card").length')) > 0, 40000, 700);
    out.uiPlaylistCards = await cdp.ev('document.querySelectorAll("#searchResults .pl-card").length');

    // UI：点开歌单 → 详情页
    await cdp.ev('(function(){ var c=document.querySelector("#searchResults .pl-card"); if(c) c.click(); return !!c })()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#view-pl .song-row").length')) > 0, 40000, 700);
    out.uiPlSongs = await cdp.ev('document.querySelectorAll("#view-pl .song-row").length');

    console.log(JSON.stringify(out, null, 2));

    const okPl = ['pl_wy', 'pl_kg', 'pl_tx'].every(k => {
      try { const o = JSON.parse(out[k] || '{}'); return o.n > 0; } catch (e) { return false; }
    });
    const okCmt = (() => { try { const o = JSON.parse(out.comments || '{}'); return o.n > 0; } catch (e) { return false; } })();
    const okPlDetail = (() => { try { const o = JSON.parse(out.plDetail || '{}'); return o.songs > 0; } catch (e) { return false; } })();
    const pass = out.engineActive && out.importOk && okPl && okCmt && okPlDetail &&
      out.uiCommentRows > 0 && out.uiPlaylistCards > 0 && out.uiPlSongs > 0 && out.immersive;
    console.log(pass ? '\n=== v1.3.0 新增能力验证全部通过 ===' : '\n=== 存在未通过项 ===');
    return pass;
  } finally {
    proc.kill();
    await sleep(400);
  }
}

main().then(ok => process.exit(ok ? 0 : 1)).catch(e => { console.error('脚本异常:', e.message); process.exit(1); });
