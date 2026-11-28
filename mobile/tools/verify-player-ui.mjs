/**
 * verify-player-ui.mjs - 播放页两页翻页 UI 端到端验证
 * 驱动真实页面：播放歌曲 → 打开播放页 → 验证封面页/歌词页结构 →
 * 模拟左右滑手势翻页 → 点按切换 → 验证导入按钮单机模式放行 → 截图。
 */
import { spawn } from 'child_process';
import { readFileSync } from 'fs';

const PORT = 8080;
const URL_PAGE = 'http://127.0.0.1:' + PORT + '/';
const MSEDGE = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
const TMP = 'C:/Users/北先/AppData/Local/Temp/ax-verify-player-ui';
const SHOT = 'C:/Users/北先/WorkBuddy/spaces/2026_11_27_09-07-29/ax-mobile/tools/ui-shots';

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
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png' });
    if (r && r.data) { writeFileSync(SHOT + '/' + name + '.png', Buffer.from(r.data, 'base64')); }
  }
}

import { writeFileSync, mkdirSync } from 'fs';
mkdirSync(SHOT, { recursive: true });

const AXNET_SHIM = `
(function(){
  window.__AXNetSeq = 0;
  window.AXNet = {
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

// 模拟触摸滑动（touches/changedTouches 是只读属性，必须在构造函数里传入）
const SWIPE = (sel, x0, y0, x1, y1, steps = 8) => `(function(){
  const el = document.querySelector('${sel}');
  if (!el) return 'NO_EL';
  const mk = (x, y) => new Touch({ identifier: 1, target: el, clientX: x, clientY: y });
  const fire = (type, x, y) => {
    const t = mk(x, y);
    el.dispatchEvent(new TouchEvent(type, {
      bubbles: true, cancelable: true,
      touches: type === 'touchend' ? [] : [t],
      targetTouches: type === 'touchend' ? [] : [t],
      changedTouches: [t]
    }));
  };
  fire('touchstart', ${x0}, ${y0});
  for (let i = 1; i <= ${steps}; i++) {
    const x = ${x0} + (${x1} - ${x0}) * i / ${steps};
    const y = ${y0} + (${y1} - ${y0}) * i / ${steps};
    fire('touchmove', x, y);
  }
  fire('touchend', ${x1}, ${y1});
  return 'OK';
})()`;

async function main() {
  const proc = spawn(MSEDGE, [
    '--headless=new', '--remote-debugging-port=9334',
    '--disable-web-security', '--disable-gpu', '--no-first-run',
    `--user-data-dir=${TMP}`, 'about:blank'
  ], { stdio: 'ignore' });

  const out = {};
  try {
    await waitFor(async () => {
      try { const r = await fetch('http://127.0.0.1:9334/json/version'); return r.ok; } catch (e) { return false; }
    }, 15000);

    const cdp = await CDP.connect(9334);
    await cdp.send('Page.enable');
    await cdp.send('Runtime.enable');
    await cdp.send('Emulation.setDeviceMetricsOverride', { width: 412, height: 892, deviceScaleFactor: 2, mobile: true });
    await cdp.send('Page.addScriptToEvaluateOnNewDocument', { source: AXNET_SHIM });

    await cdp.send('Page.navigate', { url: URL_PAGE + '?verify=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete"'), 20000);
    await cdp.ev('localStorage.setItem("ax_agreement_mobile_v1","1")');
    await cdp.send('Page.navigate', { url: URL_PAGE + '?verify=1' });
    await waitFor(async () => await cdp.ev('document.readyState === "complete" && !!window.AXDebug'), 25000);

    // 0) 导入按钮单机模式放行验证：劫持 file input 的 click
    await cdp.ev(`(function(){
      window.__fileClicks = 0;
      const proto = HTMLInputElement.prototype;
      const orig = proto.click;
      proto.click = function(){ if (this.id === 'sourceFileInput') window.__fileClicks++; return orig.apply(this, arguments); };
      return 1;
    })()`);
    await cdp.ev('(function(){const t=document.querySelector(\'[data-view="settings"]\');if(t)t.click();return !!t})()');
    await sleep(1200);
    await cdp.ev('document.getElementById("importSourceBtn") && document.getElementById("importSourceBtn").click()');
    await sleep(400);
    out.fileInputClickable = await cdp.ev('window.__fileClicks >= 1');
    out.noBlockToast = await cdp.ev('(function(){const t=document.getElementById("toast");return !t || !t.textContent.includes("电脑服务连接") && !t.textContent.includes("未启动");})()');

    // 1) 导入音源并搜索播放
    const code = readFileSync('D:/下载/新音源【2608】/K×H测试 v1.7.17.js', 'utf8');
    const b64 = Buffer.from(code, 'utf8').toString('base64');
    await cdp.ev(`window.__imp = AXEngine.importSource('K×H测试 v1.7.17.js', ${JSON.stringify(b64)})`);
    await waitFor(async () => await cdp.ev('window.__imp && window.__imp.ok'), 15000);
    out.importOk = await cdp.ev('!!(window.__imp && window.__imp.ok)');

    await cdp.ev('(function(){const t=document.querySelector(\'[data-view="search"]\');if(t)t.click();return !!t})()');
    await waitFor(async () => await cdp.ev('!!document.getElementById("searchInput")'), 10000);
    await cdp.ev('(function(){const i=document.getElementById("searchInput");i.value="周杰伦";i.dispatchEvent(new Event("input",{bubbles:true}));return 1})()');
    await cdp.ev('document.getElementById("searchGo").click()');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#searchResults .lx-row").length')) >= 10, 30000, 500);

    await cdp.ev('(function(){const r=document.querySelector("#searchResults .lx-row [data-play-id], #searchResults .lx-row");if(r)r.click();return 1})()');
    await waitFor(async () => (await cdp.ev('window.Player && Player.currentSong() && Player.currentSong().title')) !== null, 15000);
    await waitFor(async () => (await cdp.ev('document.querySelector("audio") ? document.querySelector("audio").readyState : 0')) >= 3, 40000, 800);
    // headless 无 user gesture，autoplay 可能被拦；以 readyState>=3（真实解析出音频）为准
    out.readyState = await cdp.ev('document.querySelector("audio") ? document.querySelector("audio").readyState : 0');
    out.playing = await cdp.ev('(function(){const a=document.querySelector("audio");return a && a.readyState >= 3 && !!a.src;})()');
    out.npTitle = await cdp.ev('document.getElementById("npTitle") ? document.getElementById("npTitle").textContent : ""');

    // 2) 播放页结构：两页翻页
    out.stageExists = await cdp.ev('!!document.getElementById("npStage")');
    out.pageCount = await cdp.ev('document.querySelectorAll("#npPages .np-page").length');
    out.transform0 = await cdp.ev('document.getElementById("npPages").style.transform || getComputedStyle(document.getElementById("npPages")).transform');
    out.lyricInPage2 = await cdp.ev('!!document.querySelector(".np-page-lyric #npLyric")');
    out.coverInPage1 = await cdp.ev('!!document.querySelector(".np-page-cover #npCover") && !!document.querySelector(".np-page-cover #npTitle")');
    await waitFor(async () => (await cdp.ev('document.querySelectorAll("#npLyric .lyric-line").length')) >= 3, 15000, 500);
    out.lyricLines = await cdp.ev('document.querySelectorAll("#npLyric .lyric-line").length');
    await cdp.shot('player-cover-page');

    // 3) 左滑 → 歌词页
    out.swipeL = await cdp.ev(SWIPE('#npStage', 300, 500, 80, 505));
    await sleep(600);
    out.transformAfterL = await cdp.ev('document.getElementById("npPages").style.transform');
    out.dot2Active = await cdp.ev('(function(){const d=document.querySelectorAll("#npDots i");return d.length===2 && d[1].classList.contains("on") && !d[0].classList.contains("on");})()');
    await cdp.shot('player-lyric-page');

    // 4) 右滑 → 回封面页
    out.swipeR = await cdp.ev(SWIPE('#npStage', 100, 500, 340, 505));
    await sleep(600);
    out.transformAfterR = await cdp.ev('document.getElementById("npPages").style.transform');
    out.dot1Active = await cdp.ev('(function(){const d=document.querySelectorAll("#npDots i");return d[0].classList.contains("on") && !d[1].classList.contains("on");})()');

    // 5) 点按封面 → 歌词页；点按歌词行 → 跳进度不翻页；点歌词空白 → 回封面
    out.tapCover = await cdp.ev(SWIPE('#npArt img', 200, 400, 202, 401, 1));
    await sleep(500);
    out.tapCoverToLyric = await cdp.ev('document.getElementById("npPages").style.transform');
    out.tapLyricLine = await cdp.ev(SWIPE('#npLyric .lyric-line[data-time]:nth-child(4), #npLyric .lyric-line[data-time]', 200, 400, 201, 401, 1));
    await sleep(600);
    out.stayedOnLyric = await cdp.ev('document.getElementById("npPages").style.transform');
    out.audioTimeJumped = await cdp.ev('(function(){const a=document.querySelector("audio");return a && a.currentTime > 1;})()');
    out.tapLyricBlank = await cdp.ev(SWIPE('#npLyric', 205, 780, 206, 781, 1));
    await sleep(500);
    out.backToCover = await cdp.ev('document.getElementById("npPages").style.transform');

    // 6) 歌词行跳进度（合成 touch 不产生 click，用真实 click 验证 seek）
    out.seekTest = await cdp.ev(`(function(){
      const lines = document.querySelectorAll('#npLyric .lyric-line[data-time]');
      let target = null;
      for (const l of lines) { if (+l.dataset.time > 10) { target = l; break; } }
      if (!target) return 'NO_TARGET';
      const before = document.querySelector('audio').currentTime;
      target.click();
      return JSON.stringify({ set: +target.dataset.time });
    })()`);
    await sleep(600);
    out.audioTimeJumped = await cdp.ev('document.querySelector("audio").currentTime > 10');

    // 7) 双曲队列验证切歌
    const prevTitle = await cdp.ev('Player.currentSong() ? Player.currentSong().title : ""');
    await cdp.ev(`(function(){
      const cur = Player.currentSong();
      const extra = Object.assign({}, cur, { id: cur.id + '_x2', title: cur.title + ' (B面)' });
      Player.setQueue([cur, extra], 0);
      return 1;
    })()`);
    await sleep(1500);
    await cdp.ev('document.getElementById("npNext").click()');
    await waitFor(async () => {
      const t = await cdp.ev('Player.currentSong() ? Player.currentSong().title : ""');
      return t && t !== prevTitle;
    }, 20000, 500);
    await waitFor(async () => (await cdp.ev('document.querySelector("audio") ? document.querySelector("audio").readyState : 0')) >= 2, 30000, 800);
    out.nextTitle = await cdp.ev('Player.currentSong() ? Player.currentSong().title : ""');
    out.nextWorks = !!out.nextTitle && out.nextTitle !== prevTitle;

    console.log(JSON.stringify(out, null, 2));
    const conds = {
      fileInputClickable: out.fileInputClickable === true,
      noBlockToast: out.noBlockToast === true,
      importOk: out.importOk === true,
      playing: out.playing === true,
      stageExists: out.stageExists === true,
      pageCount2: out.pageCount === 2,
      lyricInPage2: out.lyricInPage2 === true,
      coverInPage1: out.coverInPage1 === true,
      dot2Active: out.dot2Active === true,
      dot1Active: out.dot1Active === true,
      afterL: String(out.transformAfterL).includes('-50%'),
      afterR: String(out.transformAfterR) === '' || String(out.transformAfterR).includes('translateX(0'),
      tapToLyric: String(out.tapCoverToLyric).includes('-50%'),
      backToCover: String(out.backToCover) === '' || String(out.backToCover).includes('translateX(0'),
      audioTimeJumped: out.audioTimeJumped === true,
      nextWorks: out.nextWorks === true
    };
    console.log('条件明细:', JSON.stringify(conds, null, 2));
    const pass = Object.values(conds).every(Boolean);
    console.log(pass ? '\n=== 播放页 UI 验证全部通过 ===' : '\n=== 存在未通过项 ===');
    return pass;
  } finally {
    proc.kill();
    await sleep(500);
  }
}

main().then(ok => process.exit(ok ? 0 : 1)).catch(e => { console.error('脚本异常:', e.message); process.exit(1); });
