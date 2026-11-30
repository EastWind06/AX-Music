/**
 * 多平台数据抓取模块（QQ 音乐 / 酷狗音乐）
 * 负责歌单搜索/详情、QQ 公开歌单导入、歌手搜索/热门歌曲/专辑、专辑详情
 */
const { net } = require('electron');
const http = require('http');
const https = require('https');

const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const UA_MB = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';

/** 统一 HTTP → JSON 请求封装（走系统代理，自带超时与兜底） */
function requestJson(method, url, headers, body = null, timeout = 12000) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    try {
      const req = net.request({ method, url, redirect: 'follow' });
      Object.entries(headers || {}).forEach(([k, v]) => req.setHeader(k, v));
      const timer = setTimeout(() => { try { req.abort(); } catch (_) {} finish(null); }, timeout);
      req.on('response', res => {
        if (process.env.AX_DEBUG_NET) console.log('[netJson]', method, res.statusCode, String(url).slice(0, 90));
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          try { finish(JSON.parse(text)); } catch (_) { finish(null); }
        });
      });
      req.on('error', e => {
        if (process.env.AX_DEBUG_NET) console.log('[netJson] error', e.message, String(url).slice(0, 80));
        clearTimeout(timer);
        finish(null);
      });
      if (body != null) req.write(body);
      req.end();
    } catch (_) {
      finish(null);
    }
  });
}

const httpJson = (url, headers, timeout = 12000) => requestJson('GET', url, headers, null, timeout);
const httpPostJson = (url, headers, body, timeout = 12000) => requestJson('POST', url, headers, body, timeout);

/**
 * 原生直连 GET → JSON（不读 https_proxy 环境变量）。
 * Electron 的 net.request 会继承系统/环境代理，某些代理会污染 QQ 音乐请求导致返回空；
 * 这里用 Node 原生 https 直连，绕过代理，解决 QQ 歌单/歌手接口随机为空的问题。
 */
function httpJsonDirect(url, headers, timeout = 12000) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    try {
      const u = new URL(url);
      const lib = u.protocol === 'https:' ? https : http;
      const req = lib.get(u, { headers: headers || {} }, res => {
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          try { finish(JSON.parse(text)); } catch (_) { finish(null); }
        });
      });
      const timer = setTimeout(() => { try { req.destroy(); } catch (_) {} finish(null); }, timeout);
      req.on('error', () => { clearTimeout(timer); finish(null); });
      req.setTimeout(timeout, () => { try { req.destroy(); } catch (_) {} });
    } catch (_) {
      finish(null);
    }
  });
}

/* ---- QQ 音乐接口：多端点轮换 + 全局节流 + 失败退避，缓解限流 ---- */
const QQ_MUSICU_HOSTS = [
  'https://u.y.qq.com/cgi-bin/musicu.fcg',
  'https://c.y.qq.com/cgi-bin/musicu.fcg',
  'https://y.qq.com/cgi-bin/musicu.fcg'
];
let qqHostCursor = 0;
let qqChain = Promise.resolve();      // 全局串行队列：请求间隔 ≥ 260ms
let qqLastAt = 0;
const QQ_MIN_GAP = 260;

/** 串行化 QQ 请求，控制最小间隔，避免并发触发限流 */
function qqThrottled(task) {
  const run = qqChain.then(async () => {
    const wait = QQ_MIN_GAP - (Date.now() - qqLastAt);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    qqLastAt = Date.now();
    return task();
  });
  qqChain = run.catch(() => {});
  return run;
}

function qqMusicu(req) {
  const payload = { comm: { ct: 19, cv: 1859, uin: '0' }, req };
  const data = encodeURIComponent(JSON.stringify(payload));
  const headers = {
    'User-Agent': UA_PC,
    Referer: 'https://y.qq.com/portal/player.html',
    Origin: 'https://y.qq.com',
    Cookie: 'uin=0; fromurl=https%3A%2F%2Fy.qq.com%2F'
  };
  return qqThrottled(async () => {
    let last = null;
    // 主端点 + 轮换端点，最多尝试 3 次；被限流（返回空/异常）时换域名重试
    for (let i = 0; i < QQ_MUSICU_HOSTS.length; i++) {
      const host = QQ_MUSICU_HOSTS[(qqHostCursor + i) % QQ_MUSICU_HOSTS.length];
      last = await httpJsonDirect(host + '?data=' + data, headers, 12000);
      const body = last && last.req && last.req.data && last.req.data.body;
      if (body && (last.code === 0 || last.req.code === 0 || body.code === 0 || Object.keys(body).length)) {
        qqHostCursor = (qqHostCursor + i + 1) % QQ_MUSICU_HOSTS.length;
        return last;
      }
      if (i < QQ_MUSICU_HOSTS.length - 1) await new Promise(r => setTimeout(r, 350 * (i + 1)));
    }
    return last;
  });
}

