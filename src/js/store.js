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

  function savePlaylist(name, songs) {
    if (!Array.isArray(data.playlists)) data.playlists = [];
    const pl = { id: Date.now(), name, songs, ts: Date.now() };
    data.playlists.push(pl);
    save();
    return pl;
  }

  function getPlaylists() {
    return Array.isArray(data.playlists) ? data.playlists.slice().reverse() : [];
  }

  function deletePlaylist(id) {
    if (!Array.isArray(data.playlists)) return;
    data.playlists = data.playlists.filter(p => String(p.id) !== String(id));
    save();
  }

  function getEvents() { return data.events; }
  function getSettings() { return data.settings; }
  function setSetting(k, v) { data.settings[k] = v; save(); }

  /* ---------- 上次播放会话（重启后恢复底部栏 / 播放列表 / 进度） ---------- */
  function saveSession(s) {
    data.lastSession = s;
    save();
  }

  function saveSessionSync(s) {
    data.lastSession = s;
    // 退出前的同步保存，避免异步 IPC 来不及落盘
    if (window.melody && window.melody.saveDataSync) {
      try { window.melody.saveDataSync(data); } catch (e) {}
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
    savePlaylist, getPlaylists, deletePlaylist, getEvents, getSettings, setSetting, getStats,
    saveSession, saveSessionSync, getSession,
    get data() { return data; }
  };
})();
