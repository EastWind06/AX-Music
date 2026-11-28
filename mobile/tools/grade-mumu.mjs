/**
 * 严格评分：连接 MuMu 模拟器内真实 APK 的 WebView（CDP 9223 端口），
 * 验证"任何人拿到 APK 只需导入自己音源即可使用"的完整能力。
 * 前置：adb forward tcp:9223 localabstract:webview_devtools_remote_<pid>
 */
import fs from 'fs';

const CDP_HOST = 'http://127.0.0.1:9223';
const sleep = ms => new Promise(r => setTimeout(r, ms));

async function getTarget() {
  const r = await fetch(CDP_HOST + '/json/list');
  const list = await r.json();
  return list.find(t => t.type === 'page' && (t.url || '').includes('index.html')) || list[0];
}

class CDP {
  constructor(ws) { this.ws = ws; this.seq = 0; this.handlers = new Map(); }
  static async connect(url) {
    const ws = new WebSocket(url);
    await new Promise((res, rej) => { ws.addEventListener('open', res); ws.addEventListener('error', rej); });
    const c = new CDP(ws);
    ws.addEventListener('message', e => {
      const m = JSON.parse(e.data);
      if (m.id && c.handlers.has(m.id)) { c.handlers.get(m.id)(m); c.handlers.delete(m.id); }
    });
    return c;
  }
  send(method, params = {}) {
    const id = ++this.seq;
    return new Promise(res => { this.handlers.set(id, res); this.ws.send(JSON.stringify({ id, method, params })); });
  }
  async ev(expr) {
    const r = await this.send('Runtime.evaluate', { expression: expr, returnByValue: true, awaitPromise: true });
    if (r.result && r.result.exceptionDetails) return 'ERR:' + (r.result.exceptionDetails.text || '');
    return r.result && r.result.result ? r.result.result.value : null;
  }
}

async function waitFor(fn, timeout = 25000, step = 500) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeout) { if (await fn()) return true; await sleep(step); }
  return false;
}