function qqAlbumCover(mid) {
  return mid ? 'https://y.qq.com/music/photo_new/T002R300x300M000' + mid + '.jpg' : '';
}

function parseKugouFilename(fn) {
  const str = String(fn || '');
  const cut = str.indexOf(' - ');
  return {
    artist: cut > 0 ? str.slice(0, cut) : '',
    title: cut > 0 ? str.slice(cut + 3) : str
  };
}

/* ---------------- 歌单 ---------------- */
async function qqPlaylistSearch(keyword, limit) {
  const j = await qqMusicu({
    module: 'music.search.SearchCgiService',
    method: 'DoSearchForQQMusicDesktop',
    param: { query: keyword, search_type: 3, num_per_page: limit, page_num: 1 }
  });
  const body = j && j.req && j.req.data && j.req.data.body;
  const list = (body && body.songlist && body.songlist.list) || [];
  return list.map(p => ({
    id: String(p.dissid || p.dissId || ''),
    name: p.dissname || p.title || '未命名歌单',
    cover: String(p.imgurl || '').replace(/^http:/, 'https:'),
    description: (p.creator && p.creator.name) ? 'by ' + p.creator.name : '',
    count: p.song_count || 0,
    playCount: p.listennum || 0,
    platform: 'tx'
  })).filter(p => p.id);
}

async function qqPlaylistDetail(id) {
  const j = await qqMusicu({
    module: 'music.srfDissInfo.aiDissInfo',
    method: 'uniform_get_Dissinfo',
    param: { disstid: Number(id) || id, enc_host_uin: '', tag: 1, userinfo: 1, song_begin: 0, song_num: 300 }
  });
  const data = (j && j.req && j.req.data) || {};
  const info = data.dirinfo || {};
  const songs = (data.songlist || []).map(s => ({
    id: s.mid || String(s.id || ''),
    title: s.name || s.title || '',
    artist: (s.singer || []).map(x => x.name).filter(Boolean).join(' / '),
    album: (s.album && s.album.name) || '',
    cover: qqAlbumCover(s.album && s.album.mid),
    duration: (s.interval || 0) * 1000,
    source: 'tx'
  })).filter(s => s.title);
  return {
    ok: songs.length > 0,
    name: info.title || '',
    cover: info.picurl ? String(info.picurl).replace(/^http:/, 'https:') : '',
    description: info.desc || (info.creator && info.creator.name ? 'by ' + info.creator.name : ''),
    songs
  };
}

async function qqUserPlaylists(uin) {
  const j = await httpPostJson(
    'https://c.y.qq.com/rsc/fcgi-bin/fcg_user_created_diss',
    { 'User-Agent': UA_PC, Referer: 'https://y.qq.com/', 'Content-Type': 'application/x-www-form-urlencoded' },
    'size=100&inCharset=utf8&outCharset=utf8&hostuin=' + encodeURIComponent(uin)
  );
  if (!j || j.code !== 0) return { ok: false, nickname: '', list: [], error: 'QQ 音乐接口响应异常' };
  const data = j.data || {};
  const nickname = String(data.hostname || '').trim();
  const list = (Array.isArray(data.disslist) ? data.disslist : []).map(p => ({
    id: String(p.tid || ''),
    name: p.diss_name || '未命名歌单',
    cover: String(p.diss_cover || '').replace(/^http:/, 'https:'),
    description: nickname ? 'by ' + nickname : '',
    count: p.song_cnt || 0,
    playCount: p.listen_num || 0,
    platform: 'tx'
  })).filter(p => p.id && Number(p.id) > 0);
  if (!nickname && !list.length) return { ok: false, nickname: '', list: [], error: '未找到该 QQ 号，或对方未公开主页' };
  return { ok: true, nickname, list };
}

