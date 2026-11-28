/**
 * SearchAPI - 内置多平台音乐搜索
 *
 * 复刻洛雪音乐的内置搜索接口，绕过 NeteaseCloudMusicApi 的风控问题。
 * 支持平台：网易(wy) / 酷狗(kg) / QQ(tx) / 酷我(kw) / 聚合(all)
 * 每个请求带对应的 Referer/UA，与洛雪行为一致。
 */
const crypto = require('crypto');
const { lxRequest } = require('./lx-sandbox');

const UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';

const SOURCE_NAMES = {
  all: '聚合大会',
  wy: '小芸音乐',   // 网易
  kg: '小枸音乐',   // 酷狗
  tx: '小秋音乐',   // QQ
  kw: '小蜗音乐',   // 酷我
  mg: '小蜜音乐'    // 咪咕（暂不可用）
};

/** 发起请求并返回字符串 body */
function request(url, opts = {}) {
  return new Promise((resolve, reject) => {
    lxRequest(url, {
      timeout: opts.timeout || 9000,
      method: opts.method || 'GET',
      headers: { 'User-Agent': UA, ...(opts.headers || {}) },
      body: opts.body
    }, (err, resp) => {
      if (err) return reject(err);
      if (resp.statusCode !== 200) return reject(new Error('HTTP ' + resp.statusCode));
      resolve(resp.body);
    });
  });
}

