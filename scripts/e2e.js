#!/usr/bin/env node
/**
 * AX Music 端到端回归测试（CDP 驱动真实渲染进程）
 * 覆盖历次出过 bug 的场景：导航按钮真实点击、歌词解析、队列自动续播、详情页切歌刷新。
 *
 * 用法：
 *   node scripts/e2e.js
 * 流程：自行以 --remote-debugging-port 启动应用，探测调试端点，跑测试，结束后清理测试实例。
 * 退出码：0 全部通过；1 有失败。
 * 依赖：Node 22+ 内置 WebSocket（无需 npm 包）。
 */
const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');

const ROOT = path.join(__dirname, '..');
const PORT = process.env.AX_E2E_PORT || 9231;
const DEBUG_URL = `http://127.0.0.1:${PORT}`;
let appProc = null;

const sleep = ms => new Promise(r => setTimeout(r, ms));

function startApp() {
  const exe = path.join(ROOT, 'node_modules', 'electron', 'dist', os.platform() === 'win32' ? 'electron.exe' : 'electron');
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  delete env.NODE_OPTIONS;
  appProc = spawn(exe, [`--remote-debugging-port=${PORT}`, '.'], { cwd: ROOT, env, stdio: 'ignore' });
}
function stopApp() {
  if (!appProc || !appProc.pid) return;
  try {
    if (os.platform() === 'win32') spawn('taskkill', ['/F', '/PID', String(appProc.pid)], { stdio: 'ignore' });
    else process.kill(appProc.pid, 'SIGTERM');
  } catch (e) { /* 忽略 */ }
}
async function getWsUrl() {
  for (let i = 0; i < 30; i++) {
    try {
      const res = await fetch(`${DEBUG_URL}/json/list`);
      const list = await res.json();
      const page = list.find(p => p.type === 'page' && p.url.includes('index.html'));
      if (page && page.webSocketDebuggerUrl) return page.webSocketDebuggerUrl;
    } catch (e) { /* 还没起来 */ }
    await sleep(500);
  }
  throw new Error('CDP 调试端点未就绪');
}

let seq = 0;
const pending = new Map();
let ws = null;
function send(method, params = {}) {
  return new Promise((resolve, reject) => {
    const id = ++seq;
    pending.set(id, { resolve, reject });
    ws.send(JSON.stringify({ id, method, params }));
    setTimeout(() => { if (pending.has(id)) { pending.delete(id); reject(new Error('timeout ' + method)); } }, 15000);
  });
}
function wire(wsUrl) {
  return new Promise((resolve, reject) => {
    ws = new WebSocket(wsUrl);
    ws.onopen = () => resolve();
    ws.onerror = e => reject(new Error('WebSocket 连接失败: ' + (e.message || '')));
    ws.onmessage = ev => {
      const m = JSON.parse(ev.data);
      if (m.id && pending.has(m.id)) {
        const p = pending.get(m.id);
        pending.delete(m.id);
        m.error ? p.reject(new Error(JSON.stringify(m.error))) : p.resolve(m.result);
      }
    };
  });
}

async function ev(expr, awaitPromise = false) {
  const r = await send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise });
  if (r.exceptionDetails) throw new Error('page eval: ' + (r.exceptionDetails.exception?.description || r.exceptionDetails.text));
  return r.result && r.result.value;
}
async function realClick(x, y) {
  await send('Input.dispatchMouseEvent', { type: 'mousePressed', x, y, button: 'left', clickCount: 1 });
  await sleep(60);
  await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x, y, button: 'left', clickCount: 1 });
}
async function clickEl(selector) {
  const pos = await ev(`(() => { const el = document.querySelector('${selector}'); if (!el) return null; const r = el.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; })()`);
  if (!pos) throw new Error('元素不存在: ' + selector);
  if (pos.x < 0 || pos.y < 0) throw new Error('元素不在可视区域: ' + selector);
  await realClick(Math.round(pos.x), Math.round(pos.y));
}
async function altArrow(key) {
  const code = key === 'ArrowLeft' ? 'ArrowLeft' : 'ArrowRight';
  const vk = key === 'ArrowLeft' ? 37 : 39;
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyDown', key, code, windowsVirtualKeyCode: vk, modifiers: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key, code, windowsVirtualKeyCode: vk, modifiers: 1 });
  await send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Alt', code: 'AltLeft', windowsVirtualKeyCode: 18, modifiers: 1 });
}

let pass = 0, fail = 0;
function check(name, ok, extra = '') {
  console.log(`${ok ? '  ✓' : '  ✗'} ${name}${extra ? '  [' + extra + ']' : ''}`);
  ok ? pass++ : fail++;
}

const viewExpr = `(() => { const h1 = document.querySelector('#content h1'); if (h1) return 'H1:' + h1.textContent.trim(); const h2 = document.querySelector('#content h2'); return h2 ? 'H2:' + h2.textContent.trim() : 'EMPTY'; })()`;

