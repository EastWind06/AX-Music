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
      demo: !!song.demo, ts: Date.now()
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
        cover: e.cover, tags: e.tags || [], ts: e.ts
      });
    }
    return out;
  }

  function savePlaylist(name, songs) {
    const pl = { id: Date.now(), name, songs, ts: Date.now() };
    data.playlists.push(pl);
    save();
    return pl;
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
    savePlaylist, getEvents, getSettings, setSetting, getStats, clearAll,
    saveSession, saveSessionSync, getSession,
    get data() { return data; }
  };
})();
