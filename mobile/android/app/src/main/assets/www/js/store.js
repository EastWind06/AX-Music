/**
 * Store - 移动端本地持久化
 * 由桌面版 IPC 存储移植为 localStorage / IndexedDB 友好的纯前端实现。
 * 数据结构与桌面版保持一致（events / favorites / playlists / settings）。
 */
const Store = (() => {
  const KEY = 'ax_mobile_data_v1';
  const MAX_EVENTS = 1200;
  let data = { events: [], favorites: [], playlists: [], settings: {}, lastSession: null };

  function init() {
    try {
      const raw = localStorage.getItem(KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        data = {
          events: Array.isArray(parsed.events) ? parsed.events : [],
          favorites: Array.isArray(parsed.favorites) ? parsed.favorites : [],
          playlists: Array.isArray(parsed.playlists) ? parsed.playlists : [],
          settings: parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {},
          lastSession: parsed.lastSession && typeof parsed.lastSession === 'object' ? parsed.lastSession : null
        };
      }
    } catch (e) {
      console.warn('[Store] 读取本地数据失败，使用空数据', e);
    }
    return Promise.resolve(data);
  }

  function save() {
    if (data.events.length > MAX_EVENTS) data.events = data.events.slice(-MAX_EVENTS);
    try {
      localStorage.setItem(KEY, JSON.stringify(data));
    } catch (e) {
      console.warn('[Store] 本地空间不足，裁剪历史后重试', e);
      data.events = data.events.slice(-300);
      try { localStorage.setItem(KEY, JSON.stringify(data)); } catch (_) {}
    }
  }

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
    // 播放事件额外保留解析直链必需的字段，否则重开后「最近播放」会把在线歌当离线演示曲
    if (type === 'play' && song) {
      event.online = !!song.online;
      event.demo = !!song.demo;
      event.source = song.source || '';
      event.sourceName = song.sourceName || '';
      event.duration = song.duration || 0;
      event.localAudio = song.localAudio || '';
      if (song.lx) event.lx = song.lx;
    }
    data.events.push(event);
    save();
    return event;
  }

  function isFavorite(id) { return data.favorites.some(f => String(f.id) === String(id)); }

  function toggleFavorite(song) {
    const idx = data.favorites.findIndex(f => String(f.id) === String(song.id));
    if (idx >= 0) {
      data.favorites.splice(idx, 1);
      recordEvent('unfavorite', song);
      save();
      return false;
    }
    data.favorites.push({
      id: song.id, title: song.title,
      artist: Array.isArray(song.artists) ? song.artists.join(',') : song.artist,
      album: song.album || '', cover: song.cover || '',
      tags: song.tags || [], duration: song.duration || 0,
      online: !!song.online, demo: !!song.demo,
      source: song.source || '', sourceName: song.sourceName || '',
      qualities: song.qualities || [], localAudio: song.localAudio || '',
      ...(song.lx ? { lx: song.lx } : {}),
      ts: Date.now()
    });
    recordEvent('favorite', song);
    save();
    return true;
  }

  function getFavorites() { return data.favorites.slice().reverse(); }

  /** 最近播放：按 id 去重、倒序 */
  function getRecent(limit = 100) {
    const seen = new Set();
    const out = [];
    for (let i = data.events.length - 1; i >= 0 && out.length < limit; i--) {
      const e = data.events[i];
      if (e.type !== 'play' || !e.id || seen.has(String(e.id))) continue;
      seen.add(String(e.id));
      out.push({
        id: e.id, title: e.title, artist: e.artist, album: e.album,
        cover: e.cover, tags: e.tags || [], ts: e.ts,
        duration: e.duration || 0, online: !!e.online, demo: !!e.demo,
        source: e.source || '', sourceName: e.sourceName || '',
        localAudio: e.localAudio || '',
        ...(e.lx ? { lx: e.lx } : {})
      });
    }
    return out;
  }

  /* ---------- 我的歌单：先建空歌单，之后逐首手动加歌（与桌面版 v2.0.13 同构） ---------- */
  function _playlists() {
    if (!Array.isArray(data.playlists)) data.playlists = [];
    return data.playlists;
  }
  function _findPlaylist(id) {
    return _playlists().find(p => String(p.id) === String(id)) || null;
  }
  /** 只保留播放/展示必需字段，避免把整份音源原始对象写进本地存储 */
  function _slimSong(song) {
    if (!song) return null;
    const out = {
      id: song.id, title: song.title, artist: song.artist, album: song.album || '',
      cover: song.cover || '', duration: song.duration || 0,
      online: !!song.online, demo: !!song.demo,
      source: song.source || '', sourceName: song.sourceName || '',
      tags: song.tags || [], qualities: song.qualities || [],
      localAudio: song.localAudio || ''
    };
    // 洛雪 musicInfo 是解析播放直链的关键，必须保留
    if (song.lx) out.lx = song.lx;
    return out;
  }
  function _songKey(s) {
    return String((s && s.source) || '') + '|' + String((s && (s.id || (s.lx && s.lx.songmid))) || '');
  }

  function createPlaylist(name) {
    const pl = {
      id: 'pl_' + Date.now() + '_' + Math.random().toString(36).slice(2, 7),
      name: String(name || '').slice(0, 40) || '我的歌单',
      songs: [], ts: Date.now()
    };
    _playlists().push(pl);
    save();
    return pl;
  }

  function getPlaylists() { return _playlists().slice().reverse(); }

  function getPlaylist(id) { return _findPlaylist(id); }

  function addSongToPlaylist(id, song) {
    const pl = _findPlaylist(id);
    if (!pl || !song) return { ok: false, reason: 'notfound' };
    if (!Array.isArray(pl.songs)) pl.songs = [];
    const k = _songKey(song);
    if (pl.songs.some(s => _songKey(s) === k)) {
      return { ok: false, reason: 'duplicate', count: pl.songs.length };
    }
    pl.songs.push(_slimSong(song));
    save();
    return { ok: true, count: pl.songs.length };
  }

  function removeSongFromPlaylist(id, songId) {
    const pl = _findPlaylist(id);
    if (!pl || !Array.isArray(pl.songs)) return false;
    const before = pl.songs.length;
    pl.songs = pl.songs.filter(s => String(s.id || (s.lx && s.lx.songmid)) !== String(songId));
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

  /** 兼容旧调用：一次性建歌单并塞入一批歌 */
  function savePlaylist(name, songs) {
    const pl = createPlaylist(name);
    (Array.isArray(songs) ? songs : []).forEach(s => addSongToPlaylist(pl.id, s));
    return _findPlaylist(pl.id) || pl;
  }

  function getEvents() { return data.events; }
  function getSettings() { return data.settings; }
  function setSetting(k, v) { data.settings[k] = v; save(); }

  /* ---------- 上次播放会话（重启后恢复队列 / 当前歌曲 / 进度） ---------- */
  function saveSession(s) {
    data.lastSession = s;
    save();
  }

  /** 同步落盘（页面隐藏/退出前调用，localStorage 本身即同步） */
  function saveSessionSync(s) {
    data.lastSession = s;
    save();
  }

  function getSession() { return data.lastSession || null; }

  function getStats() {
    const events = data.events;
    const plays = events.filter(e => e.type === 'play').length;
    const completes = events.filter(e => e.type === 'complete').length;
    const skips = events.filter(e => e.type === 'skip').length;
    const searches = events.filter(e => e.type === 'search').length;
    const artists = new Set();
    const tagCount = {};
    events.forEach(e => {
      if (e.artist) e.artist.split(',').forEach(a => artists.add(a.trim()));
      (e.tags || []).forEach(t => { tagCount[t] = (tagCount[t] || 0) + 1; });
    });
    const topTags = Object.entries(tagCount).sort((a, b) => b[1] - a[1]).slice(0, 12);
    return { plays, completes, skips, searches, uniqueArtists: artists.size, topTags, favorites: data.favorites.length };
  }

  function clearAll() {
    data = { events: [], favorites: [], playlists: [], settings: {}, lastSession: null };
    try { localStorage.removeItem(KEY); } catch (_) {}
  }

  return {
    init, save, recordEvent, isFavorite, toggleFavorite, getFavorites, getRecent,
    savePlaylist, createPlaylist, getPlaylists, getPlaylist, addSongToPlaylist,
    removeSongFromPlaylist, renamePlaylist, deletePlaylist,
    getEvents, getSettings, setSetting, getStats, clearAll,
    saveSession, saveSessionSync, getSession,
    get data() { return data; }
  };
})();
