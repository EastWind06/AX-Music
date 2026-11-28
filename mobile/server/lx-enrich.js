/**
 * lx-enrich.js - 歌词与封面补全
 * 歌词模块移植自洛雪 renderer.js.map 的原始源码（wy / tx / kg / kw / mg）
 * 封面：搜索结果自带 img 优先（http 升级 https）；缺失时用同一音源按歌名跨平台补封面
 */
const crypto = require('crypto');
const zlib = require('zlib');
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
  // 兜底 1：QQ 按歌名+歌手搜 songmid，再拿歌词（严格校验歌名/歌手，拒绝翻唱）
  if (!text && name && source !== 'tx') {
    try {
      const artistMain = String(song.artist || song.singer || '').split(/[&,、/]/)[0].trim().toLowerCase();
      const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
      const BAD = /翻唱|cover|dj|女声版|男声版|钢琴版|伴奏|纯音乐|remix|现场|live|原唱/i;
      const r = await LXR.search(name + (artistMain ? ' ' + artistMain : ''), 'tx', 6);
      for (const s of (r.songs || [])) {
        if (BAD.test(String(s.name || ''))) continue;
        if (norm(s.name) !== norm(name)) continue;
        const sa = String(s.singer || s.artist || '').toLowerCase();
        if (artistMain && sa !== artistMain && !sa.includes(artistMain) && !artistMain.includes(sa)) continue;
        text = await txLyric(s);
        if (text) break;
      }
    } catch (_) {}
  }
  // 兜底 2：网易按歌名+歌手搜多个 ID 逐个试歌词（酷我歌词接口已失效、QQ 常风控）
  // 严格校验歌名一致，避免拿回别的歌的歌词
  if (!text && name) {
    const artist = String(song.artist || song.singer || '').trim();
    const artistMain = artist.split(/[&,、/]/)[0].trim().toLowerCase();
    const kw = name + (artist ? ' ' + artist : '');
    const norm = s => String(s || '').trim().toLowerCase().replace(/\s+/g, '');
    const BAD = /翻唱|cover|dj|女声版|男声版|钢琴版|伴奏|纯音乐|hip|remix|现场|live|原唱|版\)|版）/i;
    try {
      const r = await request('https://music.163.com/api/search/get?s=' + encodeURIComponent(kw) +
        '&type=1&limit=12', { headers: { Referer: 'https://music.163.com' }, timeout: 10000 });
      const body = parseJSON(r.body) || {};
      const candidates = ((body.result || {}).songs || []).filter(s => {
        const sn = String(s.name || '');
        if (BAD.test(sn)) return false; // 拒绝翻唱/DJ/伴奏等版本
        if (norm(sn) !== norm(name)) return false; // 歌名必须完全一致
        const sa = String((s.artists && s.artists[0] && s.artists[0].name) || '').toLowerCase();
        // 歌手必须一致（允许原歌手主名包含关系，如"周杰伦" vs "Jay Chou 周杰伦"）
        if (artistMain && sa !== artistMain && !sa.includes(artistMain) && !artistMain.includes(sa)) return false;
        return true;
      });
      for (const s of candidates) {
        try {
          const lr = await request('https://music.163.com/api/song/lyric?id=' + encodeURIComponent(s.id) +
            '&lv=1&kv=0&tv=0', { headers: { Referer: 'https://music.163.com' }, timeout: 10000 });
          const lj = parseJSON(lr.body) || {};
          const content = lj.lrc && lj.lrc.lyric;
          if (content && content.length > 30) { text = content; break; }
        } catch (_) { /* 换下一个 ID */ }
      }
    } catch (_) {}
  }
  if (text) lyricCache.set(key, text);
  return text;
}

/* ---------------- 封面 ---------------- */
const coverCache = new Map();
const pendingCovers = new Map();      // 同一首歌并发请求去重（搜索结果里常有重复歌曲）
const missCache = new Map();          // 确认找不到的歌：短时间内不再重复打接口
const upgradeAttempted = new Set();   // 旧咪咕缓存每首歌每次运行只尝试升级一次
const MISS_TTL = 10 * 60 * 1000;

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
 * 变量若写在每首歌的任务内部，熔断永远触发不了，几十行搜索并发会把接口打爆。 */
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

/** 封面：QQ 音乐官方渠道优先；缺失则跨平台补齐
 *  song.force=true 时为「校正模式」：不信任源站自带 img（部分音源常给非原版封面），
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
  if (pendingCovers.has(key)) return pendingCovers.get(key);

  const coverTask = (async () => {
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
    const probe = (srcs) => Promise.all(
      srcs.map(src => LXR.search(kw, src, 6).then(pickCover).catch(() => ''))
    );

    /** QQ 音乐官方搜索（不依赖音源脚本）：按专辑 mid 拼官方封面 URL，原版率最高 */
    const qqOfficialCover = async () => {
      if (qqInCooldown()) return '';   // 熔断期内直接跳过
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
          const code = j && j.req && j.req.code;
          const badHttp = !j || (code !== undefined && Number(code) !== 0) || (resp && resp.statusCode >= 400);
          const dataBody = j && j.req && j.req.data && j.req.data.body;
          const hasSongField = !!(dataBody && dataBody.song);
          if (badHttp || !hasSongField) {
            if (++qqFailStreak >= QQ_FAIL_LIMIT) tripQQBreaker();
            return '';
          }
          const list = (dataBody.song.list || []);
          if (!list.length) {
            // 有 song 字段但列表为空：冷门歌或被静默限流；连续多首为空即熔断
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

    // 优先级：QQ 官方接口 > 音源 tx/wy/kw/kg > 音源 mg（咪咕封面非原版多，最后兜底）
    let url = await qqOfficialCover();
    if (!url) {
      const urls = await probe(['tx', 'wy', 'kw', 'kg']);
      url = urls.find(Boolean) || '';
      if (!url) url = (await probe(['mg'])).find(Boolean) || '';
      // 瞬时失败再给一轮机会（此时 QQ 熔断已生效，不会重复打爆）
      if (!url) {
        await new Promise(r => setTimeout(r, 300));
        url = (await probe(['tx', 'wy', 'kw', 'kg', 'mg'])).find(Boolean) || '';
      }
    }
    if (url) {
      coverCache.set(key, url);
      missCache.delete(key);
    } else {
      missCache.set(key, Date.now() + (force ? 2 * 60 * 1000 : MISS_TTL));
    }
    return url;
  })();

  pendingCovers.set(key, coverTask);
  try { return await coverTask; }
  finally { pendingCovers.delete(key); }
}

module.exports = { getLyric, getCover, normalizeCover, yrcToLrc };