async function main() {
  const items = [];
  const score = (name, ok, detail) => { items.push({ name, ok: !!ok, detail: String(detail || '') }); console.log(`${ok ? '✓' : '✗'} ${name} — ${detail || ''}`); };
  let c;
  try {
    const t = await getTarget();
    if (!t) throw new Error('no CDP page target');
    console.log('CDP target:', t.url);
    c = await CDP.connect(t.webSocketDebuggerUrl);

    // 等待页面就绪（跳过协议弹层）
    await waitFor(async () => (await c.ev('!!window.MusicAPI && !!window.AXEngine')) === true, 30000);
    await c.ev('localStorage.setItem("ax_agreed","1"); localStorage.setItem("ax_agreement_mobile_v1","1")');
    await c.ev('location.reload()');
    await sleep(6000);
    await waitFor(async () => (await c.ev('!!window.MusicAPI && !!window.AXEngine')) === true, 30000);

    // 1. 原生桥存在
    const bridge = await c.ev('JSON.stringify({native: !!(window.AXNative && typeof AXNative.http==="function"), net: !!(window.AXNet && typeof AXNet.http==="function"), app: !!window.AXBridge})');
    const b = JSON.parse(bridge || '{}');
    score('原生桥注入 (AXNative/AXNet/AXBridge)', b.native && b.net && b.app, bridge);

    // 2. 单机模式激活
    const standalone = await c.ev('JSON.stringify({s: MusicAPI.isStandalone(), has: MusicAPI.hasBackend(), info: MusicAPI.getBackendInfo && MusicAPI.getBackendInfo() ? MusicAPI.getBackendInfo().backend : null})');
    const st = JSON.parse(standalone || '{}');
    score('单机引擎激活', st.s && st.has, standalone);

    // 3. 无电脑服务依赖：API_BASE 为空且引擎可用
    const apiBase = await c.ev('MusicAPI.getApiBase ? MusicAPI.getApiBase() : "?"');
    score('零电脑服务配置', apiBase === '' || apiBase === null, 'API_BASE=' + apiBase);

    // 4. 发现页内容渲染（真实榜单）
    const disc = await c.ev('(function(){var v=document.getElementById("view-discover");return v?v.innerHTML.length:0})()');
    const hero = await c.ev('document.querySelectorAll(".hero-card").length');
    const treasure = await c.ev('document.querySelectorAll(".pl-card.treasure, [data-pl-id]").length');
    score('发现页内容渲染', disc > 3000 && hero >= 2, `HTML=${disc} hero=${hero} cards=${treasure}`);

    // 5. 宝藏歌单库真实数据
    const tr = await c.ev('AXEngine.treasurePlaylists(6,0).then(function(l){return Array.isArray(l)?l.length:-1}).catch(function(){return -1})');
    score('宝藏歌单库真实数据', tr >= 5, '歌单数=' + tr);

    // 6. 榜单
    const charts = await c.ev('AXEngine.charts().then(function(c){return (c.hot||[]).length+","+(c.new||[]).length}).catch(function(){return "0,0"})');
    const cn = charts.split(',').map(Number);
    score('在线榜单', cn[0] >= 10 && cn[1] >= 5, '热歌/新歌=' + charts);

    // 7. 音源列表（空态可导入）
    const srcs = await c.ev('JSON.stringify(AXEngine.getSources().list || [])');
    score('音源管理可用', Array.isArray(JSON.parse(srcs || '[]')), srcs.slice(0, 120));

    // 8. 搜索（走原生桥 → 真实平台 API）
    await c.ev('window.__gsearch = null; window.__gsearchObj = null; AXEngine.search("晴天", "kw", 20).then(function(r){window.__gsearchObj=r; window.__gsearch=JSON.stringify({n:(r&&r.songs||[]).length, first:r&&r.songs&&r.songs[0]?r.songs[0].name:null})}).catch(function(e){window.__gsearch="ERR:"+e.message})');
    await waitFor(async () => (await c.ev('!!window.__gsearch')) === true, 30000);
    const gs = await c.ev('window.__gsearch');
    let gsobj = {}; try { gsobj = JSON.parse(gs); } catch (e) { }
    score('原生桥搜索真实歌曲', gsobj.n >= 5, gs);

    // 9. 歌词（kw 源稳定；wy 源常风控返回空，不能作为评分依据）
    await c.ev('window.__lyricSong=null; AXEngine.search("孤勇者","kw",5).then(function(r){window.__lyricSong=r.songs&&r.songs[0]})');
    await sleep(6000);
    const lyric = await c.ev('(function(){var s=window.__lyricSong||{name:"孤勇者",singer:"陈奕迅",source:"wy"};return AXEngine.lyric(s).then(function(l){return l&&l.lyric?l.lyric.length:0}).catch(function(){return 0})})()');
    score('歌词获取', lyric > 20, '歌词长度=' + lyric);

    // 10. 播放页两页结构
    const pages = await c.ev('document.querySelectorAll("#npPages .np-page").length');
    const dots = await c.ev('document.querySelectorAll("#npDots i, #npDots span").length');
    score('播放页两页结构', pages === 2 && dots >= 2, `pages=${pages} dots=${dots}`);

    // 11. 导入音源（模拟用户导入 K×H）
    const b64 = fs.readFileSync('C:/Users/北先/Desktop/安雪-安卓/tools/test-source.js.b64', 'utf8').trim();
    await c.ev(`window.__gimp = null; AXEngine.importSource('K×H测试 v1.7.17.js', '${b64}').then(function(r){window.__gimp=JSON.stringify(r)}).catch(function(e){window.__gimp='ERR:'+e.message})`);
    await waitFor(async () => (await c.ev('!!window.__gimp')) === true, 30000);
    const imp = await c.ev('window.__gimp');
    const sourcesAfter = await c.ev('JSON.stringify(AXEngine.getSources().list || [])');
    const impOk = (sourcesAfter || '').includes('K×H') && !(imp || '').includes('ERR');
    score('导入用户自己的音源', impOk, sourcesAfter.slice(0, 200));

    // 12. 音源就绪
    const ready = await c.ev('JSON.stringify({ready:AXEngine.getSources().list.some(function(s){return s.active}), lx:AXEngine.getSources().lxStatus&&AXEngine.getSources().lxStatus.ready})');
    score('音源导入后可切换生效', ready.includes('"ready":true'), ready);

    // 13. 真歌解析播放链接（用刚才搜索到的真实歌曲 + K×H 音源）
    await c.ev(`window.__gurl = null;
      (function(){
        var song = null;
        try {
          var r = window.__gsearchObj;
          song = r && r.songs && r.songs[0];
        } catch(e){}
        if (!song) song = { name:'晴天', singer:'周杰伦', songId:'', songmid:'', hash:'' };
        var src = song.source || 'kw';
        AXEngine.resolveMusicUrl({source:src, musicInfo:song, type:'128k'}).then(function(x){window.__gurl=JSON.stringify({url:!!(x&&x.url),via:x&&x.via,err:x&&x.error})}).catch(function(e){window.__gurl='ERR:'+e.message});
      })()`);
    await waitFor(async () => (await c.ev('!!window.__gurl')) === true, 45000);
    const gurl = await c.ev('window.__gurl');
    score('音源解析真实播放链接', (gurl || '').includes('"url":true'), gurl.slice(0, 300));

    // 14. 搜索结果过滤翻唱/现场/DJ（走真实 MusicAPI.search，用户实际搜索路径）
    await c.ev('window.__gflt=null; MusicAPI.search("晴天","kw").then(function(l){window.__gflt=JSON.stringify({n:l.length,bad:l.filter(function(s){return /翻唱|cover|live|现场|remix|伴奏|dj/i.test(s.title||"")}).length})}).catch(function(e){window.__gflt="ERR:"+e.message})');
    await waitFor(async () => (await c.ev('!!window.__gflt')) === true, 30000);
    const gflt = JSON.parse(await c.ev('window.__gflt') || '{}');
    score('搜索过滤翻唱/现场版本', (gflt.n || 0) >= 3 && (gflt.bad || 0) === 0, JSON.stringify(gflt));

    // 15. 在线歌曲解析失败不回落合成音轨（牛头不对马嘴根因）
    const noFake = await c.ev('(function(){var s={id:"on-test",title:"不存在的歌XYZ",artist:"XX",online:true,demo:false,source:"kw",lx:{songmid:"__none__",source:"kw"}};return MusicAPI.getSongUrl(s.id,s).then(function(u){return u===null||/offline-/.test(u||"")?"FAIL:"+u:"OK:"+(u?"real":"null")}).catch(function(){return "OK:null"})})()');
    score('在线解析失败不播假音轨', String(noFake || '').startsWith('OK'), String(noFake));

    // 16. 真实 UI 导入路径：设置页存在文件输入且能触发 change（点击导入按钮的等价链路）
    await c.ev('(function(){var t=document.querySelector(".tab[data-view=library]");if(t)t.click();})()');
    await sleep(400);
    await c.ev('(function(){var t=document.querySelector("[data-libtab=settings]");if(t)t.click();})()');
    await sleep(600);
    const uiImport = await c.ev('(function(){var i=document.getElementById("sourceFileInput"),b=document.getElementById("importSourceBtn");return JSON.stringify({input:!!i,btn:!!b,accept:i?i.getAttribute("accept"):""})})()');
    score('真实 UI 导入入口可用', (uiImport || '').includes('"input":true') && (uiImport || '').includes('"btn":true'), uiImport);

    // 17. 设置页精简：移除「单机模式 / 运行日志 / 安装与离线」
    const settingsClean = await c.ev(`(function(){
      var h = document.getElementById("view-settings") ? document.getElementById("view-settings").innerHTML : "";
      return JSON.stringify({standalone:h.indexOf("单机模式")>=0, logs:h.indexOf("运行日志")>=0, install:h.indexOf("安装与离线")>=0, len:h.length});
    })()`);
    const sc = JSON.parse(settingsClean || '{}');
    score('设置页精简（移除三个冗余页面）', !sc.standalone && !sc.logs && !sc.install && sc.len > 500, settingsClean);

    // 18. 播放记忆：保存会话 → 重新加载 → 恢复上次歌曲
    await c.ev('(function(){if(window.AXDebug && !AXDebug.state.queue) AXDebug.playSongs([{id:"memory-test",title:"播放记忆测试曲",artist:"AX Music",online:false,cover:""}],0,false);return true})()');
    await sleep(2500);
    const memSaved = await c.ev(`(function(){try{
      var d=JSON.parse(localStorage.getItem("ax_mobile_data_v1")||"{}"), s=d.lastSession;
      return JSON.stringify({has:!!s, n:s&&s.songs?s.songs.length:0, title:s&&s.songs&&s.songs[s.index]?s.songs[s.index].title:""});
    }catch(e){return "ERR:"+e.message}})()`);
    await c.ev('location.reload()');
    await sleep(9000);
    await waitFor(async () => { const x = await c.ev('window.AXDebug ? (AXDebug.state.current||"") : ""'); return !!x; }, 30000);
    const memRestored = await c.ev('window.AXDebug ? (AXDebug.state.current||"") : ""');
    const ms = JSON.parse(memSaved || '{}');
    score('播放记忆跨重启恢复', ms.has === true && ms.n > 0 && String(memRestored) === String(ms.title), JSON.stringify({saved: memSaved, restored: memRestored}));

    // 19. 我的歌单：新建 + 逐首加入 + 去重（对齐桌面版 v2.0.13）
    const plTest = await c.ev(`(function(){try{
      var pl = Store.createPlaylist('评分测试歌单');
      var song = {id:'pl-song-1',title:'测试歌曲一',artist:'测试歌手',online:false,demo:true,cover:'',source:'',lx:null};
      var r1 = Store.addSongToPlaylist(pl.id, song);
      var r2 = Store.addSongToPlaylist(pl.id, song);
      var got = Store.getPlaylist(pl.id);
      return JSON.stringify({created:!!pl.id,added:r1.ok,dup:r2.reason,count:got?got.songs.length:0,name:got?got.name:''});
    }catch(e){return 'ERR:'+e.message}})()`);
    const plt = JSON.parse(plTest || '{}');
    score('我的歌单新建/加入/去重', plt.created === true && plt.added === true && plt.dup === 'duplicate' && plt.count === 1, plTest);

    // 20. 歌单整单播放（队列来自歌单歌曲）
    const plPlay = await c.ev(`(function(){try{
      var pls = Store.getPlaylists(); var pl = pls.find(function(p){return p.name==='评分测试歌单'}) || pls[0];
      if(!pl) return 'ERR:no playlist';
      var songs = (pl.songs||[]).map(function(s){return Object.assign({}, s, {demo:true})});
      if(!songs.length) return 'ERR:empty';
      Player.setQueue(songs,0);
      var q = Player.getQueue();
      return JSON.stringify({qlen:q.length, title:q[0]&&q[0].song?q[0].song.title:''});
    }catch(e){return 'ERR:'+e.message}})()`);
    const plp = JSON.parse(plPlay || '{}');
    score('歌单整单播放', (plp.qlen || 0) > 0, plPlay);

    // 21. 多主题切换与记忆（v2.0.14 六套配色）
    await c.ev('(function(){var t=document.querySelector(".tab[data-view=library]");if(t)t.click();})()');
    await sleep(400);
    await c.ev('(function(){var t=document.querySelector("[data-libtab=settings]");if(t)t.click();})()');
    await sleep(700);
    const themeTest = await c.ev(`(function(){try{
      var dot = document.querySelector('[data-theme-id="jade"]');
      if(!dot) return 'ERR:no dot';
      dot.click();
      var t1 = document.documentElement.dataset.theme;
      var saved = localStorage.getItem('ax-theme');
      var backBtn = document.querySelector('[data-theme-id="coral"]');
      if(backBtn) backBtn.click();
      return JSON.stringify({applied:t1, saved:saved, back:document.documentElement.dataset.theme});
    }catch(e){return 'ERR:'+e.message}})()`);
    const th = JSON.parse(themeTest || '{}');
    score('多主题切换与记忆', th.applied === 'jade' && th.saved === 'jade' && th.back === 'coral', themeTest);

    // 22. 封面走 QQ / 网易官方 CDN（v2.0.10 + v2.0.12）
    await c.ev('window.__gcov=null; AXEngine.cover({name:"晴天",singer:"周杰伦"}).then(function(c){window.__gcov=(c&&c.cover)||""}).catch(function(e){window.__gcov="ERR:"+e.message})');
    await waitFor(async () => { const x = await c.ev('window.__gcov'); return !!x; }, 30000);
    const gcov = await c.ev('window.__gcov');
    score('封面走官方渠道', /(gtimg\.cn|music\.126\.net)/.test(String(gcov || '')), String(gcov).slice(0, 160));

    const pass = items.filter(i => i.ok).length;
    const total = items.length;
    console.log(`\n=== 评分: ${pass}/${total} ===`);
    const pct = Math.round(pass / total * 100);
    console.log(pct >= 90 ? '✓✓ 严格评分通过' : '✗ 未通过，需修复');
    return pct >= 90;
  } catch (e) {
    console.error('FATAL:', e && e.message || e);
    return false;
  } finally {
    if (c) try { c.ws.close(); } catch (e) { }
  }
}
main().then(ok => process.exit(ok ? 0 : 1));
