/**
 * lx-enrich.js - 歌词与封面补全
 * 歌词模块移植自洛雪 renderer.js.map 的原始源码（wy / tx / kg / kw / mg）
 * 封面：搜索结果自带 img 优先（http 升级 https）；缺失时用同一音源按歌名跨平台补封面
 */
const crypto = require('crypto');
const zlib = require('zlib');
const fs = require('fs');
const path = require('path');
const { lxRequest } = require('./lx-sandbox');
const LXR = require('./lx-renderer-search');

const request = (url, opt = {}) => new Promise((resolve, reject) => {
  lxRequest(url, { timeout: 15000, ...opt }, (err, resp) => {
    if (err) return reject(err);
    resolve(resp);
  });
});

function parseJSON(text) {
  if (typeof text === 'object') return text;
  try { return JSON.parse(text); } catch (_) { return null; }
}

/** 统一转成标准 LRC 字符串 */
function lrcFrom(data) {
  if (!data) return '';
  if (typeof data === 'string') return data;
  if (typeof data === 'object') {
    // 洛雪各平台歌词模块返回 { lyric, tlyric, ... }
    if (typeof data.lyric === 'string') return data.lyric;
  }
  return '';
}

/* ---------------- 网易 EAPI 歌词 ---------------- */
const EAPI_KEY = 'e82ckenh8dichen8';
function eapiParams(url, obj) {
  const text = JSON.stringify(obj);
  const digest = crypto.createHash('md5').update(`nobody${url}use${text}md5forencrypt`).digest('hex');
  const data = `${url}-36cd479b6b5-${text}-36cd479b6b5-${digest}`;
  const c = crypto.createCipheriv('aes-128-ecb', EAPI_KEY, '');
  return Buffer.concat([c.update(Buffer.from(data)), c.final()]).toString('hex').toUpperCase();
}

/** 网易新版 yrc（{"t":ms,"c":[{"tx":"..."}]}）转成标准 LRC */
function yrcToLrc(yrc) {
  if (!yrc) return '';
  if (!/^\{/.test(yrc.trim())) return yrc; // 已是标准 LRC
  const lines = [];
  yrc.split('\n').forEach(line => {
    line = line.trim();
    if (!line.startsWith('{')) return;
    try {
      const obj = JSON.parse(line);
      const t = obj.t || 0;
      const text = (obj.c || []).map(c => c.tx || '').join('');
      const ms = t % 1000;
      const sec = Math.floor(t / 1000);
      const mm = String(Math.floor(sec / 60)).padStart(2, '0');
      const ss = String(sec % 60).padStart(2, '0');
      lines.push(`[${mm}:${ss}.${String(ms).padStart(3, '0')}]${text}`);
    } catch (_) { /* 忽略坏行 */ }
  });
  return lines.join('\n');
}

async function wyLyric(song) {
  const id = song.songmid || song.id;
  if (!id) return '';
  const url = '/api/song/lyric/v1';
  const data = {
    id: Number(id) || id, cp: false, tv: 0, lv: 0, rv: 0,
    kv: 0, yv: 0, ytv: 0, yrv: 0
  };
  const form = new URLSearchParams({ params: eapiParams(url, data) }).toString();
  const headers = {
    'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36',
    origin: 'https://music.163.com',
    'Content-Type': 'application/x-www-form-urlencoded'
  };
  for (const base of ['https://interface3.music.163.com', 'http://interface.music.163.com']) {
    try {
      const resp = await request(base + url, { method: 'post', headers, body: form });
      const body = parseJSON(resp.body);
      if (!body || body.code !== 200) continue;
      if (body.lrc && body.lrc.lyric) return yrcToLrc(body.lrc.lyric);
    } catch (_) { /* 换下一个入口 */ }
  }
  return '';
}

/* ---------------- QQ 歌词 ---------------- */
async function txLyric(song) {
  const mid = song.mid || song.songmid || song.id;
  if (!mid) return '';
  try {
    const url = 'https://c.y.qq.com/lyric/fcgi-bin/fcg_query_lyric_new.fcg?songmid=' +
      encodeURIComponent(mid) + '&g_tk=5381&loginUin=0&hostUin=0&format=json&inCharset=utf8&outCharset=utf-8&platform=yqq';
    const resp = await request(url, { headers: { Referer: 'https://y.qq.com/' } });
    const body = parseJSON(resp.body);
    if (body && (body.retcode === 0 || body.code === 0) && body.lyric) {
      return Buffer.from(body.lyric, 'base64').toString('utf8');
    }
  } catch (_) {}
  return '';
}

/* ---------------- 酷狗 KRC 解码（移植洛雪 lyricUtils/kg.js） ---------------- */
const KG_ENC_KEY = Buffer.from([0x40, 0x47, 0x61, 0x77, 0x5e, 0x32, 0x74, 0x47, 0x51, 0x36, 0x31, 0x2d, 0xce, 0xd2, 0x6e, 0x69], 'binary');
function decodeKrc(content) {
  try {
    const buf = Buffer.from(content, 'base64').subarray(4);
    for (let i = 0; i < buf.length; i++) buf[i] = buf[i] ^ KG_ENC_KEY[i % 16];
    const str = zlib.inflateSync(buf).toString('utf8').replace(/\r/g, '');
    // 去掉头部 [id:$xxx] 和语言信息，简化成标准 LRC（去掉逐字时间戳）
    return str
      .replace(/^.*\[id:\$\w+\]\n/, '')
      .replace(/\[language:[^\]]+\]\n/g, '')
      .replace(/\[((\d+),(\d+))\].*/g, (m, full, ms) => {
        const t = parseInt(ms);
        const mm = String(Math.floor(t / 60000)).padStart(2, '0');
        const ss = String(Math.floor((t % 60000) / 1000)).padStart(2, '0');
        const ssms = String(t % 1000).padStart(3, '0');
        return `[${mm}:${ss}.${ssms}]` + m.slice(full.length + 2).replace(/<\d+,\d+(?:,\d+)?>/g, '');
      })
      .replace(/<\d+,\d+(?:,\d+)?>/g, '');
  } catch (_) { return ''; }
}

