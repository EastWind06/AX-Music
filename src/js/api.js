/**
 * MusicAPI - 在线音源封装
 * 通过 IPC 调用主进程中的 NeteaseCloudMusicApi 服务
 * 提供搜索、歌单、播放链接、歌词、推荐等接口
 * 并把原始数据规范化为统一歌曲结构
 */
const MusicAPI = (() => {
  const call = (path, query) => window.melody.api(path, query);

  /** 规范化歌曲对象 */
  function normalizeSong(raw) {
    if (!raw) return null;
    const al = raw.al || raw.album || {};
    const ar = raw.ar || raw.artists || [];
    const artists = ar.map(a => a.name).filter(Boolean);
    return {
      id: raw.id,
      title: raw.name || '未知歌曲',
      artists: artists,
      artist: artists.join(' / '),
      album: al.name || '',
      cover: al.picUrl || raw.picUrl || '',
      duration: raw.dt || raw.duration || 0,
      tags: inferTags(raw.name || '', al.name || ''),
      source: raw.source || 'wy',   // 平台标识，供 LX 音源使用
      songId: raw.id,
      raw: raw
    };
  }

  /**
   * 从歌名/专辑名推断风格标签（用于内容推荐）
   * 实际生产环境应使用音乐特征库，这里用关键词启发式做演示
   */
  function inferTags(name, album) {
    const text = (name + ' ' + album).toLowerCase();
    const dict = {
      '流行': ['流行', '情歌', '爱', '心', '温柔', '浪漫'],
      '摇滚': ['摇滚', 'rock', '狂', '燃', '怒', '自由'],
      '电子': ['电子', 'edm', '舞曲', 'remix', '电音', 'dj'],
      '古风': ['古风', '墨', '长安', '山河', '江湖', '倾城', '烟花', '国风'],
      '说唱': ['说唱', 'rap', 'hiphop', '嘻哈'],
      '民谣': ['民谣', '远方', '姑娘', '酒', '青春', '风'],
      '抒情': ['抒情', '伤感', '泪', '错过', '回忆', '遗憾', '孤单'],
      '励志': ['励志', '梦想', '希望', '光', '勇敢', '明天', 'star'],
      '轻音乐': ['轻音乐', '纯音乐', '钢琴', '吉他', '小提琴', '伴奏'],
      '动漫': ['动漫', '动画', '二次元', '主题曲', 'op', 'ed'],
      '爵士': ['爵士', 'jazz', '布鲁斯'],
      '古典': ['古典', '交响', '奏鸣曲', 'classical']
    };
    const tags = [];
    Object.entries(dict).forEach(([tag, kws]) => {
      if (kws.some(k => text.includes(k))) tags.push(tag);
    });
    if (tags.length === 0) tags.push('流行'); // 默认标签
    return tags.slice(0, 3);
  }

  /** http 封面升级为 https，避免混合内容被拦截 */
  function fixCover(url) {
    if (!url || typeof url !== 'string') return '';
    if (/^http:\/\/(p\d+\.music\.126\.net|cu\.music\.126\.net)/.test(url)) return url.replace(/^http:/, 'https:');
    return url;
  }

  /** 统一歌曲时长为毫秒（兼容某些渠道返回秒数，如 233 → 233000，避免时长校验误判为 0.2s） */
  function normDurationMs(d) {
    const n = Number(d) || 0;
    if (n <= 0) return 0;
    return n < 3600 ? Math.round(n * 1000) : Math.round(n);
  }

  /** 把 LX renderer 搜索结果转成播放器统一结构 */
  function normalizeLXSongs(s) {
    if (!s) return null;
    const id = s.songmid || s.songId || s.hash || s.copyrightId || s.id || '';
    const artist = s.singer || '';
    const interval = String(s.interval || '').split(':').map(n => parseInt(n, 10) || 0);
    let duration = 0;
    if (interval.length === 2) duration = (interval[0] * 60 + interval[1]) * 1000;
    const qualities = (s.types || []).map(t => t.type);
    return {
      id,
      title: s.name || '未知歌曲',
      artists: artist ? artist.split(/[、&/]/).map(x => x.trim()).filter(Boolean) : [],
      artist,
      album: s.albumName || '',
      cover: fixCover(s.img),
      duration,
      tags: inferTags(s.name || '', s.albumName || ''),
      source: s.source || 'wy',
      songId: id,
      fileHash: s.hash || (s._types && s._types['128k'] && s._types['128k'].hash) || '',
      qualities,
      lx: s,
      online: true
    };
  }

  /** 搜索歌曲：直接复用洛雪 renderer.js 内置搜索模块 */
  async function search(keyword, limit = 30, type = 1, source = 'all') {
    if (type === 1 && window.melody && window.melody.lxSearch) {
      const res = await window.melody.lxSearch(keyword, source, limit);
      if (res && res.songs) return res.songs.map(normalizeLXSongs).filter(Boolean);
      return [];
    }
    return [];
  }

  /** 内置多平台搜索兜底：不依赖用户导入的音源脚本（音源渠道挂了也能出结果） */
  async function searchBuiltin(keyword, source = 'all', limit = 40) {
    if (!window.melody || !window.melody.searchMulti) return [];
    try {
      // 内置搜索不支持咪咕，自动改用聚合平台
      const src = source === 'mg' || source === 'all' ? 'all' : source;
      const res = await window.melody.searchMulti(keyword, src, limit);
      const list = (res && res.songs) || [];
      return list.filter(s => s && s.title).map(s => ({
        ...s,
        id: s.id || (s.source || 'builtin') + '_' + s.title,
        artists: s.artist ? String(s.artist).split(/[、&/]/).map(x => x.trim()).filter(Boolean) : [],
        tags: inferTags(s.title || '', s.album || ''),
        duration: normDurationMs(s.duration),
        qualities: [],
        cover: fixCover(s.cover || ''),
        online: true,
        builtin: true
      }));
    } catch (e) { return []; }
  }

  /** QQ / 酷狗 歌单歌曲 → 播放器统一结构（播放时仍由音源脚本按歌名+歌手匹配） */
  function normalizeForeignSong(raw) {
    if (!raw || !raw.title) return null;
    const artist = raw.artist || '';
    return {
      id: raw.id,
      songId: raw.id,
      title: raw.title,
      artists: String(artist).split(/[、&/]/).map(x => x.trim()).filter(Boolean),
      artist,
      album: raw.album || '',
      cover: raw.cover || '',
      duration: normDurationMs(raw.duration),
      tags: inferTags(raw.title, raw.album || ''),
      source: raw.source || 'wy',
      fileHash: raw.source === 'kg' ? (raw.songmid || raw.id) : '',
      songmid: raw.source === 'tx' ? raw.id : '',
      online: true
    };
  }

  /** 歌单搜索缓存：QQ 接口对高频请求会限流，短时间内复用结果，避免反复触发 */
  const plSearchCache = new Map();

  /** 搜索歌单：platform = wy（网易云）| tx（QQ 音乐）| kg（酷狗音乐） */
  async function searchPlaylists(keyword, limit = 20, platform = 'wy') {
    if (platform === 'tx' || platform === 'kg') {
      const ck = platform + '|' + String(keyword).trim().toLowerCase();
      const hit = plSearchCache.get(ck);
      // 有结果缓存 5 分钟；空结果只缓存 20 秒，避免限流时反复打接口
      if (hit && Date.now() - hit.at < (hit.list.length ? 5 * 60 * 1000 : 20000)) return hit.list;
      let list = [];
      for (let attempt = 0; attempt < 2 && !list.length; attempt++) {
        if (attempt) await new Promise(r => setTimeout(r, 1200));
        try {
          const res = await window.melody.playlistSearch(keyword, platform, limit);
          if (res && res.ok && Array.isArray(res.list)) list = res.list;
        } catch (e) { /* 接口异常时返回空，由界面提示 */ }
      }
      plSearchCache.set(ck, { at: Date.now(), list });
      return list;
    }
    try {
      const res = await call('/search', { keywords: keyword, limit, type: 1000 });
      if (res.code === 200 && res.result && res.result.playlists) {
        return res.result.playlists.map(p => ({
          id: p.id, name: p.name, cover: p.coverImgUrl,
          description: p.description, count: p.trackCount, playCount: p.playCount,
          platform: 'wy'
        }));
      }
    } catch (e) { /* 回落 */ }
    return DemoLibrary.getPlaylists().filter(p => p.name.includes(keyword)).map(p => ({ ...p, platform: 'wy' }));
  }

  /* ---------- 歌手 / 专辑（网易云 / QQ 音乐 / 酷狗音乐） ---------- */
  const ARTIST_PLATFORMS = ['wy', 'tx', 'kg'];
  const normPlatform = p => (ARTIST_PLATFORMS.includes(p) ? p : 'wy');

  /** 搜索歌手：wy 用网易云 type=100；tx/kg 走主进程抓取。返回 [{ id, name, cover, alias, albumSize, musicSize, platform }] */
  async function searchArtists(keyword, limit = 24, platform = 'wy') {
    const pf = normPlatform(platform);
    if (pf !== 'wy') {
      // QQ/酷狗接口偶发限流返回空，重试 2 次
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise(r => setTimeout(r, 500 * attempt));
        try {
          const res = await window.melody.artistSearch(keyword, pf, limit);
          const list = (res && res.list) || [];
          if (list.length) {
            return list.map(a => ({
              id: a.id, name: a.name || '未知歌手', cover: fixCover(a.cover || ''),
              alias: (a.alias || []).filter(Boolean), albumSize: a.albumSize || 0,
              musicSize: a.musicSize || 0, platform: pf
            })).filter(a => a.id);
          }
        } catch (e) { /* 重试 */ }
      }
      return [];
    }
    try {
      const res = await call('/search', { keywords: keyword, limit, type: 100, offset: 0 });
      const list = (res && res.result && res.result.artists) || [];
      return list.map(a => ({
        id: a.id, name: a.name || '未知歌手',
        cover: fixCover(a.picUrl || a.img1v1Url || ''),
        alias: (a.alias || []).filter(Boolean),
        albumSize: a.albumSize || 0,
        musicSize: a.musicSize || 0,
        platform: 'wy'
      })).filter(a => a.id);
    } catch (e) { return []; }
  }

  /**
   * 按歌手名精确定位歌手 id（网易云）。
   * 背景：/search type=100（歌手搜索）对某些名字会返回关联歌手排在前面
   *   （如搜「宋冬野」第一位却是「马頔」），导致详情页点歌手名跳错人。
   * 方案：改用单曲搜索 type=1，统计 artists 中与目标名完全一致的 id 出现次数，
   *   取最高频的真实歌手 id。实测搜「宋冬野」前 30 首全部指向 id=5073。
   * 返回 { id, name, cover } 或 null。
   */
  async function locateArtistId(name) {
    const target = String(name || '').trim().toLowerCase().replace(/\s+/g, '');
    if (!target) return null;
    try {
      const res = await call('/search', { keywords: name, type: 1, limit: 30, offset: 0 });
      const songs = (res && res.result && res.result.songs) || [];
      const counts = new Map(); // id -> { id, name, cover, n }
      for (const s of songs) {
        const ar = s.artists || s.ar || [];
        const al = s.album || s.al || {};
        for (const a of ar) {
          const an = String(a.name || '').toLowerCase().replace(/\s+/g, '');
          // 精确一致（含去掉空格），排除「小宋冬野」「宋冬野fan」这类
          if (an !== target || !a.id) continue;
          const cur = counts.get(a.id) || { id: a.id, name: a.name, cover: fixCover(al.picUrl || ''), n: 0 };
          cur.n++;
          counts.set(a.id, cur);
        }
      }
      let best = null;
      for (const v of counts.values()) if (!best || v.n > best.n) best = v;
      if (best) return best;
    } catch (e) { /* 回落歌手搜索 */ }
    // 兜底：歌手搜索里精确匹配名字（不再盲取 list[0]）
    try {
      const list = await searchArtists(name, 20, 'wy');
      const hit = list.find(a => String(a.name || '').toLowerCase().replace(/\s+/g, '') === target);
      return hit || null;
    } catch (e) { return null; }
  }

  /** 歌手详情：wy 用网易云；其他平台用搜索结果 meta 兜底，无简介接口 */
  async function artistDetail(id, platform = 'wy', meta = null) {
    const pf = normPlatform(platform);
    if (pf !== 'wy') {
      // QQ / 酷狗没有稳定的歌手简介接口；用搜索卡片 meta + 歌曲数构造详情
      return {
        id, name: (meta && meta.name) || '', cover: fixCover((meta && meta.cover) || ''),
        alias: (meta && meta.alias) || [], desc: '',
        musicSize: (meta && meta.musicSize) || 0, albumSize: (meta && meta.albumSize) || 0,
        identifyTags: [], platform: pf
      };
    }
    try {
      const res = await call('/artist/detail', { id: Number(id) });
      const d = (res && res.data) || {};
      const a = d.artist || {};
      const data = (d.identifyTags || []).map(t => t.title || t).filter(Boolean);
      // 网易云 artist/detail 的封面在 cover / avatar 字段（部分老版本叫 picUrl），
      // 且多为 http://pN.music.126.net 链接，需升级 https 否则被混合内容拦截
      const rawCover = a.cover || a.avatar || a.picUrl || '';
      return {
        id: a.id || Number(id), name: a.name || '', cover: fixCover(rawCover),
        alias: (a.alias || []).filter(Boolean),
        desc: a.briefDesc || '', musicSize: a.musicSize || 0, albumSize: a.albumSize || 0,
        identifyTags: data.length ? data : ((a.identifyTag && [a.identifyTag]) || []),
        platform: 'wy'
      };
    } catch (e) { return null; }
  }

  /** 把网易云原始歌曲（ar/al 结构）归一化为播放器统一结构 */
  function normalizeWySong(raw) {
    if (!raw) return null;
    const al = raw.al || raw.album || {};
    const ar = raw.ar || raw.artists || [];
    const artists = ar.map(a => a && a.name).filter(Boolean);
    return {
      id: raw.id, title: raw.name || '未知歌曲',
      artists, artist: artists.join(' / '),
      album: al.name || '', cover: fixCover(al.picUrl || ''),
      duration: raw.dt || 0, tags: inferTags(raw.name || '', al.name || ''),
      source: 'wy', songId: raw.id, raw: raw
    };
  }

  /** 歌手热门歌曲（分页）：wy 走网易云；tx/kg 走主进程，返回统一歌曲结构数组 */
  async function artistSongs(id, limit = 50, offset = 0, platform = 'wy', name = '') {
    const pf = normPlatform(platform);
    if (pf !== 'wy') {
      // QQ musicu 搜索偶发限流/冷启动返回空，重试 3 次
      for (let attempt = 0; attempt < 3; attempt++) {
        if (attempt) await new Promise(r => setTimeout(r, 500 * attempt));
        try {
          const res = await window.melody.artistSongs(id, name, pf, limit);
          const list = (res && res.list) || [];
          if (list.length) return list.map(s => normalizeForeignSong({ ...s, source: pf })).filter(Boolean);
        } catch (e) { /* 重试 */ }
      }
      return [];
    }
    try {
      const res = await call('/artist/songs', { id: Number(id), limit, offset });
      const list = (res && res.songs) || [];
      return list.map(normalizeWySong).filter(Boolean);
    } catch (e) { return []; }
  }

  /** 歌手专辑（分页）：返回 [{ id, name, cover, size, year, type, platform }] */
  async function artistAlbums(id, limit = 60, offset = 0, platform = 'wy') {
    const pf = normPlatform(platform);
    if (pf !== 'wy') {
      try {
        const res = await window.melody.artistAlbums(id, pf, limit);
        const list = (res && res.list) || [];
        return list.map(a => ({
          id: a.id, name: a.name || '未知专辑', cover: fixCover(a.cover || ''),
          size: a.size || 0, year: a.year || '', type: a.type || '', alias: a.alias || [], platform: pf
        })).filter(a => a.id);
      } catch (e) { return []; }
    }
    try {
      const res = await call('/artist/album', { id: Number(id), limit, offset });
      const list = (res && res.hotAlbums) || [];
      return list.map(a => ({
        id: a.id, name: a.name || '未知专辑', cover: fixCover(a.picUrl || ''),
        size: a.size || 0, year: a.year || '', type: a.type || '', alias: a.alias || [], platform: 'wy'
      })).filter(a => a.id);
    } catch (e) { return []; }
  }

  /** 专辑详情（含歌曲列表）：返回 { id, name, cover, desc, artist, artistId, publishTime, songs[], platform } */
  async function albumDetail(id, platform = 'wy') {
    const pf = normPlatform(platform);
    if (pf !== 'wy') {
      try {
        const d = await window.melody.albumDetail(id, pf);
        if (!d || !d.songs || !d.songs.length) return null;
        return {
          id, name: d.name || '未知专辑', cover: fixCover(d.cover || ''), desc: d.desc || '',
          artist: d.artist || '', artistId: null, publishTime: d.publishTime || null,
          songs: d.songs.map(s => normalizeForeignSong({ ...s, source: pf })).filter(Boolean),
          platform: pf
        };
      } catch (e) { return null; }
    }
    try {
      const res = await call('/album', { id: Number(id) });
      const ab = (res && res.album) || {};
      const ar = ab.artist || {};
      const list = (res && res.songs) || [];
      return {
        id: ab.id || Number(id), name: ab.name || '未知专辑',
        cover: fixCover(ab.picUrl || ''), desc: ab.description || '',
        artist: ar.name || '', artistId: ar.id || null,
        publishTime: ab.publishTime || null,
        songs: list.map(normalizeWySong).filter(Boolean),
        platform: 'wy'
      };
    } catch (e) { return null; }
  }

  /** 按 QQ 号拉取公开歌单（导入 QQ 音乐歌单用），返回 { ok, nickname, list, error } */
  async function qqUserPlaylists(uin) {
    try {
      const res = await window.melody.qqUserPlaylists(uin);
      if (res && res.ok) return res;
      return { ok: false, nickname: '', list: [], error: (res && res.error) || '获取失败，请稍后再试' };
    } catch (e) {
      return { ok: false, nickname: '', list: [], error: (e && e.message) || '获取失败，请检查网络' };
    }
  }

  /** 推荐歌单（发现页） */
  async function personalizedPlaylists(limit = 18) {
    try {
      const res = await call('/personalized', { limit });
      if (res.code === 200 && res.result && res.result.length) {
        return res.result.map(p => ({
          id: p.id, name: p.name, cover: p.picUrl,
          description: p.copywriter, playCount: p.playCount
        }));
      }
    } catch (e) { /* 回落 */ }
    return DemoLibrary.getPlaylists().slice(0, limit);
  }

  /** 播放量格式化：16123 -> 1.6万 */
  function fmtPlayCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }

  /** 宝藏歌单库：网易云歌单广场的热门歌单（网友创建的真实合集，实时更新）
   *  offset 支持换一批；短缓存 5 分钟，避免频繁请求 */
  const treasureCache = new Map(); // offset -> { at, list }
  async function treasurePlaylists(limit = 10, offset = 0) {
    const key = 'sq:' + offset;
    const hit = treasureCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
    const mapPl = p => ({
      id: p.id, name: p.name, cover: p.coverImgUrl || p.picUrl,
      playCount: p.playCount, trackCount: p.trackCount,
      creator: (p.creator && p.creator.nickname) || ''
    });
    let list = [];
    // 主接口带重试：刚启动时接口可能未就绪，直接回落会丢失 offset 随机性
    // （精品歌单回落接口不支持翻页，导致每次打开软件都是同一页）
    for (let attempt = 0; attempt < 2 && !list.length; attempt++) {
      if (attempt) await new Promise(r => setTimeout(r, 2500));
      try {
        const res = await call('/top/playlist', { limit, offset, order: 'hot', cat: '全部' });
        if (res.code === 200 && res.playlists && res.playlists.length) {
          list = res.playlists.map(mapPl).filter(p => p.id && p.name);
        }
      } catch (e) { /* 回落精品歌单 */ }
    }
    if (!list.length) {
      try {
        const res = await call('/top/playlist/highquality', { limit, cat: '全部' });
        if (res.code === 200 && res.playlists && res.playlists.length) {
          list = res.playlists.map(mapPl).filter(p => p.id && p.name);
        }
      } catch (e) { /* 回落官方推荐 */ }
    }
    if (!list.length) {
      try { list = (await personalizedPlaylists(limit)).filter(p => p.id && !String(p.id).startsWith('demo-')); }
      catch (e) { /* 放弃 */ }
    }
    if (list.length) treasureCache.set(key, { at: Date.now(), list });
    return list;
  }

  /** 歌单详情（歌曲列表）：platform 为 tx / kg 时走内置多平台抓取 */
  async function playlistDetail(id, platform) {
    if (platform === 'tx' || platform === 'kg') {
      try {
        const d = await window.melody.playlistDetail(id, platform);
        if (d && Array.isArray(d.songs) && d.songs.length) {
          return {
            name: d.name || '歌单',
            cover: d.cover || '',
            description: d.description || '',
            songs: d.songs.map(normalizeForeignSong).filter(Boolean)
          };
        }
      } catch (e) { /* 忽略，交给上层提示 */ }
      return { name: '', cover: '', description: '', songs: [] };
    }
    if (String(id).startsWith('demo-')) {
      const pl = DemoLibrary.getPlaylists().find(p => p.id === id);
      return { name: pl ? pl.name : '演示歌单', cover: pl ? pl.cover : '', description: pl ? pl.description : '', songs: DemoLibrary.getPlaylistSongs(id) };
    }
    try {
      const res = await call('/playlist/detail', { id });
      if (res.code === 200 && res.playlist) {
        const pl = res.playlist;
        return {
          name: pl.name, cover: pl.coverImgUrl, description: pl.description,
          songs: (pl.tracks || []).map(normalizeSong)
        };
      }
    } catch (e) { /* 回落 */ }
    return { name: '歌单', songs: [] };
  }

  /** 通过 LX 音源（K×H测试）获取播放链接 */
  /** 歌名/歌手归一化（用于智能匹配） */
  function normStr(s) {
    return String(s || '').toLowerCase().replace(/[\s（()）【】\[\]-—_·'.!！?？]/g, '');
  }

  /** 智能适配缓存：src|title|artist -> 匹配到的洛雪歌曲（含原始 musicInfo） */
  const songMatchCache = new Map();

  /** 播放链接缓存：同一首歌再次播放/换视图重播时无需重新请求（上限 100，超出淘汰最早） */
  const urlCache = new Map();

  /** 给任意 Promise 加超时，防止音源卡死导致换歌长时间无响应 */
  function withTimeout(promise, ms) {
    return Promise.race([
      promise,
      new Promise(resolve => setTimeout(() => resolve(null), ms))
    ]);
  }

  /** 生成链接缓存的 key */
  function urlCacheKey(song, type) {
    return [song.source || 'wy', song.id, song.title, song.artist, type].join('|');
  }

  /** 失效某首歌的缓存链接（播放器检测到链接失效时调用） */
  function invalidateSongUrl(song) {
    if (!song) return;
    const type = song.quality || '128k';
    urlCache.delete(urlCacheKey(song, type));
  }

  /**
   * 同平台智能匹配：榜单/最近播放等歌曲只有平台 ID、缺少洛雪 musicInfo（songmid/hash 等），
   * 直接请求音源会「没资源」。按 歌名+歌手 在同一平台搜索，找到同一首歌的真实 musicInfo。
   */
  /** 排除翻唱/现场/Remix 等非原唱版本（「女生版 / DJ版 / 钢琴版」这类括号变体也算） */
  function isCoverVersion(name) {
    const s = String(name || '');
    if (/翻唱|原唱|cover|live|现场|演唱会|音乐会|remix|混音|伴奏|instrumental|纯音乐|dj|版本|\bdemo\b|仿唱|模仿|片段|试听|清唱|加速|降速/i.test(s)) return true;
    return /[（(\[【][^)）\]】]{0,12}版[)）\]】]/.test(s);
  }

  /** 歌手名归一化：去掉括号里的英文名/别名，如「陈翔 (Sean Chen)」→「陈翔」 */
  function normArtist(name) {
    return normStr(String(name || '').replace(/[（(\[【][^)）\]】]*[)）\]】]/g, ''));
  }
  function splitArtists(str) {
    return String(str || '').split(/[、&/,;；]/).map(normArtist).filter(Boolean);
  }

  /** 时长差容忍度：8~18 秒（兼容跨平台母带/前奏尾奏差异，同时能挡住 12s/30s/60s 试听片段与明显错版） */
  function durTolerance(expected) {
    return Math.max(8000, Math.min(18000, Math.round(expected * 0.08)));
  }

  /** 剥离影视/游戏/合作等非版本括号副标题，如「孤勇者 (《英雄联盟》主题曲)」→「孤勇者」 */
  function cleanBaseTitle(title) {
    let s = String(title || '').trim();
    // 若括号内不是翻唱/Live/DJ/伴奏等版本标记，而是影视OST/feat./主题曲等说明，则剥离用于跨平台对齐
    s = s.replace(/\s*[（(\[【]([^)）\]】]+)[)）\]】]/g, (full, inner) => {
      if (/翻唱|cover|live|现场|remix|混音|伴奏|instrumental|dj|清唱|加速|降速|demo|版/i.test(inner)) {
        return full;
      }
      return '';
    });
    return s.replace(/\s+/g, ' ').trim() || String(title || '').trim();
  }

  async function findMatchingLXSong(song, src) {
    const key = src + '|' + song.title + '|' + song.artist;
    if (songMatchCache.has(key)) return songMatchCache.get(key);
    let matched = null;
    try {
      const baseTitle = cleanBaseTitle(song.title);
      const primaryArtist = String(song.artist || '').split(/[、&/,;；]/)[0].trim();
      const query = (baseTitle + (primaryArtist ? ' ' + primaryArtist : '')).trim();
      // 用模块内归一化 search()（结果带 .lx 原始 musicInfo），而不是原始 lxSearch
      let songs = await search(query, 15, 1, src);
      if ((!songs || !songs.length) && baseTitle !== song.title) {
        songs = await search(song.title + ' ' + primaryArtist, 12, 1, src);
      }
      const tN = normStr(song.title);
      const tBase = normStr(baseTitle);
      const tArt = splitArtists(song.artist);
      const expectDur = normDurationMs(song.duration);
      // 目标本身是翻唱/Live 时不做「原曲过滤」，否则会一首也匹配不到
      const strictClean = !isCoverVersion(song.title) && !isCoverVersion(song.album);
      const candidates = [];
      for (const s of (songs || [])) {
        const sN = normStr(s.title);
        const sBase = normStr(cleanBaseTitle(s.title));
        // 允许完整歌名一致，或剥离影视/feat. 副标题后的主歌名一致
        const exactTitle = !!sN && sN === tN;
        const baseTitleHit = !!sBase && !!tBase && sBase === tBase;
        if (!exactTitle && !baseTitleHit) continue;
        const sArt = splitArtists(s.artist);
        const artistHit = !tArt.length || !sArt.length || sArt.some(a => tArt.some(b => a === b ||
          (a.length >= 2 && b.length >= 2 && (a.includes(b) || b.includes(a)) && Math.abs(a.length - b.length) <= 8)));
        if (!artistHit) continue;
        const cover = isCoverVersion(s.title) || isCoverVersion(s.album);
        if (strictClean && cover) continue;
        const sDur = normDurationMs(s.duration);
        // 时长对不上直接排除（能挡掉「118 秒现场片段」这类同名错版）
        if (expectDur && sDur && Math.abs(sDur - expectDur) > durTolerance(expectDur)) continue;
        const durDiff = (expectDur && sDur) ? Math.abs(sDur - expectDur) : 0;
        const titlePenalty = exactTitle ? 0 : 1;
        candidates.push({ s, penalty: (cover ? 2 : 0) + titlePenalty, durDiff });
      }
      candidates.sort((a, b) => (a.penalty - b.penalty) || (a.durDiff - b.durDiff));
      if (candidates.length) {
        matched = candidates[0].s;
        // 把惩罚标记带出去：跨平台兜底时干净版本优先采用
        matched._penalty = candidates[0].penalty;
      }
    } catch (e) { /* 匹配失败回落 null */ }
    if (matched && matched.lx) {
      // 只补封面/时长这类展示字段；不再回写 song.lx / songId / fileHash
      // —— 那是别的平台的标识，写回后会污染本平台请求，导致「换哪个接口都一样」
      if (!song.cover && matched.cover) song.cover = matched.cover;
      if (!normDurationMs(song.duration) && matched.duration) song.duration = normDurationMs(matched.duration);
      // 仅缓存有效匹配，避免偶发超时/限流把 null 永久锁死在会话缓存里
      songMatchCache.set(key, matched);
      if (songMatchCache.size > 300) songMatchCache.delete(songMatchCache.keys().next().value);
    } else {
      matched = null;
    }
    return matched;
  }

  function normPlayUrl(u) {
    if (typeof u !== 'string') return '';
    const s = u.trim();
    if (s.startsWith('http://') || s.startsWith('https://')) return s;
    if (s.startsWith('//')) return 'https:' + s;
    return '';
  }

  /** 用给定 musicInfo 请求一次播放链接
   * 返回 { ok:true, url } 或 { ok:false, outer:是否因网易外链校验失败 }（VIP 歌曲常 403/404；带超时保护） */
  async function requestUrlOnce(src, musicInfo, type) {
    try {
      const resp = await withTimeout(window.melody.lxCall('musicUrl', src, { musicInfo, type }), 4800);
      const url = normPlayUrl(resp && resp.result);
      if (url) {
        if (/music\.163\.com\/song\/media\/outer\/url/i.test(url) && window.melody.checkUrl) {
          const chk = await withTimeout(window.melody.checkUrl(url), 3200);
          if (!chk || !chk.ok) return { ok: false, outer: true };
        }
        return { ok: true, url };
      }
    } catch (e) { /* 失败回落 */ }
    // 高音质（320k/flac 等）无资源时自动降级试一次 128k（网易外链 404 已直接返回，避免无谓重试）
    if (type && type !== '128k') {
      try {
        const resp = await withTimeout(window.melody.lxCall('musicUrl', src, { musicInfo, type: '128k' }), 4200);
        const url = normPlayUrl(resp && resp.result);
        if (url) {
          if (/music\.163\.com\/song\/media\/outer\/url/i.test(url) && window.melody.checkUrl) {
            const chk = await withTimeout(window.melody.checkUrl(url), 3200);
            if (!chk || !chk.ok) return { ok: false, outer: true };
          }
          return { ok: true, url };
        }
      } catch (e) { /* 失败回落 */ }
    }
    return { ok: false, outer: false };
  }

  /** 网易外链兜底（与移动端同款通道）：music.163.com 的外链服务按歌曲 ID 302
   *  到网易 CDN 上「这首歌自己的文件」，其可播判定与 /song/url API 不同——
   *  一些 API 判为 VIP/无版权的歌，外链仍能给出完整原曲。
   *  拿到链接后仍要过 acceptUrl 时长校验，拿不到就静默回落。 */
  async function wyOuterFallback(song, src) {
    if (src !== 'wy' || !window.melody || !window.melody.checkUrl) return null;
    const songId = song.songId || song.id || song.songmid;
    if (!songId) return null;
    try {
      const outerUrl = 'https://music.163.com/song/media/outer/url?id=' + songId;
      const chk = await withTimeout(window.melody.checkUrl(outerUrl), 6000);
      if (!chk || !chk.ok || !chk.finalUrl) return null;
      // 外链重定向目标由网易按 ID 决定，身份本身可靠；时长校验兜住「试听片段/替换内容」
      if (await acceptUrl(chk.finalUrl, song)) return chk.finalUrl;
      logWarn(`网易外链兜底被时长校验拦下：${song.title} - ${song.artist}`);
    } catch (e) { /* 回落 */ }
    return null;
  }

  /* ---------- 原曲校验 ----------
   * 音源脚本内部把「按歌曲 ID 取流」和「按歌名+歌手搜索取第一条」两类通道放在一起竞速，
   * 后者经常先返回，于是搜到的是同名现场版 / 翻唱 / DJ 版（听起来「不是原曲」）。
   * 这里对拿到的链接做两道校验：链接里带本歌 ID 直接信任，否则实测音频时长与原曲比对。
   */
  function logWarn(msg) {
    try { if (typeof Logger !== 'undefined') Logger.warn('audio', msg); } catch (e) { /* 忽略 */ }
  }

  /** 音频实测时长缓存（ms），仅缓存有效正值 */
  const durationProbeCache = new Map();

  /** 用隐藏 audio 读 metadata 取真实时长（跨域也能读 duration，不需要 CORS） */
  function probeAudioDuration(url) {
    if (!url) return Promise.resolve(0);
    if (durationProbeCache.has(url)) return Promise.resolve(durationProbeCache.get(url));
    return new Promise(resolve => {
      const audio = document.createElement('audio');
      let done = false;
      const finish = v => {
        if (done) return;
        done = true;
        clearTimeout(timer);
        audio.removeEventListener('loadedmetadata', onMeta);
        audio.removeEventListener('error', onErr);
        try { audio.removeAttribute('src'); audio.load(); } catch (e) { /* 忽略 */ }
        if (v > 0) {
          durationProbeCache.set(url, v);
          if (durationProbeCache.size > 200) durationProbeCache.delete(durationProbeCache.keys().next().value);
        }
        resolve(v);
      };
      const onMeta = () => finish(isFinite(audio.duration) && audio.duration > 0 ? Math.round(audio.duration * 1000) : 0);
      const onErr = () => finish(0);
      const timer = setTimeout(() => finish(0), 2200);
      audio.preload = 'metadata';
      audio.addEventListener('loadedmetadata', onMeta, { once: true });
      audio.addEventListener('error', onErr, { once: true });
      audio.src = url;
    });
  }

  /** 链接里是否带着这首歌的平台 ID（QQ 的 C400<mid>.m4a、网易的 ?id=xxx 都会带） */
  function urlCarriesSongId(url, song) {
    const u = String(url || '');
    const ids = [song.songId, song.id, song.songmid, song.fileHash]
      .filter(Boolean).map(String).filter(s => s.length >= 4);
    if (!ids.length) return false;
    return ids.some(id => {
      // 长 ID（QQ mid / 酷狗 hash）在链接里出现即认定同一首
      if (id.length >= 6 && u.includes(id)) return true;
      // 短 ID（网易 8 位以内的数字 id）只认参数形式，避免和资源路径数字撞车
      const safe = id.replace(/[^\w]/g, '');
      if (!safe) return false;
      return new RegExp('[?&](?:id|ids|mid|songmid|hash|rid)=' + safe + '(?:[&.]|$)', 'i').test(u);
    });
  }

  /** 最近一次取流失败的原因：mismatch=只拿到同名错版 / none=完全没资源 */
  let lastFailReason = '';
  function getLastFailReason() { return lastFailReason; }

  /** 校验一条链接是不是「这首歌」；无法验证（时长未知 / 探测失败）时不拦截 */
  async function acceptUrl(url, song) {
    if (!url) return false;
    const expected = normDurationMs(song.duration);
    if (!expected) return true;
    if (urlCarriesSongId(url, song)) return true;
    const actual = await probeAudioDuration(url);
    if (!actual) return true;
    if (Math.abs(actual - expected) <= durTolerance(expected)) return true;
    lastFailReason = 'mismatch';
    logWarn(`疑似错版（实测 ${(actual / 1000).toFixed(1)}s ≠ 原曲 ${(expected / 1000).toFixed(1)}s）：${song.title} - ${song.artist}`);
    return false;
  }

  async function getSongUrlViaLX(song, opts = {}) {
    if (!window.melody || !window.melody.lxCall) return null;
    const src = song.source || 'wy';
    const type = song.quality || '128k';
    const excludeUrl = opts.excludeUrl || '';
    const deadline = Date.now() + 16000;
    lastFailReason = '';

    // 补全 songmid / singer / rid 等字段，避免非搜索入口（榜单/歌单/最近播放）歌曲缺字段取流失败
    const buildInfo = (ms, platform) => {
      const m = ms || {};
      const p = platform || src;
      const rawId = m.songId || m.id;
      return {
        ...(m.lx || {}),
        id: rawId,
        songId: rawId,
        songmid: (m.lx && m.lx.songmid) || m.songmid || rawId,
        source: p,
        name: m.title,
        songName: m.title,
        singer: m.artist || '',
        artist: m.artist || '',
        album: m.album || ''
      };
    };

    // 1) 本平台按 ID 快速直取（单次 4.8s 超时，失败立刻切入流式跨平台竞速）
    if (!opts.skipPrimary) {
      const musicInfo = buildInfo(song);
      if (song.fileHash) musicInfo.hash = song.fileHash;
      if (song.songmid) musicInfo.songmid = song.songmid;
      const r = await requestUrlOnce(src, musicInfo, type);
      if (r.ok && r.url !== excludeUrl && await acceptUrl(r.url, song)) {
        return r.url;
      }
    }

    // 2) 流式跨平台竞速：各平台独立“匹配 → 立即取流 → 校验”，不再等最慢平台搜完才开始取流！
    //    把实测最快的 kw/kg 放前面，同时并发网易外链兜底，谁先返回合法链接立即秒播
    const targets = ['kw', 'kg', src, 'wy', 'tx', 'mg'].filter((v, i, a) => a.indexOf(v) === i);
    const budget = Math.max(5000, Math.min(10000, deadline - Date.now()));

    const firstValidUrl = await new Promise(resolve => {
      let settled = false;
      let remaining = targets.length + (src === 'wy' ? 1 : 0);
      const done = u => {
        if (!settled) {
          settled = true;
          clearTimeout(timer);
          resolve(u);
        }
      };
      const tickDone = () => {
        remaining--;
        if (remaining <= 0) done(null);
      };
      const timer = setTimeout(() => done(null), budget);

      // 网易外链并发兜底
      if (src === 'wy') {
        wyOuterFallback(song, src)
          .then(u => { if (!settled && u && u !== excludeUrl) done(u); })
          .catch(() => {})
          .finally(tickDone);
      }

      // 各平台流式流水线：搜到即刻取流，不被慢平台（如 tx 超时）拖累
      targets.forEach(t => {
        (async () => {
          const m = await withTimeout(findMatchingLXSong(song, t).catch(() => null), 3600);
          if (settled || !m) return;
          const info = buildInfo(m, t);
          if (m.fileHash) info.hash = m.fileHash;
          if (m.songmid) info.songmid = m.songmid;
          const x = await requestUrlOnce(t, info, type);
          if (!settled && x && x.ok && x.url && x.url !== excludeUrl && await acceptUrl(x.url, song)) {
            done(x.url);
          }
        })().catch(() => {}).finally(tickDone);
      });
    });

    if (firstValidUrl) return firstValidUrl;

    if (!lastFailReason) lastFailReason = 'none';
    logWarn(`所有平台均未取到原版音源：${song.title} - ${song.artist}`);
    return null;
  }

  /** 播放链接缓存有效期（15 分钟，避免音乐 CDN 签名链接过期后继续命中旧缓存） */
  const URL_CACHE_TTL = 15 * 60 * 1000;

  /** 获取歌曲播放 URL：只走洛雪音源，不用别的平台 ID 错误兜底（避免播成翻唱）；带链接缓存 */
  async function getSongUrl(id, song, opts = {}) {
    lastFailReason = '';
    const demo = DemoLibrary.getById(id);
    if (demo) return demo.url;
    if (!song) return null;
    const key = urlCacheKey(song, song.quality || '128k');
    if (!opts.forceFresh) {
      const cached = urlCache.get(key);
      if (cached && Date.now() - cached.at < URL_CACHE_TTL && cached.url !== opts.excludeUrl) return cached.url;
      if (cached) urlCache.delete(key);
    } else {
      urlCache.delete(key);
    }
    const url = await getSongUrlViaLX(song, opts);
    if (url) {
      urlCache.set(key, { url, at: Date.now() });
      if (urlCache.size > 100) urlCache.delete(urlCache.keys().next().value);
    }
    return url;
  }

  /** 批量获取播放 URL */
  async function getSongUrls(ids) {
    const res = await call('/song/url/v1', { id: ids.join(','), level: 'standard' });
    if (res.code === 200 && res.data) {
      const map = {};
      res.data.forEach(d => { map[d.id] = d.url; });
      return map;
    }
    return {};
  }

  /** 歌词：按歌曲所属平台获取（洛雪内置歌词模块），失败再回落网易官方接口 */
  async function getLyric(id, song) {
    if (String(id).startsWith('demo-')) return '';
    if (song && window.melody && window.melody.lxLyric) {
      try {
        const res = await window.melody.lxLyric(song);
        if (res && res.lyric) return res.lyric;
      } catch (e) { /* 回落 */ }
    }
    try {
      const res = await call('/lyric', { id });
      if (res.code === 200) return res.lrc && res.lrc.lyric || '';
    } catch (e) { /* 回落 */ }
    return '';
  }

  /** 封面补全：搜索结果无封面时跨平台补齐；song.force=true 时强制重取准确封面。
   *  内存缓存：同一首（歌名+歌手）在一次会话内只请求一次，列表多行重复出现时零开销 */
  const coverCache = new Map();
  const coverInflight = new Map(); // 防并发重复请求
  async function getCover(song) {
    const fallback = (song && song.cover) || '';
    if (!song || !window.melody || !window.melody.lxCover) return fallback;
    const key = String(song.title || '') + '|' + String(song.artist || '');
    if (!song.force && coverCache.has(key)) return coverCache.get(key) || fallback;
    if (coverInflight.has(key)) return coverInflight.get(key);
    const p = (async () => {
      try {
        const res = await window.melody.lxCover(song);
        const url = res && res.cover || fallback;
        coverCache.set(key, url);
        return url;
      } catch (e) { return fallback; }
      finally { coverInflight.delete(key); }
    })();
    coverInflight.set(key, p);
    return p;
  }

  /* ---------- 网易云歌曲定位（评论/分享共用） ---------- */
  const wyIdCache = new Map();
  const wyAliasCache = new Map();
  /** 歌手别名（网易云搜索结果里歌手常用英文名，如 Jay = 周杰伦），按歌手 id 缓存 */
  async function getWyArtistAliases(aid) {
    if (!aid) return [];
    if (wyAliasCache.has(aid)) return wyAliasCache.get(aid);
    let aliases = [];
    try {
      const res = await call('/artist/detail', { id: Number(aid) });
      const a = res && res.data && res.data.artist;
      if (a) aliases = (a.alias || []).concat([a.name || '']).filter(Boolean);
    } catch (e) { /* 忽略 */ }
    wyAliasCache.set(aid, aliases);
    return aliases;
  }

  /** 在网易云找到这首歌的候选 ID 列表（最多 3 个）：本就是网易云歌直接用；
   *  否则走网易云官方搜索接口（LX 音源的 wy 平台搜索部分脚本不可用），
   *  匹配规则：歌名完全一致 + 无翻唱词 + 歌手名/别名命中 */
  async function findWySongCandidates(song) {
    if (!song) return [];
    const key = String(song.title || '') + '|' + String(song.artist || '');
    if (wyIdCache.has(key)) return wyIdCache.get(key);
    let ids = [];
    try {
      if (String(song.source || '') === 'wy' && /^\d+$/.test(String(song.id))) {
        ids = [String(song.id)];
      } else {
        const res = await call('/search', { keywords: song.title + ' ' + (song.artist || ''), limit: 12, type: 1 });
        if (res.code === 200 && res.result && Array.isArray(res.result.songs)) {
          const tN = normStr(song.title);
          const artists = String(song.artist || '').split(/[,、/&]/).map(normStr).filter(Boolean);
          const matched = [];
          for (const s of res.result.songs) {
            const sN = normStr(s.name);
            if (!sN || sN !== tN) continue; // 歌名必须完全一致，避免同名的现场/翻唱版本
            const albumName = (s.al && s.al.name) || (s.album && (typeof s.album === 'string' ? s.album : s.album.name)) || '';
            if (isCoverVersion(s.name) || isCoverVersion(albumName)) continue;
            const ars = s.ar || s.artists || [];
            const sArtNames = ars.map(a => normStr(a && a.name)).filter(Boolean);
            let hit = !artists.length || sArtNames.some(a => artists.some(b => a.includes(b) || b.includes(a)));
            if (!hit && artists.length) {
              // 歌手名直接对不上时，尝试歌手别名（英文艺名 ↔ 中文名）
              for (const ar of ars.slice(0, 3)) {
                const aliases = await getWyArtistAliases(ar && ar.id);
                if (aliases.some(al => {
                  const n = normStr(al);
                  return n && artists.some(b => n.includes(b) || b.includes(n));
                })) { hit = true; break; }
              }
            }
            if (!hit) continue;
            matched.push(String(s.id));
            if (matched.length >= 3) break;
          }
          ids = matched;
        }
      }
    } catch (e) { /* 定位失败 */ }
    if (ids.length) wyIdCache.set(key, ids);
    return ids;
  }

  /** 兼容旧调用：返回最佳候选 ID */
  async function findWySongId(song) {
    const ids = await findWySongCandidates(song);
    return ids.length ? ids[0] : null;
  }

  /** 网易云歌曲评论：支持排序（hot=热门 / new=最新）与分页；
   *  返回 { found, hot, comments, total, hasMore, nextCursor }
   *  兼容旧签名 getComments(song, limit) */
  async function getComments(song, opts = {}) {
    const o = typeof opts === 'number' ? { limit: opts } : (opts || {});
    const limit = o.limit || 20;
    const pageNo = o.pageNo || 1;
    const sort = o.sort === 'new' ? 'new' : 'hot';
    const cursor = o.cursor || 0;
    // 候选版本并行探测评论线程，选最活跃的（避免定位到云盘翻唱等小线程导致评论寥寥无几）
    const candidates = await findWySongCandidates(song);
    if (!candidates.length) return { found: false, hot: [], comments: [], total: 0, hasMore: false };
    let id = candidates[0];
    if (candidates.length > 1) {
      const probe = await Promise.all(candidates.map(async (cid) => {
        try {
          const res = await call('/comment/new', { id: cid, type: 0, pageNo: 1, pageSize: 1, sortType: 2, timestamp: Date.now() });
          return { id: cid, total: (res.data && res.data.totalCount) || 0 };
        } catch (e) { return { id: cid, total: 0 }; }
      }));
      probe.sort((a, b) => b.total - a.total);
      if (probe[0].total > 0) id = probe[0].id;
    }
    const mapC = c => ({
      user: (c.user && c.user.nickname) || '匿名',
      avatar: (c.user && c.user.avatarUrl) || '',
      content: c.content || '',
      liked: c.likedCount || 0,
      time: c.time ? new Date(c.time).toLocaleDateString('zh-CN') : '',
      _t: c.time || 0   // 「最新」排序翻页需要的游标
    });
    // 新接口：支持排序 + 翻页（sortType 2=热门 3=时间；时间排序翻页用 cursor）
    try {
      const params = { id, type: 0, pageNo, pageSize: limit, sortType: sort === 'new' ? 3 : 2, timestamp: Date.now() };
      if (sort === 'new' && cursor) params.cursor = cursor;
      const res = await call('/comment/new', params);
      if (res.code === 200 && res.data) {
        const d = res.data;
        const list = (d.comments || []).map(mapC);
        const hot = (sort === 'hot' && pageNo === 1 && d.hotComments ? d.hotComments : []).map(mapC);
        return {
          found: true,
          hot,
          comments: list,
          total: d.totalCount || 0,
          hasMore: !!d.hasMore && list.length > 0,
          nextCursor: list.length ? list[list.length - 1]._t : cursor
        };
      }
    } catch (e) { /* 回落旧接口 */ }
    // 旧接口兜底（无翻页，一次性返回）
    try {
      const res = await call('/comment/music', { id, limit, offset: Math.max(0, (pageNo - 1) * limit), timestamp: Date.now() });
      if (res.code === 200) {
        return {
          found: true,
          hot: (pageNo === 1 && sort === 'hot' ? (res.hotComments || []) : []).map(mapC).slice(0, 10),
          comments: (res.comments || []).map(mapC),
          total: res.total || 0,
          hasMore: (res.comments || []).length >= limit,
          nextCursor: 0
        };
      }
    } catch (e) { /* 放弃 */ }
    return { found: false, hot: [], comments: [], total: 0, hasMore: false };
  }

  /** 分享文案：能定位到网易云就带链接，否则纯文字 */
  async function getShareText(song) {
    if (!song) return '';
    const id = await findWySongId(song);
    const line = `${song.title || ''} - ${song.artist || ''}`;
    if (id) return `🎵 正在听《${song.title}》 ${song.artist || ''}\n${'https://music.163.com/song?id=' + id}\n—— 来自 AX Music`;
    return `🎵 正在听《${line}》\n—— 来自 AX Music`;
  }

  /** 解析 LRC 歌词为数组 */
  function parseLyric(text) {
    if (!text) return [];
    // [offset:+ms] 全局时间偏移（正值歌词整体提前）
    let offset = 0;
    const om = text.match(/\[offset\s*:\s*([+-]?\d+)\s*\]/i);
    if (om) offset = parseInt(om[1]) / 1000;
    const lines = [];
    text.split('\n').forEach(rawLine => {
      // 剥离行内元信息标签（[offset:+500][ti:..][ar:..] 等），避免挡在时间标签前面
      const line = rawLine.replace(/\[(?:offset|ti|ar|al|by|au|length|ve|re|hash)\s*:[^\]]*\]/gi, '');
      // 一行可能有多个时间标签：[00:10.00][01:30.50]同一句歌词
      const times = [];
      let rest = line;
      let m;
      // 逐个剥离行首时间标签
      while ((m = rest.match(/^\s*\[(\d{1,2}):(\d{1,2})(?:\.(\d{1,3}))?\]/))) {
        const frac = m[3] ? (m[3].length < 3 ? m[3].padEnd(3, '0') : m[3]) : '000';
        times.push(parseInt(m[1]) * 60 + parseInt(m[2]) + parseInt(frac) / 1000);
        rest = rest.slice(m[0].length);
      }
      const txt = rest.trim();
      if (!times.length || !txt) return; // 跳过元信息行与纯时间空行
      times.forEach(t => lines.push({ time: Math.max(0, t - offset), text: txt }));
    });
    return lines.sort((a, b) => a.time - b.time);
  }

  /** 排行榜歌曲作为推荐候选池 */
  async function topSongs(limit = 50) {
    // 优先使用真实热歌榜（避免回落到演示假歌）
    try {
      const charts = await getCharts();
      if (charts.hot && charts.hot.length) return charts.hot.slice(0, limit);
    } catch (e) { /* 回落 */ }
    try {
      const res = await call('/top/list', { idx: 0 });
      if (res.code === 200 && res.playlist && res.playlist.tracks) {
        return res.playlist.tracks.slice(0, limit).map(normalizeSong);
      }
    } catch (e) { /* 回落 */ }
    return DemoLibrary.getAll().slice(0, limit);
  }

  /** 网易云热歌榜/新歌榜（真实热门歌曲） */
  async function getCharts() {
    if (window.melody && window.melody.lxCharts) {
      try {
        const res = await window.melody.lxCharts();
        return {
          hot: (res.hot || []).map(normalizeLXSongs).filter(Boolean),
          new: (res.new || []).map(normalizeLXSongs).filter(Boolean),
          updateTime: res.updateTime || '',
          error: res.error || ''
        };
      } catch (e) { /* 回落 */ }
    }
    // 回落：旧的网易接口
    try {
      const res = await call('/top/list', { idx: 26 });
      if (res.code === 200 && res.playlist && res.playlist.tracks) {
        const songs = res.playlist.tracks.slice(0, 100).map(normalizeSong);
        return { hot: songs, new: [], updateTime: '' };
      }
    } catch (e) { /* 回落 */ }
    return { hot: [], new: [], updateTime: '', error: '榜单获取失败' };
  }

  /** 获取多个歌单作为候选池（丰富多样性） */
  async function buildCandidatePool(playlistIds, limitPerList = 30) {
    const pool = [];
    for (const id of playlistIds) {
      try {
        const pl = await playlistDetail(id);
        pool.push(...pl.songs.slice(0, limitPerList));
      } catch (e) { /* 忽略失败 */ }
    }
    // 去重
    const seen = new Set();
    return pool.filter(s => { if (seen.has(s.id)) return false; seen.add(s.id); return true; });
  }

  /**
   * 当在线音源不可播放时，找一首风格相近的演示曲目替代
   * 保证播放器永远有声音，推荐流程不中断
   */
  function findDemoSubstitute(song) {
    if (!song) return DemoLibrary.getAll()[0];
    const tags = song.tags || [];
    const all = DemoLibrary.getAll();
    // 优先匹配标签重合度最高的
    let best = null, bestScore = -1;
    all.forEach(d => {
      const score = d.tags.filter(t => tags.includes(t)).length;
      if (score > bestScore) { bestScore = score; best = d; }
    });
    return best || all[0];
  }

  return {
    search, searchBuiltin, searchPlaylists, personalizedPlaylists, treasurePlaylists, fmtPlayCount, playlistDetail, qqUserPlaylists,
    searchArtists, locateArtistId, artistDetail, artistSongs, artistAlbums, albumDetail,
    getSongUrl, getSongUrlViaLX, getSongUrls, getLyric, getCover, fixCover, parseLyric, topSongs, getCharts,
    getComments, getShareText, findWySongId,
    buildCandidatePool, normalizeSong, inferTags, findDemoSubstitute,
    invalidateSongUrl, getLastFailReason
  };
})();
