/**
 * 真机验证：杀掉应用进程后重新打开，播放记忆是否恢复。
 * 用法：node verify-restart.mjs set   （播放测试曲并落盘）
 *       node verify-restart.mjs check （重启后读取恢复的歌曲）
 */
const H = 'http://127.0.0.1:9223';
const sleep = ms => new Promise(r => setTimeout(r, ms));
const mode = process.argv[2] || 'check';

async function main() {
  const list = await (await fetch(H + '/json/list')).json();
  const t = list.find(x => x.type === 'page' && (x.url || '').includes('index.html')) || list[0];
  if (!t) throw new Error('no CDP target');
  const ws = new WebSocket(t.webSocketDebuggerUrl);
  await new Promise(r => ws.addEventListener('open', r));
  let seq = 0; const handlers = new Map();
  ws.addEventListener('message', e => {
    const m = JSON.parse(e.data);
    if (m.id && handlers.has(m.id)) { handlers.get(m.id)(m); handlers.delete(m.id); }
  });
  const ev = async expr => {
    const r = await new Promise(res => {
      const id = ++seq; handlers.set(id, res);
      ws.send(JSON.stringify({ id, method: 'Runtime.evaluate', params: { expression: expr, returnByValue: true, awaitPromise: true } }));
    });
    return r.result && r.result.result ? r.result.result.value : null;
  };
  async function waitFor(fn, timeout = 30000) {
    const t0 = Date.now();
    while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(500); }
    return false;
  }

  if (mode === 'set') {
    console.log('连接诊断:', await ev('JSON.stringify({ax:typeof window.AXDebug, api:typeof window.MusicAPI, url:location.href})'));
    const ready = await waitFor(async () => (await ev('!!window.AXDebug')) === true);
    if (!ready) throw new Error('app not ready');
    await ev('localStorage.setItem("ax_agreement_mobile_v1","1")');
    await ev('AXDebug.playSongs([{id:"restart-test-001",title:"进程重启测试曲",artist:"AX Music",online:false,cover:""}],0,false)');
    await sleep(3000);
    const saved = await ev('(function(){try{var d=JSON.parse(localStorage.getItem("ax_mobile_data_v1")||"{}"),s=d.lastSession;return JSON.stringify({has:!!s,title:s&&s.songs&&s.songs[s.index]?s.songs[s.index].title:""})}catch(e){return "ERR:"+e.message}})()');
    console.log('已保存会话:', saved);
  } else {
    const ready = await waitFor(async () => {
      const x = await ev('window.AXDebug ? (AXDebug.state.current||"") : ""');
      return !!x && x !== '正在获取音源…';
    }, 40000);
    const restored = await ev('window.AXDebug ? AXDebug.state.current : ""');
    const sess = await ev('(function(){try{var s=JSON.parse(localStorage.getItem("ax_mobile_data_v1")||"{}").lastSession;return s&&s.songs?s.songs[s.index].title:""}catch(e){return ""}})()');
    console.log('重启后界面歌曲:', restored);
    console.log('重启后持久化会话:', sess);
    console.log(ready && restored === '进程重启测试曲' && sess === '进程重启测试曲' ? '✓ 真实进程重启后播放记忆恢复成功' : '✗ 播放记忆恢复失败');
  }
  ws.close();
}
main().catch(e => { console.error('FATAL', e.message); process.exit(1); });
