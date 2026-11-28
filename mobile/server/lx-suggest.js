/**
 * lx-suggest.js - 搜索联想词（对齐洛雪搜索框下拉建议）
 * 数据源：QQ 音乐 smartbox + 网易云 suggest/web，聚合歌手名 / 歌曲名 /
 * 组合词（「周杰伦全部歌曲」「周深 大梦归」），按输入关键词前缀匹配、去重、缓存。
 */
const { lxRequest } = require('./lx-sandbox');

const request = (url, opt = {}) => new Promise((resolve, reject) => {
  lxRequest(url, { timeout: 8000, ...opt }, (err, resp) => err ? reject(err) : resolve(resp));
});

function parseJSON(text) {
  if (typeof text === 'object') return text;
  try { return JSON.parse(text); } catch (_) { return null; }
}

/** QQ 音乐 smartbox：返回歌手 / 歌曲 / 专辑名 */
async function qqSuggest(keyword) {
  const url = 'https://c.y.qq.com/splcloud/fcgi-bin/smartbox_new.fcg?is_xml=0&key=' + encodeURIComponent(keyword);
  const resp = await request(url, { headers: { Referer: 'https://y.qq.com' } });
  const body = parseJSON(resp.body);
  const data = (body && body.data) || {};
  const singers = [], songs = [];
  (data.singer && data.singer.itemlist || []).forEach(x => { if (x.name) singers.push(x.name); });
  (data.song && data.song.itemlist || []).forEach(x => { if (x.name) songs.push({ name: x.name, singer: x.singer || x.singername || '' }); });
  return { singers, songs };
}

/** 网易云 suggest/web：返回歌手 / 歌曲 / 歌单 / 专辑名 */
async function wySuggest(keyword) {
  const url = 'https://music.163.com/api/search/suggest/web';
  const resp = await request(url, {
    method: 'post',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      Referer: 'https://music.163.com',
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/60.0.3112.90 Safari/537.36'
    },
    body: 's=' + encodeURIComponent(keyword)
  });
  const body = parseJSON(resp.body);
  const result = (body && body.result) || {};
  const singers = [], songs = [], extras = [];
  (result.artists || []).forEach(x => { if (x.name) singers.push(x.name); });
  (result.songs || []).forEach(x => {
    if (!x.name) return;
    const singer = (x.artists && x.artists[0] && x.artists[0].name) || '';
    songs.push({ name: x.name, singer });
  });
  (result.albums || []).forEach(x => { if (x.name) extras.push(x.name); });
  (result.playlists || []).forEach(x => { if (x.name) extras.push(x.name); });
  return { singers, songs, extras };
}

/** 关键词匹配：以关键词开头，或包含关键词 */
function match(word, keyword) {
  if (!word) return false;
  const w = String(word).toLowerCase();
  const k = keyword.toLowerCase();
  return w.startsWith(k) || w.includes(k);
}

/** 生成「周杰伦全部歌曲」「周深 大梦归」这类组合建议词 */
function buildCombo(singers, songs, keyword) {
  const combos = [];
  const top = singers.slice(0, 4);
  top.forEach((s, i) => {
    if (i < 2) combos.push(`${s}全部歌曲`);
  });
  // 歌手 + 该歌手的一首歌
  songs.slice(0, 6).forEach(sg => {
    if (sg.singer && match(sg.singer, keyword)) combos.push(`${sg.singer} ${sg.name}`);
  });
  return combos;
}

const cache = new Map();
const CACHE_TTL = 5 * 60 * 1000;

/**
 * 获取联想词
 * @param {string} keyword 输入关键词
 * @param {string[]} history 本地搜索历史（可选）
 * @returns {Promise<string[]>} 最多 10 条建议
 */
async function getSuggest(keyword, history = []) {
  keyword = String(keyword || '').trim();
  if (!keyword) return [];

  const ck = keyword.toLowerCase();
  const hit = cache.get(ck);
  if (hit && Date.now() - hit.t < CACHE_TTL) return hit.list;

  let singers = [], songs = [], extras = [];
  const results = await Promise.all([
    qqSuggest(keyword).catch(() => ({ singers: [], songs: [] })),
    wySuggest(keyword).catch(() => ({ singers: [], songs: [], extras: [] }))
  ]);
  for (const r of results) {
    if (r.singers) singers.push(...r.singers);
    if (r.songs) songs.push(...r.songs);
    if (r.extras) extras.push(...r.extras);
  }

  // 去重 + 关键词过滤
  const seen = new Set();
  const uniq = arr => arr.filter(x => {
    const v = String(x || '').trim();
    if (!v || seen.has(v)) return false;
    seen.add(v);
    return true;
  });

  // 过滤掉带分隔符/过长/带特殊符号的歌单、标题类杂项，保持联想词干净
  const clean = w => w && w.length <= 24 && !/[|｜【】\[\]（）()]/.test(w);
  const pureSingers = uniq(singers.filter(s => match(s, keyword) && clean(s)));
  const pureSongs = uniq(songs.map(s => s.name).filter(n => match(n, keyword) && clean(n)));
  const combos = uniq(buildCombo(pureSingers, songs, keyword).filter(c => match(c, keyword) && clean(c)));
  const other = uniq(extras.filter(x => match(x, keyword) && clean(x) && x.length <= 12));

  // 历史记录优先补全（洛雪下拉会混历史搜索词）
  const hist = uniq(history.filter(h => match(h, keyword) && clean(h)));

  // 混排：以歌手名为主，穿插「全部歌曲」「歌手 歌名」组合词，贴近洛雪下拉观感
  const list = [];
  const push = v => { if (v && !list.includes(v) && list.length < 10) list.push(v); };
  pureSingers.slice(0, 3).forEach(push);
  combos.filter(c => c.includes('全部歌曲')).slice(0, 1).forEach(push);
  pureSingers.slice(3, 6).forEach(push);
  combos.filter(c => !c.includes('全部歌曲')).slice(0, 1).forEach(push);
  pureSingers.slice(6, 9).forEach(push);
  combos.filter(c => c.includes('全部歌曲')).slice(1, 2).forEach(push);
  // 不够则用剩余歌手 / 歌曲 / 组合补齐
  [...pureSingers, ...pureSongs, ...combos, ...other, ...hist].forEach(push);

  // 兜底：在线都失败时至少给关键词本身 + 常见组合
  if (!list.length) {
    push(keyword);
    push(`${keyword}全部歌曲`);
  }

  const result = list.slice(0, 10);
  cache.set(ck, { t: Date.now(), list: result });
  return result;
}

module.exports = { getSuggest };
