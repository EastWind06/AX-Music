/**
 * AX Music Mobile - 本地后台服务
 *
 * 一个进程同时负责：
 *   1. 静态托管 app/（手机浏览器 / PWA 入口）
 *   2. 复用桌面版模块提供在线能力：
 *      - /api/search    洛雪 renderer 多平台聚合搜索（网易/酷狗/QQ/酷我/咪咕）
 *      - /api/suggest   搜索联想词（QQ smartbox + 网易 suggest）
 *      - /api/lyric     按平台取歌词（含 KRC 解码、yrc 转 LRC）
 *      - /api/cover     封面跨平台补全
 *      - /api/charts    网易热歌榜 / 新歌榜
 *      - /api/musicurl  播放链接：LX 音源脚本优先 → 网易外链 → 跨平台智能匹配
 *   3. 音源脚本：把 LX 规范的 .js 放进 server/sources/ 即自动加载（与桌面版一致）
 *
 * 用法：node server.js [端口]   （默认 8080）
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const os = require('os');

const ROOT = path.join(__dirname, 'app');
const SERVER_DIR = path.join(__dirname, 'server');
const SOURCES_DIR = path.join(SERVER_DIR, 'sources');
const SETTINGS_FILE = path.join(SERVER_DIR, 'source-settings.json');
const PORT = parseInt(process.argv[2], 10) || 8080;

// 音乐平台均为国内直连可达，代理（尤其本地抓包/加速代理）反而会导致部分域名 404/超时。
// 清除代理环境变量，让 lx-sandbox 走直连；若用户系统开了 IE 代理仍可通过注册表生效。
['HTTP_PROXY', 'http_proxy', 'HTTPS_PROXY', 'https_proxy', 'ALL_PROXY', 'all_proxy']
  .forEach(k => { try { delete process.env[k]; } catch (e) { /* ignore */ } });

/* ---------------- 洛雪模块（与桌面版同源） ---------------- */
const { loadSource, lxRequest } = require('./server/lx-sandbox');
const LXR = require('./server/lx-renderer-search');
const ENRICH = require('./server/lx-enrich');
const SUGGEST = require('./server/lx-suggest');
const SA = require('./server/search-api');   // 内置多平台搜索（普通接口，无风控）

/* ---------------- 音源脚本管理 ---------------- */
let lxSource = null;
let lxSourceMeta = null;

function parseSourceMeta(file) {
  try {
    const head = fs.readFileSync(file, 'utf8').slice(0, 60000);
    return {
      file: path.basename(file),
      name: (head.match(/@name\s+(\S+)/) || [])[1] || path.basename(file, '.js'),
      version: (head.match(/@version\s+(\S+)/) || [])[1] || '',
      author: (head.match(/@author\s+(\S+)/) || [])[1] || ''
    };
  } catch (e) {
    return { file: path.basename(file), name: path.basename(file, '.js'), version: '', author: '' };
  }
}

function statusObj() {
  return {
    ready: !!(lxSource && lxSource.ready()),
    meta: lxSourceMeta || null,
    active: readSourceSettings().activeFile || null
  };
}

function listSources() {
  if (!fs.existsSync(SOURCES_DIR)) return [];
  const ss = readSourceSettings();
  return fs.readdirSync(SOURCES_DIR)
    .filter(f => f.toLowerCase().endsWith('.js'))
    .map(f => parseSourceMeta(path.join(SOURCES_DIR, f)))
    .map(m => ({ ...m, dir: 'user', active: !!(ss.activeFile && ss.activeFile === m.file) }));
}

function readSourceSettings() {
  try { return JSON.parse(fs.readFileSync(SETTINGS_FILE, 'utf8')); }
  catch (e) { return {}; }
}

function writeSourceSettings(s) {
  try { fs.writeFileSync(SETTINGS_FILE, JSON.stringify(s, null, 2)); } catch (e) { /* ignore */ }
}

function startLxSource(file) {
  try {
    let scriptPath = null;
    const wanted = file || readSourceSettings().activeFile;
    if (wanted) {
      const p = path.join(SOURCES_DIR, path.basename(wanted));
      if (fs.existsSync(p)) scriptPath = p;
    }
    if (!scriptPath && fs.existsSync(SOURCES_DIR)) {
      const first = fs.readdirSync(SOURCES_DIR).find(f => f.toLowerCase().endsWith('.js'));
      if (first) scriptPath = path.join(SOURCES_DIR, first);
    }
    if (!scriptPath) {
      lxSource = null; lxSourceMeta = null;
      return { ok: true, loaded: null, message: 'server/sources/ 下暂无音源脚本，播放将使用网易外链兜底' };
    }
    lxSource = loadSource(scriptPath, line => console.log('[LX]', line));
    const meta = lxSource.getMeta();
    lxSourceMeta = (meta && meta.meta) || null;
    const ss = readSourceSettings();
    ss.activeFile = path.basename(scriptPath);
    writeSourceSettings(ss);
    return { ok: true, loaded: path.basename(scriptPath), name: lxSourceMeta && lxSourceMeta.name };
  } catch (e) {
    lxSource = null; lxSourceMeta = null;
    return { ok: false, error: e.message };
  }
}