/* ---------------- 酷狗歌词 ---------------- */
async function kgLyric(song) {
  const name = song.name || song.title || '';
  if (!name) return '';
  const headers = {
    'User-Agent': 'KuGou2012-9020-ExpandSearchManager',
    'KG-RC': 1,
    'KG-THash': 'expand_search_manager.cpp:852736169:451'
  };
  try {
    const keyword = name + (song.singer || song.artist ? ' ' + (song.singer || song.artist) : '');
    const url = 'http://lyrics.kugou.com/search?ver=1&man=yes&client=pc&keyword=' +
      encodeURIComponent(keyword) + '&hash=' + encodeURIComponent(song.hash || '') +
      '&timelength=' + (song._interval || 0) + '&lrctxt=1';
    const resp = await request(url, { headers });
    const body = parseJSON(resp.body);
    const c = body && body.candidates && body.candidates[0];
    if (!c) return '';
    const fmt = (c.krctype === 1 && c.contenttype !== 1) ? 'krc' : 'lrc';
    const dl = await request('http://lyrics.kugou.com/download?ver=1&client=pc&id=' + c.id +
      '&accesskey=' + encodeURIComponent(c.accesskey) + '&fmt=' + fmt + '&charset=utf8', { headers });
    const d = parseJSON(dl.body);
    if (!d || !d.content) return '';
    if (fmt === 'lrc') return Buffer.from(d.content, 'base64').toString('utf8');
    // krc：洛雪同款 XOR + zlib inflate 解码
    return decodeKrc(d.content);
  } catch (_) {}
  return '';
}

/* ---------------- 酷我歌词 ---------------- */
async function kwLyric(song) {
  const rid = song.songmid || song.rid || song.id;
  if (!rid) return '';
  try {
    const url = 'http://m.kuwo.cn/newh5/singles/songinfoandlrc?musicId=' + encodeURIComponent(rid);
    const resp = await request(url);
    const body = parseJSON(resp.body);
    if (body && body.data && Array.isArray(body.data.lyricList)) {
      return body.data.lyricList.map(l => `[${l.time}]${l.lineLyric}`).join('\n');
    }
  } catch (_) {}
  return '';
}

/* ---------------- 咪咕歌词 ---------------- */
async function mgLyric(song) {
  const url = song.lrcUrl || song.lyricUrl;
  if (!url) return '';
  try {
    const resp = await request(url, {
      headers: {
        Referer: 'https://app.c.nf.migu.cn/',
        'User-Agent': 'Mozilla/5.0 (Linux; Android 5.1.1; Nexus 6 Build/LYZ28E) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/59.0.3071.115 Mobile Safari/537.36'
      }
    });
    return resp.body || '';
  } catch (_) {}
  return '';
}

const LYRIC_FN = { wy: wyLyric, tx: txLyric, kg: kgLyric, kw: kwLyric, mg: mgLyric };
const lyricCache = new Map();

