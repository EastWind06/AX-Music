/**
 * 无头 Edge 截图：检查移动端 UI 各页面
 * 用法：node tools/shot-ui.mjs [baseUrl]
 */
import fs from 'fs';
import path from 'path';
import { spawn } from 'child_process';

const CDP = 'http://127.0.0.1:9333';
const BASE = process.argv[2] || 'http://127.0.0.1:8099/';
const OUT = path.join(process.cwd(), 'tools', '.shots');
const sleep = ms => new Promise(r => setTimeout(r, ms));

/** 调试端口不可用时自动拉起无头 Edge，脚本跑完自动退出 */
async function ensureBrowser() {
  try { const r = await fetch(CDP + '/json/version'); if (r.ok) return null; } catch (e) {}
  const exe = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  const proc = spawn(exe, ['--headless=new', '--remote-debugging-port=9333', '--disable-gpu',
    '--no-first-run', '--user-data-dir=C:/Users/北先/AppData/Local/Temp/ax-shots', 'about:blank'], { stdio: 'ignore' });
  for (let i = 0; i < 60; i++) {
    await new Promise(r => setTimeout(r, 300));
    try { const r = await fetch(CDP + '/json/version'); if (r.ok) return proc; } catch (e) {}
  }
  return proc;
}

async function target() {
  const r = await fetch(CDP + '/json/list');
  const list = await r.json();
  return list.find(t => t.type === 'page');
}

class C {
  constructor(ws) { this.ws = ws; this.seq = 0; this.wait = new Map(); }
  static async open(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.onopen = res; ws.onerror = rej; });
    const c = new C(ws);
    ws.onmessage = e => {
      const m = JSON.parse(e.data);
      if (m.id && c.wait.has(m.id)) { c.wait.get(m.id)(m); c.wait.delete(m.id); }
    };
    return c;
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise(res => { this.wait.set(id, res); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    return r.result && r.result.result ? r.result.result.value : null;
  }
  async shot(name) {
    const r = await this.send('Page.captureScreenshot', { format: 'png', captureBeyondViewport: false });
    const file = path.join(OUT, name + '.png');
    fs.writeFileSync(file, Buffer.from(r.result.data, 'base64'));
    console.log('shot:', file);
  }
}

const browser = await ensureBrowser();
const t = await target();
const c = await C.open(t.webSocketDebuggerUrl);
await c.send('Page.enable');
await c.send('Runtime.enable');
await c.send('Network.enable');
await c.send('Network.setCacheDisabled', { cacheDisabled: true });
await c.send('Emulation.setDeviceMetricsOverride', { width: 390, height: 844, deviceScaleFactor: 2, mobile: true });
await c.send('Page.navigate', { url: BASE });
await sleep(2500);
await c.ev('localStorage.clear(); localStorage.setItem("ax_agreement_mobile_v1","1")');
await c.ev('navigator.serviceWorker && navigator.serviceWorker.getRegistrations().then(rs => rs.forEach(r => r.unregister()))');
await c.send('Page.reload');
await sleep(9000);

console.log('state:', await c.ev('JSON.stringify(window.AXDebug ? AXDebug.state : null)'));
await c.shot('01-discover');

// 我的
await c.ev('document.querySelector(".tab[data-view=library]").click()');
await sleep(900);
await c.shot('02-library');

// 我的歌单
await c.ev('document.querySelector("[data-open-playlists]").click()');
await sleep(900);
await c.shot('03-playlists');

// 新建歌单并加歌 + 打开
await c.ev(`(function(){
  var pl = Store.createPlaylist('夜跑歌单');
  var hot = MusicAPI.getCharts().hot || [];
  hot.slice(0,3).forEach(function(s){ Store.addSongToPlaylist(pl.id, s); });
  AXDebug.openLocalPlaylist(pl.id);
  return true;
})()`);
await sleep(1200);
await c.shot('04-playlist-detail');

// 单曲详情（用榜单第一首）
await c.ev(`(function(){
  var s = (MusicAPI.getCharts().hot||[])[0];
  if (s) AXDebug.openSongDetail(s, MusicAPI.getCharts().hot);
  return !!s;
})()`);
await sleep(1500);
await c.shot('05-song-lyric');

// 评论 tab
await c.ev('document.querySelector("[data-sdtab=comments]").click()');
await sleep(6000);
await c.shot('06-song-comments');
console.log('cmt:', await c.ev('JSON.stringify({n:document.querySelectorAll(".cmt").length, total:(document.querySelector(".cmt-total")||{}).textContent||""})'));

// 评论滚动后检查吸顶
await c.ev('document.getElementById("main").scrollTop = 420');
await sleep(900);
await c.shot('06b-song-comments-scrolled');

// 搜索 - 歌单
await c.ev('document.querySelector(".tab[data-view=search]").click()');
await sleep(700);
await c.ev('document.querySelector("[data-scope=playlist]").click()');
await sleep(500);
await c.ev(`(function(){var i=document.getElementById("searchInput"); i.value="周杰伦"; document.getElementById("searchGo").click(); return true})()`);
await sleep(7000);
await c.shot('07-search-playlists');

// 搜索 - 单曲结果
await c.ev('document.querySelector("[data-scope=song]").click()');
await sleep(400);
await c.ev(`(function(){var i=document.getElementById("searchInput"); i.value="周杰伦"; document.getElementById("searchGo").click(); return true})()`);
await sleep(6000);
await c.shot('07b-search-songs');

// 歌曲操作面板
await c.ev('document.querySelector(".tab[data-view=discover]").click()');
await sleep(900);
await c.ev('(function(){var b=document.querySelector("[data-song-more]"); if(b) b.click(); return !!b})()');
await sleep(700);
await c.shot('08-song-sheet');

// 设置
await c.ev('document.querySelector(".tab[data-view=library]").click()');
await sleep(600);
await c.ev('document.querySelector("[data-metab=settings]").click()');
await sleep(900);
await c.shot('09-settings');

// 播放页
await c.ev('(function(){var s=(MusicAPI.getCharts().hot||[])[1]; if(s) AXDebug.playSongs([s],0,true); return !!s})()');
await sleep(2500);
await c.shot('10-nowplaying');

console.log('done');
if (browser) browser.kill();
process.exit(0);