/* ---------------- 播放链接解析 ---------------- */
/** 校验链接是否为可用音频（桌面版 net:checkUrl 同款逻辑） */
function checkUrl(url, redirects = 0) {
  return new Promise(resolve => {
    if (!url || redirects > 5) return resolve(null);
    lxRequest(url, { method: 'GET', timeout: 8000 }, (err, resp) => {
      if (err) return resolve(null);
      const loc = resp.headers && (resp.headers.location || resp.headers.Location);
      if (resp.statusCode >= 300 && resp.statusCode < 400 && loc) {
        const next = loc.startsWith('http') ? loc : 'https://music.163.com' + loc;
        return resolve(checkUrl(next, redirects + 1));
      }
      const ct = ((resp.headers && resp.headers['content-type']) || '').toLowerCase();
      const ok = resp.statusCode < 400 && (
        ct.includes('audio') || ct.includes('octet-stream') || ct.includes('video') ||
        (resp.body && resp.body.length > 1000 && !ct.includes('text/html'))
      );
      resolve(ok ? url : null);
    });
  });
}

/** 网易免费外链（VIP 歌曲会是 404，由 checkUrl 拦下） */
function wyOuterUrl(songmid) {
  return 'http://music.163.com/song/media/outer/url?id=' + encodeURIComponent(songmid) + '.mp3';
}