/** 按平台拿歌词；失败时按歌名去 QQ 兜底 */
async function getLyric(song) {
  if (!song) return '';
  const source = song.source || 'wy';
  const name = song.name || song.title || '';
  const key = source + ':' + (song.songmid || song.id || '') + ':' + name;
  if (lyricCache.has(key)) return lyricCache.get(key);

  let text = '';
  try { text = lrcFrom(await (LYRIC_FN[source] || wyLyric)(song)); } catch (_) {}
  // QQ 兜底：按歌名+歌手搜 songmid，再拿歌词
  if (!text && name && source !== 'tx') {
    try {
      const r = await LXR.search(name + (song.artist || song.singer ? ' ' + (song.artist || song.singer) : ''), 'tx', 3);
      if (r.songs && r.songs.length) text = await txLyric(r.songs[0]);
    } catch (_) {}
  }
  if (text) lyricCache.set(key, text);
  return text;
}

/* ---------------- 封面 ---------------- */
const coverCache = new Map();
const pendingCovers = new Map(); // 同一首歌并发请求去重（搜索结果里常有重复歌曲）
const missCache = new Map();     // 确实找不到的歌：短时间内不再重复打接口
const upgradeAttempted = new Set(); // 旧咪咕缓存每首歌每次运行只尝试升级一次
const MISS_TTL = 10 * 60 * 1000;
let COVER_CACHE_FILE = '';
let coverSaveTimer = null;
const COVER_TTL = 14 * 24 * 3600 * 1000; // 封面 URL 基本不变，缓存 14 天
try {
  const electron = require('electron');
  const app = electron.app || (electron.remote && electron.remote.app);
  if (app && app.getPath) {
    COVER_CACHE_FILE = path.join(app.getPath('userData'), 'melody-data', 'cover-cache.json');
  }
} catch (e) { /* 非 Electron 环境跳过磁盘缓存 */ }
function loadCoverCache() {
  if (!COVER_CACHE_FILE) return;
  try {
    const obj = JSON.parse(fs.readFileSync(COVER_CACHE_FILE, 'utf8'));
    const now = Date.now();
    Object.keys(obj).forEach(k => {
      const v = obj[k];
      if (v && v.u && (!v.t || now - v.t < COVER_TTL)) coverCache.set(k, v.u);
    });
  } catch (e) { /* 缓存损坏则忽略 */ }
}
function persistCoverCache() {
  if (!COVER_CACHE_FILE || coverSaveTimer) return;
  coverSaveTimer = setTimeout(() => {
    coverSaveTimer = null;
    try {
      const obj = {};
      const now = Date.now();
      let n = 0;
      for (const [k, u] of coverCache) {
        if (++n > 1000) break; // 控制体积
        obj[k] = { u, t: now };
      }
      fs.mkdirSync(path.dirname(COVER_CACHE_FILE), { recursive: true });
      fs.writeFileSync(COVER_CACHE_FILE, JSON.stringify(obj));
    } catch (e) { /* 磁盘缓存写失败不影响使用 */ }
  }, 1500);
}
loadCoverCache();
function normalizeCover(url) {
  if (!url || typeof url !== 'string') return '';
  // 网易图片 CDN 支持 https，升级避免混合内容与防盗链
  if (/^http:\/\/(p\d+\.music\.126\.net|cu\.music\.126\.net)/.test(url)) return url.replace(/^http:/, 'https:');
  return url;
}

/** 官方 CDN 域名：搜索结果已带这类图时直接信任，不再重复打接口 */
function isOfficialCoverHost(url) {
  try {
    const h = new URL(url).hostname.toLowerCase();
    return /(^|\.)(gtimg\.cn|music\.126\.net)$/.test(h);
  } catch (_) { return false; }
}

/* QQ 官方接口的全局熔断 + 节流：模块级共享，所有歌曲共用同一份状态。
 * 之前这两个变量写在每首歌的任务内部，导致熔断永远触发不了、40 首歌并发把接口打爆。 */
const QQ_MIN_GAP = 320;                         // 相邻两次 QQ 请求的最小间隔
const QQ_FAIL_LIMIT = 3;                        // 连续硬失败达到此值即熔断
const QQ_BACKOFF = [0, 60 * 1000, 5 * 60 * 1000, 15 * 60 * 1000];
let qqFailStreak = 0;
let qqCooldownUntil = 0;
let qqBackoffLevel = 0;
let qqLastAt = 0;
let qqTail = Promise.resolve();
let qqRequestCount = 0;

