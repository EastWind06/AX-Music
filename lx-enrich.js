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
function normalizeCover(url) {
  if (!url || typeof url !== 'string') return '';
  // 网易图片 CDN 支持 https，升级避免混合内容与防盗链
  if (/^http:\/\/(p\d+\.music\.126\.net|cu\.music\.126\.net)/.test(url)) return url.replace(/^http:/, 'https:');
  return url;
}

/** 封面：QQ 音乐优先获取；缺失则跨平台补齐
 *  song.force=true 时为「校正模式」：不信任源站自带 img（小秋等音源常给非原版封面），
 *  强制从 QQ 音乐等官方渠道重取，且要求歌名精确匹配 */
async function getCover(song) {
  if (!song) return '';
  const force = !!song.force;
  const own = force ? '' : normalizeCover(song.img || song.cover || (song.lx && song.lx.img) || '');
  if (own) return own;

  const name = song.name || song.title || '';
  if (!name) return '';
  const artist = song.singer || song.artist || '';
  const key = (force ? 'coverF:' : 'cover:') + name + ':' + artist;
  const cached = coverCache.get(key);
  // 咪咕图非原版多：校正模式下遇到缓存的咪咕结果，仍尝试升级为 QQ 官方图
  if (cached && !(force && /migu/i.test(cached))) return cached;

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
      ncmProbe = async () => {
        try {
          const res = await NCM.search({ keywords: kw, limit: 6, type: 1 });
          const list = (res.body && res.body.result && res.body.result.songs) || [];
          const hit = list.find(s => String(s.name || '').trim().toLowerCase() === lower
            && (!artist || (s.artists || []).some(a => String(a.name || '').includes(artist))))
            || list.find(s => String(s.name || '').trim().toLowerCase() === lower)
            || (force ? null : list[0]);
          return hit && hit.al && hit.al.picUrl ? normalizeCover(hit.al.picUrl) : '';
        } catch (e) { return ''; }
      };
    }
  } catch (e) { /* 模块不可用则跳过该兜底 */ }

  /** QQ 音乐官方搜索（不依赖音源脚本）：按专辑 mid 拼官方封面 URL，原版率最高 */
  const qqOfficialCover = async () => {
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
      const list = (j && j.req && j.req.data && j.req.data.body && j.req.data.body.song && j.req.data.body.song.list) || [];
      if (!list.length) return '';
      const singerOf = s => (s.singer || []).map(a => String(a.name || '')).join('/');
      const hit = list.find(s => String(s.name || '').trim().toLowerCase() === lower
        && (!artist || singerOf(s).includes(artist)))
        || list.find(s => String(s.name || '').trim().toLowerCase() === lower)
        || (force ? null : list[0]);
      const mid = hit && hit.album && hit.album.mid;
      return mid ? 'https://y.gtimg.cn/music/photo_new/T002R500x500M000' + mid + '.jpg' : '';
    } catch (e) { return ''; }
  };

  // 优先级：QQ 官方接口 > 音源 tx/wy/kw/kg > 网易官方 > 音源 mg（咪咕封面非原版多，最后兜底）
  // QQ 接口偶发启动期抖动，失败先短重试一次再降级，避免咪咕图被缓存占位
  let url = await qqOfficialCover();
  if (!url) {
    await new Promise(r => setTimeout(r, 400));
    url = await qqOfficialCover();
  }
  if (!url) {
    let urls = await probe(['tx', 'wy', 'kw', 'kg']);
    url = urls.find(Boolean) || '';
    if (!url) url = await ncmProbe();
    if (!url) {
      urls = await probe(['mg']);
      url = urls.find(Boolean) || '';
    }
  }
  if (!url) {
    // 首轮全失败（网络抖动/风控）：短暂等待后再重试一轮
    await new Promise(r => setTimeout(r, 300));
    url = await qqOfficialCover();
    if (!url) {
      let urls = await probe(['tx', 'wy', 'kw', 'kg', 'mg']);
      url = urls.find(Boolean) || '';
      if (!url) url = await ncmProbe();
    }
  }
  if (url) coverCache.set(key, url);
  return url;
}

module.exports = { getLyric, getCover, normalizeCover, yrcToLrc };