/* ---------------- 网易歌单（发现页宝藏歌单库，与桌面版对齐） ---------------- */
function netGetJSON(url) {
  return new Promise((resolve, reject) => {
    lxRequest(url, {
      timeout: 9000,
      headers: { Referer: 'https://music.163.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Cookie: 'appver=2.9.7' }
    }, (err, resp) => {
      if (err) return reject(err);
      try { resolve(JSON.parse(resp.body)); } catch (e) { reject(e); }
    });
  });
}
const treasureCache = new Map();   // offset -> { at, list }
const playListCache = new Map();   // id -> { at, data }
const WY_UA_HDRS = {};

/** 宝藏歌单库：网易云歌单广场热门（网友真实合集，支持换一批） */
async function treasurePlaylists(limit, offset) {
  const key = String(offset);
  const hit = treasureCache.get(key);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
  const j = await netGetJSON('https://music.163.com/api/playlist/list?limit=' + limit + '&offset=' + offset + '&order=hot&cat=' + encodeURIComponent('全部'));
  const list = ((j && j.playlists) || []).map(p => ({
    id: String(p.id), name: p.name, cover: p.coverImgUrl || '',
    playCount: p.playCount || 0, trackCount: p.trackCount || 0,
    creator: (p.creator && p.creator.nickname) || ''
  })).filter(p => p.id && p.name);
  if (list.length) treasureCache.set(key, { at: Date.now(), list });
  return list;
}

/** 歌单详情 → 统一歌曲对象（与 LXR 搜索输出同构，前端 mapLxSong 直接可用） */
async function playlistDetail(id) {
  const key = String(id);
  const hit = playListCache.get(key);
  if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.data;
  const j = await netGetJSON('https://music.163.com/api/playlist/detail?id=' + encodeURIComponent(key));
  const pl = (j && j.result) || {};
  let tracks = pl.tracks || [];
  // detail 接口的 tracks 通常只有前 10 首完整信息：trackIds 更多时用 song/detail 批量补全
  if (Array.isArray(pl.trackIds) && pl.trackIds.length > tracks.length) {
    const ids = pl.trackIds.slice(0, 100).map(t => t.id).join(',');
    try {
      const d = await netGetJSON('https://music.163.com/api/song/detail?ids=[' + ids + ']');
      if (d && d.songs && d.songs.length > tracks.length) tracks = d.songs;
    } catch (e) { /* 保留 tracks */ }
  }
  if (!tracks.length && Array.isArray(pl.trackIds) && pl.trackIds.length) {
    const ids = pl.trackIds.slice(0, 60).map(t => t.id).join(',');
    try {
      const d = await netGetJSON('https://music.163.com/api/song/detail?ids=[' + ids + ']');
      tracks = (d && d.songs) || [];
    } catch (e) { /* 放弃 */ }
  }
  const songs = tracks.map(t => ({
    name: t.name || '未知歌曲',
    singer: Array.isArray(t.artists) ? t.artists.map(a => a.name).filter(Boolean).join('、') : (t.artist && t.artist.name) || '',
    albumName: (t.album && t.album.name) || '',
    source: 'wy',
    songmid: String(t.id || ''),
    hash: '',
    img: (t.album && t.album.picUrl) || '',
    duration: Number(t.duration) || 0,
    interval: fmtDur(Number(t.duration) || 0),
    _interval: Math.round((Number(t.duration) || 0) / 1000),
    albumId: (t.album && t.album.id) || '',
    albumAudioId: '',
    qualities: [],
    types: [],
    typeUrl: {}
  })).filter(s => s.songmid && s.songmid !== 'undefined');
  const data = {
    name: pl.name || '歌单', cover: pl.coverImgUrl || '', description: (pl.description || '').trim(),
    creator: (pl.creator && pl.creator.nickname) || '', playCount: pl.playCount || 0,
    updateTime: pl.updateTime ? new Date(pl.updateTime).toLocaleDateString('zh-CN') : '',
    songs
  };
  if (data.songs.length) playListCache.set(key, { at: Date.now(), data });
  return data;
}

/* ---------------- 多平台歌单搜索 / 详情 + 网易评论 ---------------- */
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const UA_MB = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';

function getJSON(url, headers, timeout = 12000) {
  return new Promise(resolve => {
    lxRequest(url, { timeout, headers: headers || {} }, (err, resp) => {
      if (err || !resp || !resp.body) return resolve(null);
      try { resolve(JSON.parse(resp.body)); } catch (e) { resolve(null); }
    });
  });
}
function qqMusicu(reqObj) {
  const payload = { comm: { ct: 19, cv: 1859, uin: '0' }, req: reqObj };
  return getJSON('https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(payload)),
    { 'User-Agent': UA_PC, Referer: 'https://y.qq.com/' });
}
const plSearchCache = new Map();
async function searchPlaylists(keyword, platform = 'wy', limit = 20) {
  const kw = String(keyword || '').trim();
  if (!kw) return [];
  const ck = platform + ':' + kw + ':' + limit;
  const hit = plSearchCache.get(ck);
  if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
  let list = [];
  if (platform === 'tx') {
    // QQ 偶尔返回 req.code=2001（限流），重试一次
    for (let attempt = 0; attempt < 2 && !list.length; attempt++) {
      const j = await qqMusicu({
        module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
        param: { query: kw, search_type: 3, num_per_page: limit, page_num: 1 }
      }).catch(() => null);
      const body = j && j.req && j.req.data && j.req.data.body;
      list = ((body && body.songlist && body.songlist.list) || []).map(p => ({
        id: String(p.dissid || p.dissId || ''), name: p.dissname || p.title || '未命名歌单',
        cover: String(p.imgurl || '').replace(/^http:/, 'https:'),
        creator: (p.creator && p.creator.name) || '',
        trackCount: p.song_count || 0, playCount: p.listennum || 0, platform: 'tx'
      })).filter(p => p.id && p.name);
      if (!list.length && attempt === 0) await new Promise(r => setTimeout(r, 900));
    }
  } else if (platform === 'kg') {
    const j = await getJSON('http://mobilecdn.kugou.com/api/v3/search/special?keyword=' + encodeURIComponent(kw) +
      '&page=1&pagesize=' + limit + '&showtype=3', { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    list = ((j && j.data && j.data.info) || []).map(p => ({
      id: String(p.specialid || ''), name: p.specialname || '未命名歌单',
      cover: String(p.imgurl || '').replace('{size}', '240').replace(/^http:/, 'https:'),
      creator: p.nickname || '', trackCount: p.songcount || 0, playCount: p.playcount || 0, platform: 'kg'
    })).filter(p => p.id);
  } else {
    const j = await netGetJSON('https://music.163.com/api/search/get?s=' + encodeURIComponent(kw) +
      '&type=1000&limit=' + limit + '&offset=0').catch(() => null);
    list = (((j && j.result && j.result.playlists) || [])).map(p => ({
      id: String(p.id), name: p.name || '未命名歌单',
      cover: p.coverImgUrl || p.picUrl || '',
      creator: (p.creator && p.creator.nickname) || '',
      trackCount: p.trackCount || 0, playCount: p.playCount || 0, platform: 'wy'
    })).filter(p => p.id && p.name);
  }
  if (list.length) plSearchCache.set(ck, { at: Date.now(), list });
  return list;
}

async function txPlaylistDetail(id) {
  const j = await qqMusicu({
    module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo',
    param: { disstid: Number(id) || id, enc_host_uin: '', tag: 1, userinfo: 1, song_begin: 0, song_num: 300 }
  });
  const data = (j && j.req && j.req.data) || {};
  const info = data.dirinfo || {};
  const songs = (data.songlist || []).map(s => ({
    name: s.name || s.title || '',
    singer: (s.singer || []).map(x => x.name).filter(Boolean).join('、'),
    albumName: (s.album && s.album.name) || '', source: 'tx',
    songmid: s.mid || String(s.id || ''), hash: '',
    img: (s.album && s.album.mid) ? 'https://y.qq.com/music/photo_new/T002R300x300M000' + s.album.mid + '.jpg' : '',
    duration: (s.interval || 0) * 1000, interval: '', _interval: s.interval || 0,
    qualities: [], types: [], typeUrl: {}
  })).filter(s => s.name && s.songmid);
  return {
    name: info.title || 'QQ 音乐歌单',
    cover: info.picurl ? String(info.picurl).replace(/^http:/, 'https:') : '',
    description: info.desc || '', creator: (info.creator && info.creator.name) || '',
    playCount: 0, songs
  };
}

async function kgPlaylistDetail(id) {
  const sid = encodeURIComponent(id);
  const metaRes = await getJSON('https://m.kugou.com/plist/list/' + sid + '?json=true', { 'User-Agent': UA_MB, Referer: 'https://m.kugou.com/' });
  const meta = (metaRes && metaRes.info && metaRes.info.list) || {};
  let raw = [];
  for (let page = 1; page <= 3; page++) {
    const j = await getJSON('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid +
      '&page=' + page + '&pagesize=100&version=8000', { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    const info = j && j.data && j.data.info;
    if (!info || !info.length) break;
    raw = raw.concat(info);
    const total = (j.data && j.data.total) || info.length;
    if (raw.length >= Math.min(total, 200)) break;
  }
  const seen = new Set();
  const songs = raw.map(s => {
    const fn = String(s.filename || '');
    const cut = fn.indexOf(' - ');
    return {
      name: cut > 0 ? fn.slice(cut + 3) : fn, singer: cut > 0 ? fn.slice(0, cut) : '',
      albumName: s.album_name || '', source: 'kg',
      songmid: s.hash, hash: s.hash, img: '',
      duration: (s.duration || 0) * 1000, interval: '', _interval: s.duration || 0,
      qualities: [], types: [], typeUrl: {}
    };
  }).filter(s => {
    if (!s.name || !s.songmid || seen.has(s.songmid)) return false;
    seen.add(s.songmid); return true;
  });
  return {
    name: meta.specialname || '酷狗歌单',
    cover: String(meta.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:'),
    description: (meta.tags || []).map(t => t.tagname).filter(Boolean).join(' · '),
    creator: '', playCount: 0, songs
  };
}

/* ---------------- 网易云歌曲评论（热门/最新 + 分页） ---------------- */
const cmpCache = new Map();
const cmtIdCache = new Map();
function normText(t) {
  return String(t || '').toLowerCase().replace(/[\s\u3000、。，（）()\[\]【】\-_.~·'"“”‘’！!?？,，:：;；]+/g, '');
}
function fmtCmtTime(ms) {
  if (!ms) return '';
  const d = new Date(Number(ms));
  const pad = n => String(n).padStart(2, '0');
  const now = new Date();
  if (d.toDateString() === now.toDateString()) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
  return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
}
function normCmt(c) {
  if (!c) return null;
  const u = c.user || {};
  return {
    user: u.nickname || '匿名用户', avatar: String(u.avatarUrl || '').replace(/^http:/, 'https:'),
    content: String(c.content || ''), liked: Number(c.likedCount) || 0, time: fmtCmtTime(c.time)
  };
}
async function getComments(song, opts = {}) {
  const limit = Math.min(50, Math.max(1, parseInt(opts.limit, 10) || 20));
  const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
  const sort = opts.sort === 'new' ? 'new' : 'hot';
  const ck = String((song && song.id) || (song && (song.title || '') + '/' + (song.artist || ''))) + '|' + sort + '|' + offset + '|' + limit;
  const hit = cmpCache.get(ck);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
  let wyId = '';
  const src = (song && (song.source || (song.lx && song.lx.source))) || '';
  const cand = String((song && ((song.lx && song.lx.songmid) || song.songmid || song.songId)) || '');
  if (src === 'wy' && /^\d+$/.test(cand)) wyId = cand;
  if (!wyId) {
    const name = (song && song.title) || '';
    const singer = (song && song.artist) || '';
    const key = normText(name) + '|' + normText(singer);
    if (cmtIdCache.has(key)) wyId = cmtIdCache.get(key) || '';
    else if (name) {
      const kw = name + (singer ? ' ' + singer : '');
      let list = [];
      try {
        const r = await LXR.search(kw, 'wy', 12);
        list = (r.songs || []).map(s => ({
          id: String(s.songid || s.songId || s.songmid || ''),
          name: s.name || s.title || '', singer: s.singer || s.artist || '',
          dur: Math.round((Number(s.interval || s.duration) || 0) / (s.interval ? 1 : 1000))
        }));
      } catch (e) { list = []; }
      if (!list.length) {
        const j = await netGetJSON('https://music.163.com/api/search/get/web?csrf_token=&s=' +
          encodeURIComponent(kw) + '&type=1&offset=0&limit=12', {
          Referer: 'https://music.163.com/',
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36'
        }).catch(() => null);
        list = ((j && j.result && j.result.songs) || []).map(s => ({
          id: String(s.id || ''), name: s.name || '',
          singer: ((s.artists || s.ar || []).map(a => a.name).filter(Boolean)).join(' / '),
          dur: Math.round((Number(s.duration || s.dt) || 0) / 1000)
        }));
      }
      list = list.filter(x => /^\d+$/.test(x.id) && x.name);
      const nName = normText(name);
      const tokens = String(singer).split(/[、,，/／&\s]+/).map(t => t.trim()).filter(Boolean);
      const lead = tokens[0] || '';
      const refDur = Math.round((Number(song && song.duration) || 0) / 1000);
      let pool = list.filter(c => normText(c.name) === nName);
      if (!pool.length) pool = list.filter(c => normText(c.name).includes(nName) || nName.includes(normText(c.name)));
      const score = c => {
        let sc = 0;
        const sg = String(c.singer || '');
        if (lead && sg.includes(lead)) sc += 3;
        else if (tokens.some(t => t && sg.includes(t))) sc += 2;
        if (refDur && c.dur) sc -= Math.min(2, Math.abs(c.dur - refDur) / 45);
        return sc;
      };
      const best = pool.map(c => ({ c, sc: score(c) })).filter(x => x.sc >= 1)
        .sort((a, b) => b.sc - a.sc)[0];
      if (best) wyId = best.c.id;
      cmtIdCache.set(key, wyId || '');
    }
  }
  if (!wyId) return { ok: true, empty: true, reason: 'no-match', hot: [], comments: [], total: 0, hasMore: false };
  const j = await netGetJSON('https://music.163.com/api/v1/resource/comments/R_SO_4_' + wyId +
    '?limit=' + limit + '&offset=' + offset + (sort === 'new' ? '&sortType=2' : '')).catch(() => null);
  if (!j || j.code !== 200) return { ok: false, error: '评论接口暂时不可用', hot: [], comments: [], total: 0, hasMore: false };
  const hot = (offset === 0 ? (j.hotComments || []) : []).map(normCmt).filter(Boolean);
  const comments = (j.comments || []).map(normCmt).filter(Boolean);
  if (sort === 'new') comments.sort((a, b) => (b.time > a.time ? 1 : -1));
  const data = { ok: true, wyId, hot, comments, total: Number(j.total) || 0, hasMore: !!j.more || comments.length >= limit };
  cmpCache.set(ck, { at: Date.now(), data });
  return data;
}

/** 酷我直链 API */
function kwPlayUrl(rid) {  return new Promise(resolve => {
    lxRequest('http://www.kuwo.cn/api/v1/www/music/playUrl?mid=' + encodeURIComponent(rid) +
      '&type=music&httpsFlag=1', {
      timeout: 8000,
      headers: { Referer: 'http://www.kuwo.cn/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
    }, (err, resp) => {
      if (err) return resolve(null);
      try {
        const j = JSON.parse(resp.body);
        resolve(j && j.data && j.data.url ? j.data.url : null);
      } catch (e) { resolve(null); }
    });
  });
}

/** 统一歌曲对象（前端映射用，字段与洛雪搜索格式对齐） */
function fmtDur(ms) {
  ms = Number(ms) || 0;
  if (!ms) return '';
  const s = Math.round(ms / 1000);
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
}
function unifySong(s) {
  if (!s) return null;
  // 各平台时长单位不一：网易/QQ 为毫秒，酷狗/酷我为秒 → 小于 10000 视为秒
  let dur = Number(s.duration) || 0;
  if (dur > 0 && dur < 10000) dur *= 1000;
  return {
    name: s.title || '未知歌曲',
    singer: s.artist || '',
    albumName: s.album || '',
    source: s.source,
    songmid: String(s.songId || ''),
    hash: s.fileHash || '',
    img: s.cover || '',
    interval: fmtDur(dur),
    duration: dur,
    _interval: Math.round(dur / 1000),
    types: [],
    typeUrl: {}
  };
}

/** 桌面版同源搜索(LXR)结果 → 移动端统一歌曲对象；保留音质角标 */
function unifyLxSong(s) {
  if (!s || !s.name) return null;
  let dur = Number(s._interval) * 1000 || 0;
  if (!dur && typeof s.interval === 'string' && /^\d+:\d+$/.test(s.interval)) {
    const [m, sec] = s.interval.split(':').map(Number);
    dur = (m * 60 + sec) * 1000;
  }
  return {
    name: s.name,
    singer: s.singer || '',
    albumName: s.albumName || '',
    source: s.source,
    songmid: String(s.songmid || ''),
    hash: s.hash || '',
    img: s.img || '',
    duration: dur,
    interval: s.interval || fmtDur(dur),
    _interval: Math.round(dur / 1000),
    albumId: s.albumId || '',
    albumAudioId: s.albumAudioId || '',
    // 桌面端音质角标：128k/320k/flac(→SQ)/flac24bit(→24bit)
    qualities: (s.types || []).map(t => t.type).filter(Boolean),
    types: s.types || [],
    typeUrl: s.typeUrl || {}
  };
}

/** 文本归一化：去空白/标点，供歌名严格比对（防串歌） */
function normText(t) {
  return String(t || '').toLowerCase()
    .replace(/[\s\u3000\u3001\u3002\uff08\uff09()\[\]【】\-_.~·'"“”‘’！!?？,，、:：;；]+/g, '');
}
/** 时长秒数（兼容 _interval / interval / duration） */
function durSec(x) {
  const n = Number(x && x._interval);
  if (n > 0) return n;
  if (x && typeof x.interval === 'string' && /^\d+:\d+$/.test(x.interval)) {
    const [m, s] = x.interval.split(':').map(Number);
    return m * 60 + s;
  }
  const ms = Number(x && x.duration);
  return ms > 0 ? Math.round(ms / 1000) : 0;
}
/** 跨平台兜底：按歌名+歌手在网易找同曲 —— 严格匹配防串歌（挂羊头卖狗肉）：
 *  1) 歌名归一化后完全一致；2) 歌手须含原歌手主名；3) 时长偏差 ≤ 10s。任一不满足宁缺毋滥。 */
async function crossPlatformUrl(musicInfo) {
  const name = musicInfo.name || musicInfo.songName || musicInfo.title || '';
  const singer = musicInfo.singer || musicInfo.artist || '';
  if (!name) return null;
  const refDur = durSec(musicInfo);
  const nName = normText(name);
  const leadArtist = String(singer).split(/[、,，/／&]/)[0].trim();
  try {
    const r = await SA.search(name + (singer ? ' ' + singer : ''), 'wy', 10);
    for (const s of (r.songs || [])) {
      if (normText(s.name) !== nName) continue;
      if (leadArtist && !String(s.singer || '').includes(leadArtist)) continue;
      const candDur = durSec(s);
      if (refDur && candDur && Math.abs(candDur - refDur) > 10) continue;
      const url = await checkUrl(wyOuterUrl(s.songId));
      if (url) return url;
    }
  } catch (e) { /* ignore */ }
  return null;
}

const URL_CACHE_TTL = 15 * 60 * 1000;
const urlResultCache = new Map();

async function resolveMusicUrl({ source, musicInfo, type, forceFresh, excludeUrl }) {
  const src = source || 'wy';
  // 结果缓存（15 分钟 TTL + LRU 120）：同一首歌二次点播/预取命中，<1ms 直接返回
  const ck = src + '|' + (musicInfo && (musicInfo.songmid || musicInfo.songId || musicInfo.id)) + '|' + (type || '128k');
  if (!forceFresh && urlResultCache.has(ck)) {
    const hit = urlResultCache.get(ck);
    if (hit && hit.ts && (Date.now() - hit.ts) < URL_CACHE_TTL && (!excludeUrl || hit.val.url !== excludeUrl)) {
      return hit.val;
    }
    urlResultCache.delete(ck);
  }
  const resolved = await resolveMusicUrlInner({ source: src, musicInfo, type: type || '128k', excludeUrl });
  if (resolved && resolved.url) {
    urlResultCache.set(ck, { val: resolved, ts: Date.now() });
    if (urlResultCache.size > 120) urlResultCache.delete(urlResultCache.keys().next().value);
  }
  return resolved;
}

async function resolveMusicUrlInner({ source, musicInfo, type, excludeUrl }) {
  const src = source || 'wy';
  // 1. LX 音源脚本（与桌面版一致的完整能力）
  if (lxSource && lxSource.ready()) {
    try {
      const info = { ...musicInfo, hash: musicInfo.hash || musicInfo.fileHash || '' };
      const r = await lxSource.call('musicUrl', src, { type: type || '128k', musicInfo: info });
      let url = r && (typeof r === 'string' ? r : r.url || r.data);
      if (url && typeof url === 'string') {
        url = url.trim();
        if (url.startsWith('//')) url = 'https:' + url;
        if (!excludeUrl || url !== excludeUrl) {
          const ok = await checkUrl(url);
          if (ok && (!excludeUrl || ok !== excludeUrl)) return { url: ok, via: '音源脚本' };
        }
      }
    } catch (e) { /* 继续兜底 */ }
  }
  const songmid = musicInfo.songmid || musicInfo.songId || musicInfo.id;
  // 2. 酷我直链
  if (src === 'kw' && songmid) {
    const u = await kwPlayUrl(songmid);
    const ok = u && await checkUrl(u);
    if (ok && (!excludeUrl || ok !== excludeUrl)) return { url: ok, via: '酷我直链' };
  }
  // 3. 网易外链 —— 仅限网易源（外站 ID 拼网易外链会解析成完全不相干的歌）
  if (src === 'wy' && songmid) {
    const ok = await checkUrl(wyOuterUrl(songmid));
    if (ok && (!excludeUrl || ok !== excludeUrl)) return { url: ok, via: '网易外链' };
  }
  // 4. 跨平台严格匹配（防串歌：歌名一致 + 歌手匹配 + 时长接近）
  const viaCross = await crossPlatformUrl(musicInfo);
  if (viaCross && (!excludeUrl || viaCross !== excludeUrl)) return { url: viaCross, via: '跨平台匹配' };
  return { url: null, error: '未找到可播放的音频链接（可能是 VIP 歌曲，可导入 LX 音源脚本解锁）' };
}

/* ---------------- HTTP 工具 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml',
  '.ico': 'image/x-icon', '.wav': 'audio/wav', '.mp3': 'audio/mpeg'
};

function sendJSON(res, code, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(code, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  });
  res.end(body);
}

function readBody(req) {
  return new Promise(resolve => {
    const chunks = [];
    let size = 0;
    req.on('data', c => { size += c.length; if (size < 2 * 1024 * 1024) chunks.push(c); });
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (e) { resolve(null); }
    });
    req.on('error', () => resolve(null));
  });
}

/* ---------------- API 路由 ---------------- */
async function handleApi(req, res, pathname, query) {
  if (pathname === '/api/health') {
    // 局域网地址列表：供 APK 端「服务地址」配置提示
    const lan = [];
    try {
      const ifs = os.networkInterfaces();
      for (const list of Object.values(ifs)) {
        for (const it of (list || [])) {
          if (it.family === 'IPv4' && !it.internal) lan.push(it.address);
        }
      }
    } catch (e) { /* 忽略 */ }
    return sendJSON(res, 200, {
      ok: true, backend: 'ax-server', version: '1.3.0',
      platforms: ['wy', 'kg', 'tx', 'kw', 'mg'],
      lan,
      port: PORT,
      sources: listSources(),
      lxSource: lxSourceMeta ? { name: lxSourceMeta.name, version: lxSourceMeta.version } : null,
      lxStatus: {
        ready: !!(lxSource && lxSource.ready()),
        meta: lxSourceMeta || null
      }
    });
  }
  if (pathname === '/api/search') {
    const keyword = (query.get('keyword') || '').trim();
    const source = query.get('source') || 'all';
    const limit = Math.min(60, parseInt(query.get('limit'), 10) || 30);
    if (!keyword) return sendJSON(res, 200, { songs: [], errors: {} });
    // 与桌面版完全同源：只走洛雪 renderer 搜索（原唱排序 + 音质角标 + Audioid/FileHash 去重）
    // 关键：绝不能用 SA.search 兜底——它的接口(filter=2/女声版)会混入翻唱/DJ/纯音乐，桌面端不用它。
    // 某平台风控失败就如实返回空+错误，与桌面端行为一致，宁缺毋滥。
    const src = source === 'online' ? 'all' : source;
    let r = null;
    try {
      r = await LXR.search(keyword, src, limit);
    } catch (e) {
      return sendJSON(res, 200, { songs: [], errors: { [src]: e.message } });
    }
    const all = (r.songs || []).map(unifyLxSong).filter(Boolean);
    // 原唱优先：过滤明显翻唱/现场/Remix/伴奏版本（与桌面版 isCoverVersion 一致）
    const originals = all.filter(s => !/翻唱|原唱|cover|live|现场|演唱会|remix|混音|伴奏|instrumental|纯音乐|dj\b|dj版|karaoke|ktv/i.test(s.name + ' ' + (s.albumName || '')));
    return sendJSON(res, 200, {
      songs: originals.length ? originals : all,
      errors: r.errors || {}
    });
  }
  if (pathname === '/api/suggest') {
    const keyword = (query.get('keyword') || '').trim();
    const list = keyword ? await SUGGEST.getSuggest(keyword).catch(() => []) : [];
    return sendJSON(res, 200, { list });
  }
  if (pathname === '/api/charts') {
    try {
      const r = await LXR.getCharts(30);
      return sendJSON(res, 200, { ok: true, ...r });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, hot: [], new: [], error: e.message });
    }
  }
  // 宝藏歌单库：网易云歌单广场热门（网友真实合集，offset 换一批）
  if (pathname === '/api/treasure') {
    const limit = Math.min(30, parseInt(query.get('limit'), 10) || 10);
    const offset = Math.max(0, parseInt(query.get('offset'), 10) || 0);
    try {
      const list = await treasurePlaylists(limit, offset);
      return sendJSON(res, 200, { ok: true, list });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, list: [], error: e.message });
    }
  }
  // 在线歌单详情（宝藏歌单卡 / 歌单搜索结果，支持多平台）
  if (pathname === '/api/playlist') {
    const id = (query.get('id') || '').trim();
    const platform = (query.get('platform') || 'wy').trim();
    if (!id || !/^\d+$/.test(id)) return sendJSON(res, 400, { error: 'bad id' });
    try {
      const data = platform === 'wy' ? await playlistDetail(id)
        : (platform === 'tx' ? await txPlaylistDetail(id) : await kgPlaylistDetail(id));
      return sendJSON(res, 200, { ok: true, ...data });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, songs: [], error: e.message });
    }
  }
  // 歌单搜索（网易云 / QQ 音乐 / 酷狗音乐）
  if (pathname === '/api/playlist/search') {
    const keyword = (query.get('keyword') || '').trim();
    const platform = (query.get('platform') || 'wy').trim();
    const limit = Math.min(40, parseInt(query.get('limit'), 10) || 20);
    if (!keyword) return sendJSON(res, 200, { ok: true, list: [] });
    try {
      const list = await searchPlaylists(keyword, platform, limit);
      return sendJSON(res, 200, { ok: list.length > 0, list });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, list: [], error: e.message });
    }
  }
  if (pathname === '/api/comments' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.song) return sendJSON(res, 400, { error: 'bad request' });
    try {
      const data = await getComments(body.song, body);
      return sendJSON(res, 200, data);
    } catch (e) {
      return sendJSON(res, 200, { ok: false, error: e.message, hot: [], comments: [], total: 0, hasMore: false });
    }
  }
  if (pathname === '/api/lyric' && req.method === 'POST') {
    const body = await readBody(req);
    const lyric = body ? await ENRICH.getLyric(body.song || body || {}).catch(() => '') : '';
    return sendJSON(res, 200, { lyric: lyric || '' });
  }
  if (pathname === '/api/cover' && req.method === 'POST') {
    const body = await readBody(req);
    const cover = body ? await ENRICH.getCover(body.song || body || {}).catch(() => '') : '';
    return sendJSON(res, 200, { cover: cover || '' });
  }
  if (pathname === '/api/musicurl' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body) return sendJSON(res, 400, { error: 'bad request' });
    const r = await resolveMusicUrl(body);
    return sendJSON(res, 200, r);
  }
  if (pathname === '/api/sources') {
    if (req.method === 'POST') {
      const body = await readBody(req);
      const r = startLxSource(body && body.file);
      return sendJSON(res, 200, { ...r, list: listSources(), lxStatus: statusObj() });
    }
    return sendJSON(res, 200, { list: listSources(), lxSource: lxSourceMeta, lxStatus: statusObj() });
  }
  // 导入音源脚本：body = { name, content(base64) }，写入 server/sources/
  if (pathname === '/api/source/import' && req.method === 'POST') {
    const body = await readBody(req);
    if (!body || !body.content) return sendJSON(res, 400, { error: '缺少文件内容' });
    try {
      if (!fs.existsSync(SOURCES_DIR)) fs.mkdirSync(SOURCES_DIR, { recursive: true });
      let name = path.basename(String(body.name || 'imported-source.js'));
      if (!name.toLowerCase().endsWith('.js')) name += '.js';
      name = name.replace(/[^\w\u4e00-\u9fa5.×（）()\- ]/g, '_');
      const buf = Buffer.from(String(body.content), 'base64');
      if (!buf.length || buf.length > 3 * 1024 * 1024) return sendJSON(res, 400, { error: '文件为空或超过 3MB' });
      const dest = path.join(SOURCES_DIR, name);
      fs.writeFileSync(dest, buf);
      const r = startLxSource(name); // 导入即启用，与桌面版一致
      return sendJSON(res, 200, {
        ok: true, file: name, imported: 1, activated: !!r.ok,
        list: listSources(), lxStatus: statusObj(), error: r.error || null
      });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, error: e.message });
    }
  }
  // 切换音源
  if (pathname === '/api/source/switch' && req.method === 'POST') {
    const body = await readBody(req);
    const r = startLxSource(body && body.file);
    return sendJSON(res, 200, { ...r, list: listSources(), lxStatus: statusObj() });
  }
  // 删除音源（仅允许 user 目录，即 server/sources/）
  if (pathname === '/api/source/delete' && req.method === 'POST') {
    const body = await readBody(req);
    const file = body && path.basename(String(body.file || ''));
    if (!file) return sendJSON(res, 400, { error: '缺少文件名' });
    try {
      const p = path.join(SOURCES_DIR, file);
      if (fs.existsSync(p)) fs.unlinkSync(p);
      const ss = readSourceSettings();
      if (ss.activeFile === file) { delete ss.activeFile; writeSourceSettings(ss); startLxSource(); }
      return sendJSON(res, 200, { ok: true, list: listSources(), lxStatus: statusObj() });
    } catch (e) {
      return sendJSON(res, 200, { ok: false, error: e.message });
    }
  }
  // 运行日志（脱敏由脚本自身完成）
  if (pathname === '/api/source/logs') {
    return sendJSON(res, 200, { logs: lxSource ? lxSource.getLogs() : [] });
  }
  // 播放链接测试：body = { action, source, info:{ musicInfo, type } }
  if (pathname === '/api/source/test' && req.method === 'POST') {
    const body = await readBody(req);
    if (!lxSource || !lxSource.ready()) return sendJSON(res, 200, { error: '音源脚本未加载，请先导入 .js 音源' });
    const t0 = Date.now();
    try {
      const action = (body && body.action) || 'musicUrl';
      const src = (body && body.source) || 'wy';
      const info = (body && body.info) || {};
      const r = await lxSource.call(action, src, info);
      return sendJSON(res, 200, { result: r, elapsed: Date.now() - t0, via: '音源脚本' });
    } catch (e) {
      return sendJSON(res, 200, { error: e.message, elapsed: Date.now() - t0 });
    }
  }
  return sendJSON(res, 404, { error: 'not found' });
}