function qqInCooldown() { return Date.now() < qqCooldownUntil; }
function tripQQBreaker() {
  qqFailStreak = 0;
  qqBackoffLevel = Math.min(qqBackoffLevel + 1, QQ_BACKOFF.length - 1);
  qqCooldownUntil = Date.now() + QQ_BACKOFF[qqBackoffLevel];
}
/** 串行化 QQ 请求，保证全局最小间隔，避免并发搜索瞬间打爆接口 */
function qqThrottled(fn) {
  const task = qqTail.then(async () => {
    const wait = QQ_MIN_GAP - (Date.now() - qqLastAt);
    if (wait > 0) await new Promise(r => setTimeout(r, wait));
    qqLastAt = Date.now();
    qqRequestCount++;
    return fn();
  });
  qqTail = task.catch(() => {});
  return task;
}

/** 封面：QQ 音乐优先获取；缺失则跨平台补齐
 *  song.force=true 时为「校正模式」：不信任源站自带 img（小秋等音源常给非原版封面），
 *  强制从 QQ 音乐等官方渠道重取，且要求歌名精确匹配。
 *  例外：img 本身已来自 QQ/网易官方 CDN 时直接采用，避免对同一批歌反复请求。 */
async function getCover(song) {
  if (!song) return '';
  const force = !!song.force;
  const own = normalizeCover(song.img || song.cover || (song.lx && song.lx.img) || '');
  if (own && (!force || isOfficialCoverHost(own))) return own;

  const name = song.name || song.title || '';
  if (!name) return '';
  const artist = song.singer || song.artist || '';
  const key = (force ? 'coverF:' : 'cover:') + name + ':' + artist;
  const cached = coverCache.get(key);
  // 咪咕图非原版多：校正模式下旧咪咕缓存每首歌只尝试升级一次，避免反复打接口
  if (cached) {
    if (!(force && /migu/i.test(cached))) return cached;
    if (upgradeAttempted.has(key)) return cached;
    upgradeAttempted.add(key);
  }
  const missExp = missCache.get(key);
  if (missExp && Date.now() < missExp) return ''; // 刚确认过找不到，直接跳过
  // 同一首歌的并发请求共用一个结果，避免 40 行里重复歌名重复打接口
  if (pendingCovers.has(key)) return pendingCovers.get(key);
  const coverTask = (async () => {
  // 封面获取流程：QQ 官方接口 → 音源各平台 → 网易官方 → 重试一轮
  const kw = name + (artist ? ' ' + artist : '');
  const lower = name.trim().toLowerCase();
  const pickCover = (r) => {
    const list = (r && r.songs) || [];
    if (!list.length) return '';
    const hit = list.find(s => String(s.name || '').trim().toLowerCase() === lower
      && (!artist || String(s.singer || '').includes(artist)))
      || list.find(s => String(s.name || '').trim().toLowerCase() === lower)
      // 校正模式要求命中精确歌名，避免凑数选到别的歌的封面
      || (force ? null : list[0]);
    return normalizeCover(hit && hit.img);
  };
  // QQ 音乐优先：QQ 的专辑图与歌曲对应最准、原版率最高；
  // 小秋等音源自带的 img 很多不是原版封面，一律不作为最终结果
  const probe = (srcs) => Promise.all(
    srcs.map(src =>
      LXR.search(kw, src, 6).then(pickCover).catch(() => ''))
  );
  // 官方网易云搜索兜底：不依赖音源脚本，部分渠道失效/风控时也能拿到准确专辑图
  let ncmProbe = async () => '';
  try {
    const NCM = require('NeteaseCloudMusicApi');
    if (NCM && typeof NCM.search === 'function') {
      const probeNcm = async (q) => {
        try {
          const res = await NCM.search({ keywords: q, limit: 8, type: 1 });
          const list = (res.body && res.body.result && res.body.result.songs) || [];
          const hit = list.find(s => String(s.name || '').trim().toLowerCase() === lower
            && (!artist || (s.artists || []).some(a => String(a.name || '').includes(artist))))
            || list.find(s => String(s.name || '').trim().toLowerCase() === lower)
            || (force ? null : list[0]);
          // 网易官方搜索返回旧格式（album.picUrl）或新格式（al.picUrl），两种都要认
          const al = hit && (hit.al || hit.album);
          return al && al.picUrl ? normalizeCover(al.picUrl) : '';
        } catch (e) { return ''; }
      };
      // 惰性并行：被调用时才发请求；两个查询并行，不串行等待
      let ncmPromise = null;
      ncmProbe = () => {
        if (!ncmPromise) ncmPromise = Promise.all([probeNcm(kw), name !== kw ? probeNcm(name) : Promise.resolve('')]).then(([a, b]) => a || b);
        return ncmPromise;
      };
    }
  } catch (e) { /* 模块不可用则跳过该兜底 */ }

  /** QQ 音乐官方搜索（不依赖音源脚本）：按专辑 mid 拼官方封面 URL，原版率最高 */
  const qqOfficialCover = async () => {
    // 熔断期内直接跳过，避免 40 行搜索继续打已经限流的接口
    if (qqInCooldown()) return '';
    return qqThrottled(async () => {
      if (qqInCooldown()) return '';
      try {
        const resp = await request('https://u.y.qq.com/cgi-bin/musicu.fcg', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json', Referer: 'https://y.qq.com/', Origin: 'https://y.qq.com' },
          body: {
            comm: { ct: 19, cv: 1859, uin: 0 },
            req: {
              method: 'DoSearchForQQMusicDesktop',
              module: 'music.search.SearchCgiService',
              param: { search_type: 0, query: kw, page_num: 1, num_per_page: 8 }
            }
          },
          timeout: 8000
        });
        const j = parseJSON(resp && resp.body);
        // 硬失败：空响应 / JSON 结构异常 / 非 0 错误码。
        const code = j && j.req && j.req.code;
        const badHttp = !j || (code !== undefined && Number(code) !== 0) || (resp && resp.statusCode >= 400);
        // QQ 风控时会返回 code=0 但 data.body 缺失或 song.list 为空：
        // 热门歌连续返回空列表 = 被限流的信号，必须计入熔断，否则每首歌都会空跑一轮再降级。
        const dataBody = j && j.req && j.req.data && j.req.data.body;
        const hasSongField = !!(dataBody && dataBody.song);
        if (badHttp || !hasSongField) {
          if (++qqFailStreak >= QQ_FAIL_LIMIT) tripQQBreaker();
          return '';
        }
        const list = (dataBody.song.list || []);
        if (!list.length) {
          // 有 song 字段但列表为空：可能真是冷门歌，也可能是静默限流。
          // 连续多首歌都空视为限流；偶尔一首不影响。
          if (++qqFailStreak >= QQ_FAIL_LIMIT) tripQQBreaker();
          return '';
        }
        qqFailStreak = 0;
        qqBackoffLevel = 0;
        qqCooldownUntil = 0;
        const singerOf = s => (s.singer || []).map(a => String(a.name || '')).join('/');
        const hit = list.find(s => String(s.name || '').trim().toLowerCase() === lower
          && (!artist || singerOf(s).includes(artist)))
          || list.find(s => String(s.name || '').trim().toLowerCase() === lower)
          || (force ? null : list[0]);
        const mid = hit && hit.album && hit.album.mid;
        return mid ? 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + mid + '.jpg' : '';
      } catch (e) {
        if (++qqFailStreak >= QQ_FAIL_LIMIT) tripQQBreaker();
        return '';
      }
    });
  };

  // 优先级：QQ 官方接口 > 音源 tx/wy/kw/kg > 网易官方 > 音源 mg（咪咕封面非原版多，最后兜底）
  // 只试一次 QQ：失败立刻降级，不再固定延迟重试把限流窗口越打越长；冷却期更是直接跳过。
  let url = await qqOfficialCover();
  if (!url) {
    // 音源渠道与网易官方并行探测（优先级：音源 tx/wy/kw/kg > 网易官方），再不行才用咪咕
    const [urls, ncmUrl] = await Promise.all([probe(['tx', 'wy', 'kw', 'kg']), ncmProbe()]);
    url = urls.find(Boolean) || ncmUrl;
    if (!url) url = (await probe(['mg'])).find(Boolean) || '';
  }
  if (url) {
    coverCache.set(key, url);
    missCache.delete(key);
    persistCoverCache(); // 落盘：下次启动/再次搜索直接命中，0ms 出图
  } else {
    missCache.set(key, Date.now() + (force ? 2 * 60 * 1000 : MISS_TTL));
  }
  return url;
  })();
  pendingCovers.set(key, coverTask);
  try { return await coverTask; }
  finally { pendingCovers.delete(key); }
}

module.exports = {
  getLyric, getCover, normalizeCover, yrcToLrc,
  _coverDebug: () => ({
    qqFailStreak, qqCooldownUntil, qqBackoffLevel, qqRequestCount,
    remainingMs: Math.max(0, qqCooldownUntil - Date.now())
  })
};
