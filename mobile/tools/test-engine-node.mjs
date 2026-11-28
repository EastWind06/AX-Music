/**
 * test-engine-node.mjs - 单机引擎 Node 集成测试
 * 模拟浏览器全局环境（localStorage/btoa/AXNet 垫片），驱动 AXEngine 完成全链路：
 * 模块加载 → 导入 K×H 音源 → 搜索 → 取播放链接。
 */
import { readFileSync } from 'fs';

const store = {};
globalThis.self = globalThis;
globalThis.localStorage = {
  getItem: k => (k in store ? store[k] : null),
  setItem: (k, v) => { store[k] = String(v); },
  removeItem: k => { delete store[k]; }
};
globalThis.btoa = s => Buffer.from(s, 'binary').toString('base64');
globalThis.atob = s => Buffer.from(s, 'base64').toString('binary');

// AXNet 垫片：与测试浏览器注入的版本同构（fetch 实现）
globalThis.AXNet = {
  http(id, optsJson) {
    const o = JSON.parse(optsJson);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), o.timeout || 6000);
    const hdrs = { ...(o.headers || {}) };
    delete hdrs['Content-Length'];
    fetch(o.url, {
      method: o.method || 'GET',
      headers: hdrs,
      body: (o.method && o.method !== 'GET' && o.method !== 'HEAD') ? o.body : undefined,
      signal: ctrl.signal,
      redirect: 'follow'
    }).then(async res => {
      clearTimeout(t);
      const headers = {};
      res.headers.forEach((v, k) => { headers[k.toLowerCase()] = v; });
      self.__AXNetDone(id, { status: res.status, headers, body: await res.text() });
    }).catch(e => {
      clearTimeout(t);
      self.__AXNetDone(id, { error: String((e && e.message) || e) });
    });
  }
};

await import('./ax-buffer.js');
await import('./ax-crypto.js');
await import('./ax-net.js');
await import('./ax-sources.js');
await import('./ax-runtime.js');

const E = globalThis.AXEngine;
const log = (...a) => console.log(...a);

// 1. 引擎就绪
await E.ready();
const health = E.health();
log('[1] 引擎就绪:', health.backend, health.version, '| 音源:', health.lxSource);

// 2. 导入 K×H 音源
const scriptPath = process.argv[2] || 'D:/下载/新音源【2608】/K×H测试 v1.7.17.js';
const code = readFileSync(scriptPath, 'utf8');
const b64 = Buffer.from(code, 'utf8').toString('base64');
const imp = E.importSource('K×H测试 v1.7.17.js', b64);
log('[2] 导入音源:', imp.ok ? ('OK ' + imp.file + (imp.name ? ' (' + imp.name + ')' : '')) : ('FAIL ' + imp.error), '| ready:', imp.lxStatus && imp.lxStatus.ready);

// 3. 搜索
const t0 = Date.now();
const r = await E.search('周杰伦', 'kg', 10);
log('[3] 搜索 周杰伦@kg', (Date.now() - t0) + 'ms', '结果', r.songs.length, '首, errors:', JSON.stringify(r.errors));
r.songs.slice(0, 6).forEach((s, i) => log('   ', (i + 1) + '.', s.name, '|', s.singer, '|', (s.qualities || []).join('/')));

// 4. 取播放链接（第一首）
if (r.songs.length) {
  const song = r.songs[0];
  const t1 = Date.now();
  const u = await E.resolveMusicUrl({ source: song.source, musicInfo: song, type: '128k' });
  log('[4] 取链接', (Date.now() - t1) + 'ms', 'via:', u.via, '| url:', u.url ? u.url.slice(0, 90) : ('失败: ' + u.error));
}

// 5. 榜单 + 歌词 + 联想 抽查
const ch = await E.charts();
log('[5] 榜单:', ch.ok ? ('OK hot=' + ch.hot.length + ' new=' + ch.new.length + ' 更新:' + ch.updateTime) : ('FAIL ' + ch.error));
const sg = await E.suggest('稻香');
log('[6] 联想:', (sg.list || []).length, '条', (sg.list || []).slice(0, 3).map(x => x.name || x).join(' / '));
const ly = await E.lyric({ source: 'wy', songmid: '185868', name: '稻香', singer: '周杰伦' });
log('[7] 歌词:', ly.lyric ? ('OK ' + ly.lyric.length + ' 字符, 首行: ' + ly.lyric.split('\n')[0].slice(0, 40)) : '无');
const tr = await E.treasurePlaylists(4, 0);
log('[8] 宝藏歌单:', tr.length, '个', tr.slice(0, 2).map(p => p.name).join(' / '));
log('=== 集成测试完成 ===');