/* ---------------- 静态资源 ---------------- */
function serveStatic(res, pathname) {
  let file = pathname === '/' ? '/index.html' : pathname;
  try { file = decodeURIComponent(file); } catch (e) { /* ignore */ }
  const full = path.normalize(path.join(ROOT, file));
  if (!full.startsWith(ROOT)) { res.writeHead(403); return res.end('Forbidden'); }
  if (!fs.existsSync(full) || !fs.statSync(full).isFile()) {
    res.writeHead(404, { 'Content-Type': 'text/plain; charset=utf-8' });
    return res.end('Not Found: ' + file);
  }
  const ext = path.extname(full).toLowerCase();
  const headers = {
    'Content-Type': MIME[ext] || 'application/octet-stream',
    'Cache-Control': 'no-cache',
    'Access-Control-Allow-Origin': '*'
  };
  // 音频支持 Range 分片（保证 <audio> 能读取时长）；注意 setHeader 不能在 writeHead 之后调用
  if (ext === '.wav' || ext === '.mp3') headers['Accept-Ranges'] = 'bytes';
  res.writeHead(200, headers);
  fs.createReadStream(full).pipe(res);
}

/* ---------------- 服务入口 ---------------- */
const server = http.createServer(async (req, res) => {
  const u = new URL(req.url, 'http://localhost');
  const pathname = u.pathname;
  try {
    if (pathname.startsWith('/api/')) return await handleApi(req, res, pathname, u.searchParams);
    return serveStatic(res, pathname);
  } catch (e) {
    console.error('[Server]', pathname, e.message);
    try { sendJSON(res, 500, { error: e.message }); } catch (_) { /* ignore */ }
  }
});

function lanIp() {
  const ifs = os.networkInterfaces();
  for (const name of Object.keys(ifs)) {
    for (const it of ifs[name]) {
      if (it.family === 'IPv4' && !it.internal) return it.address;
    }
  }
  return '127.0.0.1';
}

startLxSource();
server.listen(PORT, '0.0.0.0', () => {
  const ip = lanIp();
  console.log('='.repeat(58));
  console.log('  AX Music Mobile · 本地服务已启动');
  console.log('='.repeat(58));
  console.log('  本机访问   : http://localhost:%d', PORT);
  console.log('  手机访问   : http://%s:%d   (需同一 WiFi)', ip, PORT);
  console.log('  在线能力   : 多平台搜索 / 歌词 / 封面 / 榜单 已就绪');
  console.log('  音源脚本   : %s', listSources().length ? listSources().map(s => s.name).join(', ') : '未导入（server/sources/ 放入 LX 脚本即可）');
  console.log('  停止服务   : Ctrl + C');
  console.log('='.repeat(58));
});