async function run() {
  console.log('启动应用（调试端口 ' + PORT + '）...');
  startApp();
  const wsUrl = await getWsUrl();
  await wire(wsUrl);
  // 等待渲染层脚本与首屏就绪（冷启动时 NeteaseCloudMusicApi + LX 音源加载可能超过 2.5s）
  for (let i = 0; i < 20; i++) {
    try {
      if (await ev(`typeof MusicAPI !== 'undefined' && typeof Player !== 'undefined'`)) break;
    } catch (_) {}
    await sleep(500);
  }
  await sleep(1000);
  console.log('已连接，开始回归测试：\n');

  // ---- 1. 歌词解析（曾出 bug：两位小数被当千分位、多时间戳丢失、offset 标签挡行）----
  console.log('[歌词解析]');
  check('两位小数 .50 → 12.5s', !!(await ev(`Math.abs(MusicAPI.parseLyric('[00:12.50]试')[0].time - 12.5) < 1e-6`)));
  check('一行多时间戳拆成两行', (await ev(`MusicAPI.parseLyric('[00:10.00][01:30.00]重复').length`)) === 2);
  check('[offset:+500] 同行偏移生效', !!(await ev(`Math.abs(MusicAPI.parseLyric('[offset:+500][00:02.00]偏移')[0].time - 1.5) < 1e-6`)));
  check('元信息标签行不丢歌词', (await ev(`MusicAPI.parseLyric('[ti:x][00:05]带元信息行').length`)) === 1);

  // ---- 2. 队列自动续播（曾出 bug：队列放完即停）----
  console.log('\n[自动续播]');
  check('Player.setExtender 已注册', !!(await ev(`typeof Player.setExtender === 'function'`)));
  await ev(`(function(){
    window.__extCalled = 0;
    Player.setExtender(function(songs){
      window.__extCalled++;
      Player.addToQueue([{id:'e2e_ext1',title:'续播A'},{id:'e2e_ext2',title:'续播B'},{id:'e2e_ext3',title:'续播C'}]);
    });
    Player.setQueue([{id:'e2e_q1',title:'a'},{id:'e2e_q2',title:'b'}], 0);
    Player.pause();
    return true;
  })()`);
  await sleep(1200);
  const q1 = await ev(`({ len: Player.getQueue().length, called: window.__extCalled })`);
  check('队列剩2首时触发追加', q1.called === 1 && q1.len === 5, `called=${q1.called} len=${q1.len}`);
  await ev(`Player.next(true)`);
  await sleep(700);
  const q2v = await ev(`({ called: window.__extCalled, len: Player.getQueue().length })`);
  check('队列充裕时不重复触发', q2v.called === 1 && q2v.len === 5, `called=${q2v.called}`);
  await ev(`Player.setExtender(null); Player.pause();`);

  // ---- 3. 导航按钮（曾出 bug：落在标题栏拖拽区，点击被吞）----
  console.log('\n[前进/后退导航]');
  const v0 = await ev(viewExpr);
  check('初始在发现页', /潮趣日推/.test(v0), v0);
  await clickEl('.nav-item[data-view="settings"]');
  await sleep(1300);
  const v1 = await ev(viewExpr);
  check('切到设置页', /H1:设置/.test(v1), v1);
  await clickEl('#navBackBtn');
  await sleep(1000);
  const v2 = await ev(viewExpr);
  check('真实点击后退→发现页', /潮趣日推/.test(v2), v2);
  await clickEl('#navFwdBtn');
  await sleep(1000);
  const v3 = await ev(viewExpr);
  check('真实点击前进→设置页', /H1:设置/.test(v3), v3);
  await altArrow('ArrowLeft');
  await sleep(800);
  check('Alt+← 后退', /潮趣日推/.test(await ev(viewExpr)));
  await altArrow('ArrowRight');
  await sleep(800);
  check('Alt+→ 前进', /H1:设置/.test(await ev(viewExpr)));

  // ---- 4. 详情页切歌刷新（曾出 bug：按钮闭包操作旧歌、歌词不刷新、不感兴趣状态残留）----
  console.log('\n[详情页切歌]');
  await ev(`(function(){
    var s1 = { id: 'e2e_dA', title: '测试歌A', artist: '歌手A', cover: '' };
    var s2 = { id: 'e2e_dB', title: '测试歌B', artist: '歌手B', cover: '' };
    Player.setQueue([s1, s2], 0); Player.pause();
    return true;
  })()`);
  await sleep(300);
  await clickEl('#barCover');
  await sleep(700);
  check('详情页打开显示第一首', (await ev(`(document.querySelector('#detailTitle')||{}).textContent`)) === '测试歌A');
  await ev(`document.querySelector('#detailDislike').click()`);
  await sleep(150);
  check('第一首标记不感兴趣', !!(await ev(`/disliked/.test(document.querySelector('#detailDislike').className)`)));
  await ev(`Player.next(true)`);
  await sleep(1200);
  const d = await ev(`({
    title: (document.querySelector('#detailTitle')||{}).textContent,
    artist: (document.querySelector('#detailArtist')||{}).textContent,
    dislikeCls: document.querySelector('#detailDislike').className,
    dislikeLabel: (document.querySelector('#detailDislike .dact-label')||{}).textContent
  })`);
  check('切歌后标题刷新', d.title === '测试歌B', d.title);
  check('切歌后歌手刷新', /歌手B/.test(d.artist), d.artist);
  check('不感兴趣状态复位', !/disliked/.test(d.dislikeCls) && d.dislikeLabel === '不感兴趣');
  await ev(`document.querySelector('#detailAddPl').click()`);
  await sleep(250);
  const addName = await ev(`(document.querySelector('#addPlSongName')||{}).textContent || ''`);
  check('功能按钮操作新歌（加入歌单）', /测试歌B/.test(addName), addName);
  await ev(`(function(){ var o=document.querySelector('#addPlOverlay'); if(o) o.style.display='none'; return true; })()`);

  console.log(`\n${'='.repeat(40)}`);
  console.log(`结果：${pass} 通过，${fail} 失败`);
}

(async () => {
  try {
    await run();
  } catch (e) {
    console.error('\n测试异常：', e.stack || e.message);
    fail++;
  } finally {
    try { if (ws) ws.close(); } catch (e) {}
    stopApp();
  }
  process.exit(fail ? 1 : 0);
})();