/** 宽松 JSON 解析：兼容单引号 JS 对象字面量（酷我） */
function looseJson(text) {
  try { return JSON.parse(text); }
  catch (e) {
    try {
      // 单引号 → 双引号，键名加引号
      let s = text.replace(/\\'/g, "'").replace(/'/g, '"');
      return JSON.parse(s);
    } catch (e2) { throw e; }
  }
}

/* ---------------- 平台搜索实现 ---------------- */

/** 网易云音乐 */
async function searchWy(keyword, limit) {
  const url = 'https://music.163.com/api/search/get?type=1&s=' + encodeURIComponent(keyword) +
              '&limit=' + limit + '&offset=0';
  const text = await request(url, { headers: { Referer: 'https://music.163.com' } });
  const data = JSON.parse(text);
  const songs = (data.result && data.result.songs) || [];
  return songs.map(s => ({
    id: 'wy_' + s.id,
    songId: s.id,
    source: 'wy',
    title: s.name || '未知歌曲',
    artist: (s.artists || []).map(a => a.name).join(' / '),
    album: (s.album && s.album.name) || '',
    cover: (s.album && s.album.picUrl) || '',
    duration: s.duration || 0
  }));
}

/** 酷狗音乐 */
async function searchKg(keyword, limit) {
  const url = 'https://songsearch.kugou.com/song_search_v2?keyword=' + encodeURIComponent(keyword) +
              '&page=1&pagesize=' + limit + '&filter=2&iscorrection=1&fuzzy_privilege=0';
  const text = await request(url, { headers: { Referer: 'https://www.kugou.com/' } });
  const data = JSON.parse(text);
  const songs = (data.data && data.data.lists) || [];
  return songs.map(s => ({
    id: 'kg_' + (s.FileHash || s.ID),
    songId: s.ID,
    fileHash: s.FileHash,
    source: 'kg',
    title: (s.SongName || '').replace(/<[^>]*>/g, '') || '未知歌曲',
    artist: s.SingerName || '',
    album: s.AlbumName || '',
    cover: '',
    duration: s.Duration || 0
  }));
}

/** 酷我音乐（返回单引号 JS 对象） */
async function searchKw(keyword, limit) {
  const url = 'http://search.kuwo.cn/r.s?all=' + encodeURIComponent(keyword) +
              '&ft=music&itemset=web_2013&client=kt&pn=0&rn=' + limit +
              '&rformat=json&encoding=utf8';
  const text = await request(url, { headers: { Referer: 'http://www.kuwo.cn/' } });
  const data = looseJson(text);
  // 酷我返回结构：顶层就是 {SONG:[...], TOTAL:...} 或 {abslist:[...]}
  const songs = data.SONG || data.abslist || data.list || [];
  return songs.map(s => ({
    id: 'kw_' + (s.RID || s.MUSICRID || s.ID),
    songId: s.RID || s.MUSICRID || s.ID,
    source: 'kw',
    title: s.NAME || s.SONGNAME || s.name || '未知歌曲',
    artist: s.ARTIST || s.artist || '',
    album: s.ALBUM || s.album || '',
    cover: '',
    duration: s.DURATION || s.duration || 0
  }));
}

/* ---------------- QQ 音乐 sign 算法（复刻洛雪） ---------------- */
const _e = [23, 14, 6, 36, 16, 40, 7, 19];
const _me = [16, 1, 32, 12, 19, 27, 8, 5];
const _he = [89, 39, 179, 150, 218, 82, 58, 252, 177, 52, 186, 123, 120, 64, 242, 133, 143, 161, 121, 179];
function ge(arr, idx) { return idx.map(i => arr[i]).join(''); }
function makeSign(bodyStr) {
  const sha1 = crypto.createHash('sha1').update(bodyStr).digest('hex');
  const n = ge(sha1, _e);
  const o = ge(sha1, _me);
  const i = _he.map((v, idx) => v ^ parseInt(sha1.slice(2 * idx, 2 * idx + 2), 16));
  const s = Buffer.from(i).toString('base64').replace(/[\/+=]/g, '');
  return ('zzc' + n + s + o).toLowerCase();
}

/** QQ 音乐（musics.fcg + sign） */
async function searchTx(keyword, limit) {
  const body = {
    comm: {
      _channelid: '0', _os_version: '6.2.9200-2', ct: '19', cv: '2151',
      guid: '1F70E520B2EAA7D25E11760783C53CA9', patch: '118',
      psrf_access_token_expiresAt: 0, psrf_qqaccess_token: '', psrf_qqopenid: '',
      psrf_qqunionid: '', tmeAppID: 'qqmusic', tmeLoginType: 0, uin: '0',
      wid: '7223299733393904640'
    },
    'music.search.SearchCgiService': {
      module: 'music.search.SearchCgiService',
      method: 'DoSearchForQQMusicDesktop',
      param: {
        grp: 1, num_per_page: limit, page_num: 1, query: keyword,
        remoteplace: 'txt.newclient.top', search_type: 0,
        searchid: Math.random().toString(36).slice(2, 34)
      }
    }
  };
  const bodyStr = JSON.stringify(body);
  const sign = makeSign(bodyStr);
  const text = await request('https://u.y.qq.com/cgi-bin/musics.fcg?sign=' + sign, {
    method: 'POST',
    headers: {
      'User-Agent': 'QQMusic 14090508(android 12)',
      'Content-Type': 'application/json',
      Referer: 'https://y.qq.com/'
    },
    body: bodyStr
  });
  const data = JSON.parse(text);
  const svc = (data && data['music.search.SearchCgiService']) || data.req;
  const respBody = svc && svc.data && svc.data.body;
  const list = (respBody && respBody.song && respBody.song.list) ||
               (respBody && respBody.songlist) ||
               (svc && svc.data && svc.data.songlist) || [];
  if (!Array.isArray(list)) return [];
  return list.map(item => {
    const s = item.data || item;
    return {
      id: 'tx_' + (s.mid || s.songmid || s.id),
      songId: s.mid || s.songmid || s.id,
      source: 'tx',
      title: s.name || s.title || '未知歌曲',
      artist: (s.singer || []).map(x => x.name).join(' / '),
      album: (s.album && (s.album.name || s.album.title)) || '',
      cover: (s.album && s.album.pic) || '',
      duration: s.interval * 1000 || 0
    };
  });
}

/* ---------------- 统一入口 ---------------- */
const SEARCHERS = { wy: searchWy, kg: searchKg, tx: searchTx, kw: searchKw };

/**
 * 搜索歌曲
 * @param {string} keyword 关键词
 * @param {string} source 平台：wy/kg/tx/kw/all
 * @param {number} limit 每平台数量
 * @returns {Promise<{songs:Array, results:Object, errors:Object}>}
 */
async function search(keyword, source = 'all', limit = 20) {
  keyword = String(keyword || '').trim();
  if (!keyword) return { songs: [], results: {}, errors: {} };

  const targets = source === 'all' ? Object.keys(SEARCHERS) : [source];
  const results = {};
  const errors = {};

  await Promise.all(targets.map(async s => {
    const fn = SEARCHERS[s];
    if (!fn) { errors[s] = '不支持的平台'; return; }
    try {
      const list = await fn(keyword, limit);
      results[s] = list;
    } catch (e) {
      errors[s] = e.message || String(e);
      results[s] = [];
    }
  }));

  // 聚合：交错合并各平台结果，保证平台多样性
  let songs = [];
  if (source === 'all') {
    const maxLen = Math.max(0, ...targets.map(s => (results[s] || []).length));
    for (let i = 0; i < maxLen; i++) {
      for (const s of targets) {
        if (results[s] && results[s][i]) songs.push(results[s][i]);
      }
    }
  } else {
    songs = results[source] || [];
  }

  return { songs, results, errors };
}

module.exports = { search, SOURCE_NAMES, searchWy, searchKg, searchTx, searchKw };
