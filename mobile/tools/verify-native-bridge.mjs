/**
 * verify-standalone.mjs - 单机引擎 Edge 端到端验证
 * 用 --disable-web-security + 注入 AXNet 垫片（fetch 实现）模拟 APK WebView 桥，
 * 驱动真实页面完成：引擎激活 → 导入 K×H 音源 → 搜索 → 取链接 → 发现页/设置页渲染。
 */
import { spawn } from 'child_process';
import { readFileSync } from 'fs';

const PORT = 8080;
const URL_PAGE = 'http://127.0.0.1:' + PORT + '/';
const MSEDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const TMP = 'C:/Users/北先/AppData/Local/Temp/ax-verify-standalone';

const sleep = ms => new Promise(r => setTimeout(r, ms));
async function waitFor(fn, timeout = 20000, step = 300) {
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
      const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: false });
      return r.result ? r.result.value : undefined;
    } catch (e) { return undefined; }
  }
}

const AXNET_SHIM = `
(function(){
  window.__AXNetSeq = 0;
  window.AXNative = {
    http: function(id, optsJson) {
      var o = JSON.parse(optsJson);
      var ctrl = new AbortController();
      var t = setTimeout(function(){ ctrl.abort(); }, o.timeout || 6000);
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
  console.log('启动 Edge headless (--disable-web-security 模拟 WebView 跨域豁免)...');
  const proc = spawn(MSEDGE, [
    '--headless=new', '--remote-debugging-port=9333',
    '--disable-web-security', '--disable-gpu', '--no-first-run',
    '--user-data-dir=' + TMP,
    'about:blank'
  ], { stdio: 'ignore' });

  try {
    await waitFor(async () => {
      try { const r = await fetch('http://127.0.0.1:9333/json/version'); return r.ok; } catch (e) { return false; }
    }, 15000);

    const cdp = await CDP.connect(9333);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    // 在页面脚本运行前注入 AXNet 垫片（等价于 MainActivity.addJavascriptInterface）
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: AXNET_SHIM });

    await cdp.send('Page.navigate', { url: URL_PAGE + '?verify=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete"'), 20000);
    // 跳过首次协议弹层（新 profile 无同意记录会拦截 bootApp）
    await cdp.ev('localStorage.setItem("ax_agreement_mobile_v1","1")');
    await cdp.send('Page.navigate', { url: URL_PAGE + '?verify=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete" && !!window.AXDebug'), 20000);

    const out = {};

    // 1) 引擎激活检查
    out.engineActive = await cdp.ev('!!window.AXEngine && typeof window.AXNet.http === "function"');
    out.probeManual = await cdp.ev('(function(){ try { return MusicAPI.probeBackend(true).then(h => JSON.stringify(h ? {ok:h.ok, b:h.backend} : null)); } catch(e) { return "ERR:"+e.message; } })()');
    await cdp.ev('Promise.resolve(window.__probeManualWait || 1)');
    await sleep(3000);
    out.probeResult = await cdp.ev('JSON.stringify(MusicAPI.getBackendInfo())');
    out.diag = await cdp.ev('JSON.stringify({hs: MusicAPI.hasBackend(), sa: MusicAPI.isStandalone(), probe: !!MusicAPI.getBackendInfo(), app: MusicAPI.isApp()})');
    out.bootErr = await cdp.ev('window.__bootErr || "none"');
    out.discoverLen = await cdp.ev('document.getElementById("view-discover") ? document.getElementById("view-discover").innerHTML.length : -1');
    out.backendInfo = await cdp.ev('JSON.stringify(MusicAPI.getBackendInfo ? {b: MusicAPI.hasBackend(), v: window.AXEngine.version} : null)');

    // 2) 发现页：真实榜单（单机引擎提供）
    await cdp.ev('(function(){const t=document.querySelector("[data-nav=\\"discover\\"]")||[...document.querySelectorAll("[data-nav]")][0];if(t)t.click();return 1})()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#view-discover .song-row, #view-discover .lx-row").length')) >= 8, 25000, 500);
    await cdp.ev('window.AXEngine.charts().then(c=>{window.__chartCheck = c.hot && c.hot.length;})');
    await waitFor(async () => (await cdp.ev('window.__chartCheck')) >= 10, 25000, 500);
    out.chartCount = await cdp.ev('window.__chartCheck');
    out.bannerShown = await cdp.ev('!!document.getElementById("connBanner")');

    // 3) 导入 K×H 音源（模拟用户文件导入）
    const code = readFileSync('D:/下载/新音源【2608】/K×H测试 v1.7.17.js', 'utf8');
    const b64 = Buffer.from(code, 'utf8').toString('base64');
    await cdp.ev(`window.__imp = AXEngine.importSource('K×H测试 v1.7.17.js', ${JSON.stringify(b64)})`);
    await waitFor(async () => await cdp.ev('window.__imp && window.__imp.ok'), 15000);
    out.importOk = await cdp.ev('!!(window.__imp && window.__imp.ok)');
    out.importName = await cdp.ev('window.__imp && window.__imp.name || ""');

    // 4) 搜索 周杰伦@小枸 —— 先直调 API 抓错误
    out.searchApi = await cdp.ev(`(function(){
      try { return MusicAPI.search('周杰伦','kg').then(r => JSON.stringify({n: (r||[]).length, first: r && r[0] ? r[0].title : ''})); }
      catch(e) { return 'ERR:'+e.message; }
    })()`);
    await sleep(6000);
    out.searchApiAfter = await cdp.ev('window.__sr ? JSON.stringify(window.__sr) : "pending"');
    await cdp.ev(`MusicAPI.search('周杰伦','kg').then(r => { window.__sr = {n:(r||[]).length, first: r && r[0] ? r[0].title : ''}; }).catch(e => { window.__sr = {err: e.message}; })`);
    await sleep(8000);
    out.searchApi2 = await cdp.ev('window.__sr ? JSON.stringify(window.__sr) : "pending"');

    // 4b) UI 搜索：先切到搜索页，再输入并点「搜索」
    await cdp.ev('(function(){const t=document.querySelector("[data-view=\\"search\\"]");if(t)t.click();return !!t})()');
    await waitFor(async () => await cdp.ev('!!document.getElementById("searchInput")'), 10000);
    await cdp.ev('(function(){const i=document.getElementById("searchInput");i.value="周杰伦";i.dispatchEvent(new Event("input",{bubbles:true}));return 1})()');
    await sleep(300);
    await cdp.ev('document.getElementById("searchGo").click()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#searchResults .lx-row").length')) >= 10, 30000, 500);
    out.searchRows = await cdp.ev('document.querySelectorAll("#searchResults .lx-row").length');
    out.searchFirstTitle = await cdp.ev('(function(){const r=document.querySelector("#searchResults .lx-row .lx-name, #searchResults .lx-row b");return r ? r.textContent.trim() : ""})()');

    // 5) 点第一首 → 等真实播放
    await cdp.ev('(function(){const r=document.querySelector("#searchResults .lx-row [data-play-id], #searchResults .lx-row");if(r)r.click();return 1})()');
    await waitFor(async () => (await cdp.ev('window.Player && Player.currentSong() && Player.currentSong().title')) !== null, 15000);
    await waitFor(async () => (await cdp.ev('document.getElementById("npTitle") ? document.getElementById("npTitle").textContent : ""')) !== '', 20000, 500);
    await waitFor(async () => (await cdp.ev('document.querySelector("audio") ? document.querySelector("audio").readyState : 0')) >= 3, 40000, 800);
    out.readyState = await cdp.ev('document.querySelector("audio") ? document.querySelector("audio").readyState : 0');
    out.audioSrc = await cdp.ev('(function(){const a=document.querySelector("audio");return a&&a.src?a.src.slice(0,90):""})()');
    out.npTitle = await cdp.ev('document.getElementById("npTitle") ? document.getElementById("npTitle").textContent : ""');

    // 6) 设置页：单机模式卡片 + 音源列表
    await cdp.ev('(function(){const t=document.querySelector("[data-view=\\"settings\\"]");if(t)t.click();return !!t})()');
    await sleep(1500);
    out.standaloneCard = await cdp.ev('!!(document.getElementById("view-settings").textContent.includes("单机模式"))');
    out.sourceListHasKH = await cdp.ev('document.getElementById("view-settings").textContent.includes("K×H")');
    out.bannerShownFinal = await cdp.ev('!!document.getElementById("connBanner")');

    console.log(JSON.stringify(out, null, 2));
    const pass = out.engineActive && out.importOk && out.searchRows >= 10 && out.readyState >= 3 &&
      out.standaloneCard && out.sourceListHasKH && !out.bannerShownFinal;
    console.log(pass ? '\n=== 端到端验证全部通过 ===' : '\n=== 存在未通过项 ===');
    return pass;
  } finally {
    proc.kill();
    await sleep(500);
  }
}

main().then(ok => process.exit(ok ? 0 : 1)).catch(e => { console.error('脚本异常:', e.message); process.exit(1); });