async function kgPlaylistSearch(keyword, limit) {
  const url = 'http://mobilecdn.kugou.com/api/v3/search/special?keyword=' + encodeURIComponent(keyword) +
    '&page=1&pagesize=' + limit + '&showtype=3';
  const j = await httpJson(url, { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
  const list = (j && j.data && j.data.info) || [];
  return list.map(p => ({
    id: String(p.specialid || ''),
    name: p.specialname || '未命名歌单',
    cover: String(p.imgurl || '').replace('{size}', '240').replace(/^http:/, 'https:'),
    description: p.nickname ? 'by ' + p.nickname : '',
    count: p.songcount || 0,
    playCount: p.playcount || 0,
    platform: 'kg'
  })).filter(p => p.id);
}

async function kgPlaylistDetail(id) {
  const sid = encodeURIComponent(id);
  const metaRes = await httpJson('https://m.kugou.com/plist/list/' + sid + '?json=true',
    { 'User-Agent': UA_MB, Referer: 'https://m.kugou.com/' });
  const meta = (metaRes && metaRes.info && metaRes.info.list) || {};

  let raw = [];
  let total = 0;
  for (let page = 1; page <= 3; page++) {
    const j = await httpJson('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid +
      '&page=' + page + '&pagesize=100&version=8000',
      { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    const info = j && j.data && j.data.info;
    if (!info || !info.length) break;
    total = (j.data && j.data.total) || info.length;
    raw = raw.concat(info);
    if (raw.length >= Math.min(total, 200)) break;
  }

  const seen = new Set();
  const songs = raw.map(s => {
    const { artist, title } = parseKugouFilename(s.filename);
    return {
      id: s.hash,
      title,
      artist,
      album: s.album_name || '',
      cover: '',
      duration: (s.duration || 0) * 1000,
      songmid: s.hash,
      source: 'kg'
    };
  }).filter(s => {
    if (!s.title || !s.id || seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });

  return {
    ok: songs.length > 0,
    name: meta.specialname || '',
    cover: String(meta.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:'),
    description: (meta.tags || []).map(t => t.tagname).filter(Boolean).join(' · '),
    songs
  };
}

/* ---------------- 歌手与专辑 ---------------- */
async function qqArtistSearch(keyword, limit) {
  const j = await qqMusicu({
    module: 'music.search.SearchCgiService',
    method: 'DoSearchForQQMusicDesktop',
    param: { query: keyword, search_type: 1, num_per_page: limit, page_num: 1 }
  });
  const body = j && j.req && j.req.data && j.req.data.body;
  const list = (body && body.singer && body.singer.list) || [];
  return list.map(a => ({
    id: String(a.singerID || a.singerMID || ''),
    name: a.singerName || '未知歌手',
    cover: String(a.singerPic || '').replace(/^http:/, 'https:'),
    alias: [],
    albumSize: a.albumNum || 0,
    musicSize: a.songNum || 0,
    platform: 'tx'
  })).filter(a => a.id && a.id !== '0');
}

async function kgArtistSearch(keyword, limit) {
  const url = 'http://mobilecdn.kugou.com/api/v3/search/singer?keyword=' + encodeURIComponent(keyword) +
    '&page=1&pagesize=' + limit;
  const j = await httpJson(url, { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
  const list = (j && j.data) || [];
  return list.map(a => ({
    id: String(a.singerid || ''),
    name: a.singername || '未知歌手',
    cover: '',
    alias: [],
    albumSize: 0,
    musicSize: 0,
    platform: 'kg'
  })).filter(a => a.id && a.id !== '0');
}

async function qqArtistSongs(id, name, limit) {
  const j = await qqMusicu({
    module: 'music.search.SearchCgiService',
    method: 'DoSearchForQQMusicDesktop',
    param: { query: name, search_type: 0, num_per_page: Math.max(1, Math.min(60, Math.max(limit, 40))), page_num: 1 }
  });
  const body = j && j.req && j.req.data && j.req.data.body;
  const raw = (body && body.song && body.song.list) || [];
  const sid = String(id);
  const own = raw.filter(s => (s.singer || []).some(x => String(x.id) === sid));
  const pool = own.length ? own : raw;
  return pool.slice(0, limit).map(s => {
    const singers = (s.singer || []).map(x => x.name || x.title).filter(Boolean);
    const mid = s.mid || s.songmid || '';
    return {
      id: mid || String(s.id || ''),
      songmid: mid,
      title: s.name || s.songname || s.title || '未知歌曲',
      artist: singers.join(' / '),
      album: (s.album && s.album.name) || '',
      cover: qqAlbumCover(s.album && s.album.mid),
      duration: (s.interval || 0) * 1000,
      source: 'tx'
    };
  }).filter(s => s.title && s.title !== '未知歌曲');
}

async function qqArtistAlbums(id, limit) {
  const url = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_singer_album.fcg?singerid=' + encodeURIComponent(id) +
    '&begin=0&num=' + limit + '&order=time';
  const j = await httpJson(url, { 'User-Agent': UA_PC, Referer: 'https://y.qq.com/' });
  const list = (j && j.data && j.data.list) || [];
  return list.map(a => {
    const mid = a.albumMID;
    return {
      id: String(a.albumID || mid || ''),
      name: a.albumName || '未知专辑',
      cover: qqAlbumCover(mid),
      size: (a.latest_song && a.latest_song.song_count) || 0,
      year: String(a.pubTime || '').slice(0, 4),
      type: a.albumtype || '',
      platform: 'tx'
    };
  }).filter(a => a.id);
}

async function kgArtistSongs(id, limit) {
  let raw = [];
  for (let page = 1; page <= 2 && raw.length < limit; page++) {
    const j = await httpJson('http://mobilecdn.kugou.com/api/v3/singer/song?singerid=' + encodeURIComponent(id) +
      '&page=' + page + '&pagesize=50', { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    const info = j && j.data && j.data.info;
    if (!info || !info.length) break;
    raw = raw.concat(info);
  }
  return raw.slice(0, limit).map(s => {
    const { artist, title } = parseKugouFilename(s.filename);
    return {
      id: s.hash || String(s.audio_id || ''),
      songmid: s.hash || '',
      title,
      artist,
      album: s.album_name || '',
      cover: '',
      duration: (s.duration || 0) * 1000,
      source: 'kg'
    };
  }).filter(s => s.title);
}

async function kgArtistAlbums(id, limit) {
  const url = 'http://mobilecdn.kugou.com/api/v3/singer/album?singerid=' + encodeURIComponent(id) +
    '&page=1&pagesize=' + limit;
  const j = await httpJson(url, { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
  const list = (j && j.data && j.data.info) || [];
  return list.map(a => ({
    id: String(a.albumid || ''),
    name: a.albumname || '未知专辑',
    cover: String(a.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:'),
    size: a.songcount || 0,
    year: String(a.publishtime || '').slice(0, 4),
    type: '',
    platform: 'kg'
  })).filter(a => a.id);
}

async function qqAlbumDetail(id) {
  const key = /^[a-fA-F0-9]{20,}$/.test(String(id)) ? 'albummid' : 'albumid';
  const url = 'https://c.y.qq.com/v8/fcg-bin/fcg_v8_album_info_cp.fcg?' + key + '=' + encodeURIComponent(id) + '&format=json';
  const j = await httpJson(url, { 'User-Agent': UA_PC, Referer: 'https://y.qq.com/' });
  const d = (j && j.data) || {};
  const list = d.list || [];
  const mid = d.mid || (list[0] && list[0].albummid);
  const cover = qqAlbumCover(mid);
  const songs = list.map(s => {
    const singers = (s.singer || []).map(x => x.name).filter(Boolean);
    return {
      id: s.songmid || String(s.songid || ''),
      songmid: s.songmid || '',
      title: s.songname || s.title || '未知歌曲',
      artist: singers.join(' / '),
      album: d.name || '',
      cover,
      duration: (s.interval || 0) * 1000,
      source: 'tx'
    };
  }).filter(s => s.title);
  const artist = (list[0] && list[0].singer && list[0].singer[0] && list[0].singer[0].name) || '';
  return {
    ok: songs.length > 0,
    name: d.name || '',
    cover,
    desc: d.desc || '',
    artist,
    publishTime: d.aDate || '',
    songs
  };
}

async function kgAlbumDetail(id) {
  const metaRes = await httpJson('https://m.kugou.com/plist/list/' + encodeURIComponent(id) + '?json=true',
    { 'User-Agent': UA_MB, Referer: 'https://m.kugou.com/' });
  const meta = (metaRes && metaRes.info && metaRes.info.list) || {};
  let raw = [];
  for (let page = 1; page <= 3; page++) {
    const j = await httpJson('http://mobilecdn.kugou.com/api/v3/album/song?albumid=' + encodeURIComponent(id) +
      '&page=' + page + '&pagesize=100&version=8000', { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    const info = j && j.data && j.data.info;
    if (!info || !info.length) break;
    raw = raw.concat(info);
    if (raw.length >= 200) break;
  }
  const cover = String(meta.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:');
  const songs = raw.map(s => {
    const { artist, title } = parseKugouFilename(s.filename);
    return {
      id: s.hash || String(s.audio_id || ''),
      songmid: s.hash || '',
      title,
      artist,
      album: meta.albumname || '',
      cover,
      duration: (s.duration || 0) * 1000,
      source: 'kg'
    };
  }).filter(s => s.title);
  return {
    ok: songs.length > 0,
    name: meta.albumname || '',
    cover,
    desc: meta.intro || '',
    artist: meta.singername || '',
    publishTime: meta.publishtime || '',
    songs
  };
}

module.exports = {
  qqPlaylistSearch,
  qqPlaylistDetail,
  qqUserPlaylists,
  kgPlaylistSearch,
  kgPlaylistDetail,
  qqArtistSearch,
  kgArtistSearch,
  qqArtistSongs,
  qqArtistAlbums,
  kgArtistSongs,
  kgArtistAlbums,
  qqAlbumDetail,
  kgAlbumDetail
};
