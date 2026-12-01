/**
 * Store - 用户行为与音乐元数据存储
 * 负责：播放事件记录、收藏管理、统计画像数据
 * 所有数据通过 IPC 持久化到用户目录
 */
const Store = (() => {
  let data = { events: [], favorites: [], playlists: [], settings: {}, lastSession: null };
  const MAX_EVENTS = 3000;

  async function init() {
    if (window.melody) {
      data = await window.melody.getData();
    }
    return data;
  }

  async function save() {
    // 限制事件数量
    if (data.events.length > MAX_EVENTS) {
      data.events = data.events.slice(-MAX_EVENTS);
    }
    if (window.melody) await window.melody.saveData(data);
  }

  /**
   * 记录播放行为事件
   * @param {string} type - play | skip | complete | favorite | search
   * @param {object} song - 歌曲对象
   * @param {object} extra - 附加数据
   */
  function recordEvent(type, song, extra = {}) {
    const event = {
      type,
      id: song ? song.id : null,
      title: song ? song.title : '',
      artist: song ? (Array.isArray(song.artists) ? song.artists.join(',') : song.artist) : '',
      album: song ? (song.album || '') : '',
      cover: song ? (song.cover || '') : '',
      tags: song ? (song.tags || []) : [],
      ts: Date.now(),
      ...extra
    };
    data.events.push(event);
    save(); // 异步保存
    return event;
  }

  function isFavorite(id) {
    return data.favorites.some(f => String(f.id) === String(id));
  }

  function toggleFavorite(song) {
    const idx = data.favorites.findIndex(f => String(f.id) === String(String(song.id)));
    if (idx >= 0) {
      data.favorites.splice(idx, 1);
      recordEvent('unfavorite', song);
      save();
      return false;
    } else {
      data.favorites.push({
        id: song.id, title: song.title,
        artist: Array.isArray(song.artists) ? song.artists.join(',') : song.artist,
        cover: song.cover, tags: song.tags || [], ts: Date.now()
      });
      recordEvent('favorite', song);
      save();
      return true;
    }
  }

  function getFavorites() { return data.favorites.slice().reverse(); }

  /* ---------- 我的歌单：先建空歌单，之后逐首手动加歌 ---------- */
  function _playlists() {
    if (!Array.isArray(data.playlists)) data.playlists = [];
    return data.playlists;
  }
  function _findPlaylist(id) {
    return _playlists().find(p => String(p.id) === String(id)) || null;
  }
  // 只保留播放/展示需要的字段，避免把整份音源原始对象写进磁盘
  function _slimSong(song) {
    if (!song) return null;
    const out = {
      id: song.id, title: song.title, artist: song.artist, album: song.album || '',
      cover: song.cover || '', duration: song.duration || 0,
      source: song.source || 'wy', songId: song.songId || song.id,
      fileHash: song.fileHash || '', qualities: song.qualities || []
    };
    // 洛雪原始 musicInfo 是取播放链接的关键，保留
    if (song.lx) out.lx = song.lx;
    if (song.raw) out.raw = song.raw;
    return out;
  }
  function _songKey(s) {
    return String(s && s.source || '') + '|' + String(s && (s.songId || s.id) || '');
  }

  function createPlaylist(name) {
    const pl = { id: 'pl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7), name, songs: [], ts: Date.now() };
    _playlists().push(pl);
    save();
    return pl;
  }

  function getPlaylists() {
    return _playlists().slice().reverse();
  }

  function getPlaylist(id) { return _findPlaylist(id); }

  function addSongToPlaylist(id, song) {
    const pl = _findPlaylist(id);
    if (!pl || !song) return { ok: false, reason: 'notfound' };
    if (!Array.isArray(pl.songs)) pl.songs = [];
    const k = _songKey(song);
    if (pl.songs.some(s => _songKey(s) === k)) return { ok: false, reason: 'duplicate', count: pl.songs.length };
    pl.songs.push(_slimSong(song));
    save();
    return { ok: true, count: pl.songs.length };
  }

  function removeSongFromPlaylist(id, songId) {
    const pl = _findPlaylist(id);
    if (!pl || !Array.isArray(pl.songs)) return false;
    const before = pl.songs.length;
    pl.songs = pl.songs.filter(s => String(s.songId || s.id) !== String(songId));
    if (pl.songs.length === before) return false;
    save();
    return true;
  }

  function renamePlaylist(id, name) {
    const pl = _findPlaylist(id);
    if (!pl) return false;
    pl.name = String(name || '').slice(0, 40) || pl.name;
    save();
    return true;
  }

  function deletePlaylist(id) {
    data.playlists = _playlists().filter(p => String(p.id) !== String(id));
    save();
  }

  // 旧接口保留兼容（若历史代码仍调用）：把整份队列建成歌单
  function savePlaylist(name, songs) {
    const pl = createPlaylist(name);
    (Array.isArray(songs) ? songs : []).forEach(s => addSongToPlaylist(pl.id, s));
    return pl;
  }

  function getEvents() { return data.events; }
  function getSettings() { return data.settings; }
  function setSetting(k, v) { data.settings[k] = v; save(); }

  /* ---------- 不感兴趣：负反馈，推荐时减少同类风格/歌手 ---------- */
  function _dislikes() {
    if (!Array.isArray(data.dislikes)) data.dislikes = [];
    return data.dislikes;
  }
  function dislikeKey(s) {
    return String(s && s.source || '') + '|' + String(s && (s.songId || s.id) || '');
  }
  function addDislike(song) {
    if (!song) return false;
    const list = _dislikes();
    const k = dislikeKey(song);
    if (list.some(d => d.k === k)) return false;
    list.push({
      k, id: song.id, songId: song.songId || song.id, source: song.source || '',
      title: song.title || '', artist: song.artist || '',
      tags: song.tags || [], ts: Date.now()
    });
    if (list.length > 300) data.dislikes = list.slice(-300);
    save();
    return true;
  }
  function hasDislike(song) {
    if (!song) return false;
    const k = dislikeKey(song);
    return _dislikes().some(d => d.k === k);
  }
  function getDislikes() { return _dislikes().slice(); }

  /* ---------- 上次播放会话（重启后恢复底部栏 / 播放列表 / 进度） ---------- */
  function saveSession(s) {
    data.lastSession = s;
    save();
  }

  function saveSessionSync(s) {
    data.lastSession = s;
    // 退出前的同步保存，避免异步 IPC 来不及落盘
    if (window.melody && window.melody.saveDataSync) {
      try { window.melody.saveDataSync(data); } catch (e) { if (window.Logger) Logger.warn('store', '同步保存数据失败', e); }
    }
  }

  function getSession() { return data.lastSession || null; }

  function getStats() {
    const events = data.events;
    const plays = events.filter(e => e.type === 'play').length;
    const completes = events.filter(e => e.type === 'complete').length;
    const skips = events.filter(e => e.type === 'skip').length;
    const searches = events.filter(e => e.type === 'search').length;
    const uniqueArtists = new Set();
    const tagCount = {};
    events.forEach(e => {
      if (e.artist) e.artist.split(',').forEach(a => uniqueArtists.add(a.trim()));
      (e.tags || []).forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; });
    });
    const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 12);
    return { plays, completes, skips, searches, uniqueArtists: uniqueArtists.size, topTags, favorites: data.favorites.length };
  }

  return {
    init, save, recordEvent, isFavorite, toggleFavorite, getFavorites,
    savePlaylist, getPlaylists, getPlaylist, createPlaylist, addSongToPlaylist,
    removeSongFromPlaylist, renamePlaylist, deletePlaylist,
    getEvents, getSettings, setSetting, getStats, addDislike, hasDislike, getDislikes,
    saveSession, saveSessionSync, getSession,
    get data() { return data; }
  };
})();
