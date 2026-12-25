/**
 * MusicAPI - 移动端数据接入层
 *
 * 桌面版依赖 Electron 主进程 + LX 音源沙箱，无法在手机浏览器运行。
 * 本层做等价移植，采用「三级数据策略」：
 *   1. 内置曲库（16 首带标签的演示曲 + 本地离线音频）→ 断网也能完整播放
 *   2. 可选在线 API（兼容 NeteaseCloudMusicApi 的服务地址，用户自行配置）
 *   3. 加载失败自动回落本地离线音轨
 * 保留桌面版 MusicAPI 的对外契约：getSongUrl / invalidateSongUrl / search / lyric / cover 等。
 */
const MusicAPI = (() => {
  const urlCache = new Map();
  const CACHE_MAX = 120;
  const OFFLINE_BASE = 'audio/offline-';
  const TIMEOUT = 5000;

  /* ---------------------------------------------------------- 曲库加工 */
  // 为演示曲补充热度、上架时间与歌词文案，支撑榜单 / 新歌 / 歌词页
  const LYRICS = {
    '流行': ['清晨的光落在窗台', '把昨夜的梦轻轻收起来', '街角的风还没有醒来', '我已经准备好去爱',
      '跟着节拍慢慢走', '不问明天会在哪一站停留', '把心跳调成同一频率', '这一刻就足够',
      '啦啦啦 让旋律带着我飞', '越过人群越过所有疲惫', '如果世界忽然安静', '还有这首歌陪我',
      '啦 啦 啦', '（间奏）'],
    '民谣': ['走过一条没有名字的街', '路灯把影子拉得很长', '你说远方其实并不远', '只是我们走得太匆忙',
      '一把吉他一杯温热的茶', '旧时光在弦上轻轻晃', '把故事唱给风听', '风会替我收藏',
      '嗯 嗯 嗯', '慢一点 再慢一点', '等月亮爬上屋檐', '等心事慢慢沉淀',
      '啦 啦 啦', '（尾奏）'],
    '电子': ['灯光亮起 信号接通', '低频推着心跳往前冲', '把犹豫留在上一秒', '这一拍只属于星空',
      '加速 再加速', '让身体替我做决定', '霓虹在视网膜上跳舞', '整座城市跟着共鸣',
      'Drop 落下 别停下', '一遍一遍一遍', '把夜色调到最亮', '直到天明',
      '啦 啦 啦', '（Outro）'],
    '古风': ['烟雨漫过青石巷', '油纸伞下半盏微凉', '一笔朱砂落宣上', '写不尽旧时模样',
      '檐下风铃轻响', '像谁在隔岸吟唱', '一程山水一程月', '人间忽而已秋凉',
      '啊 啊', '且把浮名换浅唱', '待雪落满庭前', '再与君细说寻常',
      '啦 啦 啦', '（终章）'],
    '摇滚': ['把音量拧到最大', '让沉默裂开一道光', '不必谁给我答案', '我自己就是方向',
      '鼓点砸碎犹豫', '吉他烧穿夜的边框', '再用力一点 再疯一点', '趁热血还没有凉',
      'Woah  Woah', '一起唱到声嘶力竭', '就算明天世界重来', '今晚我们不退让',
      '啦 啦 啦', '（吉他 Solo）'],
    '轻音乐': ['让呼吸慢下来', '听一段没有词的告白', '云在窗边停了很久', '时间也舍不得走',
      '钢琴键上落着光', '像水面被风轻轻推开', '不必想起谁', '也不必忘记谁',
      '嗯 嗯 嗯', '此刻刚好', '让旋律自己生长', '直到暮色漫过窗台',
      '啦 啦 啦', '（渐弱）']
  };

  function lyricFor(song) {
    const key = (song.tags || []).find(t => LYRICS[t]) || '流行';
    const lines = LYRICS[key];
    const dur = (song.duration || 360000) / 1000;
    // 从 0 秒起就有歌词行，播放开始即可高亮跟随（避免出现「无高亮」的空档）
    const start = 0;
    const span = Math.max(20, dur - 10);
    return lines.map((text, i) => ({
      time: +(start + span * (i / lines.length)).toFixed(2),
      text
    }));
  }

  // 统一生成「歌名前两字」的渐变封面，比原桌面版的符号封面更像专辑、也更易识别
  function songCover(title, i) {
    const PAIRS = [
      ['#f6a365', '#f8734c'], ['#7fb2f0', '#8b7bea'], ['#57c9a8', '#2fa37c'],
      ['#f08fb0', '#c96bb0'], ['#f3c46b', '#e88b52'], ['#6f9ee8', '#4a6fc4'],
      ['#e9877a', '#c85f5f'], ['#8fc7d8', '#5a9fb8']
    ];
    const [a, b] = PAIRS[i % PAIRS.length];
    const text = String(title || 'AX').slice(0, 2).replace(/[<>&"']/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="228" cy="72" r="96" fill="rgba(255,255,255,.11)"/><circle cx="60" cy="252" r="70" fill="rgba(255,255,255,.08)"/><text x="150" y="170" font-size="76" font-weight="700" text-anchor="middle" fill="rgba(255,255,255,.94)" font-family="sans-serif">${text}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }

  const SONGS = DemoLibrary.getAll().map((s, i) => ({
    ...s,
    cover: songCover(s.title, i),
    hot: [96, 88, 92, 74, 85, 90, 78, 82, 95, 87, 70, 80, 76, 84, 91, 72][i],
    date: `2026-${String(11 - (i % 4)).padStart(2, '0')}-${String(3 + i).padStart(2, '0')}`,
    localAudio: OFFLINE_BASE + ((i % 6) + 1) + '.wav',
    lyric: null
  }));
  SONGS.forEach(s => { s.lyric = lyricFor(s); });
  const byId = new Map(SONGS.map(s => [String(s.id), s]));

  /* ---------------------------------------------------------- 本地后台（在线能力） */
  // 启动服务.bat 会启动 node server.js：复用桌面版洛雪模块提供
  // 多平台搜索 / 联想 / 歌词 / 封面 / 榜单 / 播放链接。未启动时自动回落离线曲库。
  // 与桌面版搜索页 6 个音源标签完全一致（洛雪别名）
  const SOURCE_NAMES = { all: '聚合大会', online: '聚合大会', wy: '小芸音乐', kg: '小枸音乐', tx: '小秋音乐', kw: '小蜗音乐', mg: '小蜜音乐' };
  // 桌面版搜索标签顺序与默认项
  const SEARCH_SOURCES = [
    ['kw', '小蜗音乐'], ['kg', '小枸音乐'], ['tx', '小秋音乐'],
    ['wy', '小芸音乐'], ['mg', '小蜜音乐'], ['all', '聚合大会']
  ];
  let backendInfo = null;
  let backendProbe = null;

  // ===== 电脑端服务地址 =====
  // APK：WebView 加载本地 assets 页面，通过 AXBridge 读写用户配置的服务地址（如 http://192.168.x.x:8080）
  // 浏览器/PWA：页面本身由服务托管，同源直连，API_BASE 为空
  const APP_BRIDGE = (typeof window !== 'undefined' && window.AXBridge) ? window.AXBridge : null;
  let API_BASE = APP_BRIDGE ? (APP_BRIDGE.getUrl() || '').trim().replace(/\/+$/, '') : '';

  function isApp() { return !!APP_BRIDGE; }
  function getApiBase() { return API_BASE; }
  function setApiBase(u) { API_BASE = String(u || '').trim().replace(/\/+$/, ''); }
  function getBackendInfo() { return backendInfo; }

  // ===== 单机模式 =====
  // APK 内 WebView 注入了 window.AXNet.http（Java 桥）时，内嵌引擎接管全部在线能力，
  // 无需电脑端服务。浏览器/PWA 无 AXNet.http，仍走后端（同源 fetch）。
  function isStandalone() {
    return typeof window !== 'undefined' && !!window.AXEngine &&
      typeof window.AXNet === 'object' && typeof window.AXNet.http === 'function';
  }

  async function engineGet(path, params = {}) {
    const E = window.AXEngine;
    try {
      switch (path) {
        case '/api/search': return await E.search(params.keyword || '', params.source || 'all', Math.min(60, parseInt(params.limit, 10) || 40));
        case '/api/suggest': return await E.suggest(params.keyword || '');
        case '/api/charts': return await E.charts();
        case '/api/treasure': return await E.treasurePlaylists(parseInt(params.limit, 10) || 8, parseInt(params.offset, 10) || 0);
        case '/api/playlist': return await E.playlistDetail(params.id, params.platform || 'wy');
        case '/api/playlist/search': return await E.searchPlaylists(params.keyword || '', params.platform || 'wy', parseInt(params.limit, 10) || 20);
        case '/api/sources': return E.getSources();
        case '/api/source/logs': return E.getSourceLogs();
        default: return null;
      }
    } catch (e) { return null; }
  }

  async function enginePost(path, body = {}) {
    const E = window.AXEngine;
    try {
      switch (path) {
        case '/api/musicurl': return await E.resolveMusicUrl(body);
        case '/api/lyric': return await E.lyric(body.song || body || {});
        case '/api/cover': return await E.cover(body.song || body || {});
        case '/api/comments': return await E.comments(body.song || body || {}, body);
        case '/api/source/import': return E.importSource(body.name, body.content);
        case '/api/source/switch': return E.switchSource(body.file);
        case '/api/source/delete': return E.deleteSource(body.file);
        case '/api/sources': return E.switchSource(body.file);
        case '/api/source/test': return await E.testMusicUrl(body.action, body.source, body.info);
        default: return null;
      }
    } catch (e) {
      return { error: (e && e.message) || '引擎错误' };
    }
  }

  async function probeBackend(force) {
    if (isStandalone()) {
      if (backendProbe && !force) return backendProbe;
      backendProbe = (async () => {
        try {
          await window.AXEngine.ready();
          // 单机模式一律视为已就绪：引擎 health 缺失也不影响 UI 状态
          backendInfo = (window.AXEngine.health && window.AXEngine.health()) ||
            { ok: true, backend: 'ax-engine', version: '1.1.3', platforms: ['wy', 'kg', 'tx', 'kw', 'mg'] };
        } catch (e) {
          backendInfo = { ok: true, backend: 'ax-engine', version: '1.1.3', platforms: ['wy', 'kg', 'tx', 'kw', 'mg'] };
        }
        return backendInfo;
      })();
      return backendProbe;
    }
    if (backendProbe && !force) return backendProbe;
    backendProbe = (async () => {
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 3500);
      try {
        const res = await fetch(API_BASE + '/api/health', { signal: ctrl.signal });
        const j = res.ok ? await res.json() : null;
        backendInfo = (j && j.ok !== false && j.backend) ? j : null;
      } catch (e) {
        backendInfo = null;
      } finally {
        clearTimeout(t);
      }
      return backendInfo;
    })();
    return backendProbe;
  }

  function hasBackend() { return !!backendInfo; }

  async function apiGet(path, params = {}, timeout = 20000) {
    if (isStandalone()) return engineGet(path, params);
    const u = API_BASE ? new URL(API_BASE + path) : new URL(path, location.href);
    Object.entries(params).forEach(([k, v]) => u.searchParams.set(k, v));
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(u.toString(), { signal: ctrl.signal });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  async function apiPost(path, body, timeout = 25000) {
    if (isStandalone()) return enginePost(path, body);
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), timeout);
    try {
      const res = await fetch(API_BASE + path, {
        method: 'POST', signal: ctrl.signal,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(body)
      });
      if (!res.ok) return null;
      return await res.json();
    } catch (e) {
      return null;
    } finally {
      clearTimeout(t);
    }
  }

  /** "4:31" → 毫秒 */
  function parseInterval(text) {
    const m = String(text || '').match(/^(\d+):(\d{1,2})$/);
    if (!m) return 0;
    return (+m[1]) * 60000 + (+m[2]) * 1000;
  }

  /** 后台统一歌曲对象 → 移动端歌曲对象 */
  function mapLxSong(s) {
    if (!s || !s.name || !s.songmid) return null;
    const clean = t => String(t || '').replace(/&nbsp;?/g, ' ').replace(/<[^>]*>/g, '').trim();
    const title = clean(s.name);
    const seed = String(s.songmid).split('').reduce((a, c) => a + c.charCodeAt(0), 0);
    const src = s.source || 'wy';
    return {
      id: 'on-' + src + '-' + s.songmid,
      title: title || '未知歌曲',
      artist: clean(s.singer) || '未知歌手',
      album: clean(s.albumName) || '在线歌曲',
      duration: Number(s.duration) || parseInterval(s.interval) || 0,
      cover: (s.img && /^https?:/.test(s.img)) ? s.img : SongArt.gradient(title, '#e8604c'),
      online: true, demo: false,
      source: src, sourceName: SOURCE_NAMES[src] || '在线',
      tags: [SOURCE_NAMES[src] || '在线'],
      qualities: Array.isArray(s.qualities) ? s.qualities : [],
      lx: {
        songmid: String(s.songmid), songId: s.songId || '', hash: s.hash || '',
        albumId: s.albumId || '', albumAudioId: s.albumAudioId || '',
        strMediaMid: s.strMediaMid || '',
        name: title, singer: clean(s.singer), albumName: clean(s.albumName), source: src
      },
      localAudio: OFFLINE_BASE + (seed % 6 + 1) + '.wav'
    };
  }

  /** 排除翻唱/现场/Remix/伴奏等非原唱版本（与桌面版 src/js/api.js isCoverVersion 同款） */
  function isCoverVersion(name) {
    return /翻唱|原唱|cover|live|现场|演唱会|remix|混音|伴奏|instrumental|纯音乐|dj\b|dj版|karaoke|ktv/i.test(String(name || ''));
  }

  async function backendSearch(keyword, source, limit = 30) {
    const src = source === 'online' ? 'all' : source;
    const r = await apiGet('/api/search', { keyword, source: src, limit }, 25000);
    let all = (r && Array.isArray(r.songs)) ? r.songs.map(mapLxSong).filter(Boolean) : [];
    // 搜索兜底（与桌面版 v2.0.11 一致）：指定平台 0 结果时自动跨平台重搜，
    // 单一渠道被风控/临时失效也能出结果，避免用户看到空列表。
    if (!all.length && src && src !== 'all') {
      try {
        const r2 = await apiGet('/api/search', { keyword, source: 'all', limit }, 25000);
        all = (r2 && Array.isArray(r2.songs)) ? r2.songs.map(mapLxSong).filter(Boolean) : [];
      } catch (_) { /* 兜底失败则保持空 */ }
    }
    // 原唱优先：先把明显非原唱版本过滤掉；若过滤后为空则保留原结果（避免某些搜索全军覆没）
    const originals = all.filter(s => !isCoverVersion(s.title) && !isCoverVersion(s.album));
    return originals.length ? originals : all;
  }

  const URL_TTL = 15 * 60 * 1000;

  async function backendUrl(song, opts = {}) {
    const lx = song.lx || {};
    const rawId = lx.songmid || lx.songId || lx.id || song.songmid || song.id || '';
    const r = await apiPost('/api/musicurl', {
      source: song.source || lx.source || 'wy',
      type: '128k',
      forceFresh: !!opts.forceFresh,
      excludeUrl: opts.excludeUrl || '',
      musicInfo: {
        ...lx,
        id: rawId,
        songId: lx.songId || rawId,
        songmid: lx.songmid || rawId,
        name: song.title || lx.name || '',
        songName: song.title || lx.songName || '',
        singer: song.artist || lx.singer || '',
        artist: song.artist || lx.artist || '',
        album: song.album || lx.album || ''
      }
    }, 15000);
    let u = (r && r.url) || null;
    if (u && typeof u === 'string') {
      u = u.trim();
      if (u.startsWith('//')) u = 'https:' + u;
    }
    return u;
  }

  async function backendLyric(song) {
    const r = await apiPost('/api/lyric', { song: { ...(song.lx || {}), name: song.title, singer: song.artist, source: song.source } });
    return (r && r.lyric) || '';
  }

  /** 封面补全（在线歌缺封面时跨平台找真封面），成功则回写 song.cover */
  async function fetchCover(song) {
    if (!song || !song.online || !hasBackend()) return null;
    if (song.cover && /^https?:/.test(song.cover)) return song.cover;
    const ck = 'cover:' + song.id;
    if (urlCache.has(ck)) { song.cover = urlCache.get(ck); return song.cover; }
    const r = await apiPost('/api/cover', { song: { ...(song.lx || {}), name: song.title, singer: song.artist, source: song.source } }, 15000);
    const cover = r && r.cover;
    if (cover) {
      song.cover = cover;
      remember(ck, cover);
      return cover;
    }
    return null;
  }

  function parseLRC(text) {
    if (!text) return [];
    const out = [];
    text.split(/\r?\n/).forEach(line => {
      const m = line.match(/^\[(\d{1,2}):(\d{2})(?:\.(\d{1,3}))?\](.*)$/);
      if (!m) return;
      const sec = (+m[1]) * 60 + (+m[2]) + (m[3] ? +('0.' + m[3]) : 0);
      const txt = m[4].trim();
      if (txt) out.push({ time: +sec.toFixed(2), text: txt });
    });
    return out.sort((a, b) => a.time - b.time);
  }

  /* ---------------------------------------------------------- 对外能力 */
  function getAll() { return SONGS.slice(); }

  function getById(id) { return byId.get(String(id)) || null; }

  function localUrl(song) {
    return song && song.localAudio ? song.localAudio : OFFLINE_BASE + '1.wav';
  }

  function getCachedUrl(ck, excludeUrl) {
    if (!urlCache.has(ck)) return null;
    const hit = urlCache.get(ck);
    if (!hit) { urlCache.delete(ck); return null; }
    if (typeof hit === 'string') return (excludeUrl && hit === excludeUrl) ? null : hit;
    if (hit.url && hit.ts && (Date.now() - hit.ts) < URL_TTL) {
      if (excludeUrl && hit.url === excludeUrl) return null;
      return hit.url;
    }
    urlCache.delete(ck);
    return null;
  }

  /** 播放器契约：返回可播放地址；15 分钟 TTL 缓存，绝不缓存失败空结果 */
  async function getSongUrl(id, song, opts = {}) {
    const s = song || getById(id);
    if (!s) return null;
    const ck = 'url:' + s.id;
    if (!opts.forceFresh) {
      const cached = getCachedUrl(ck, opts.excludeUrl);
      if (cached) return cached;
    }

    let url = null;
    if (s.online) {
      // 在线歌曲只走真实音源解析。解析失败必须返回 null，让播放器提示「暂无音源」，
      // 绝不能回落到本地合成音轨——那会点「晴天」却播到无关的演示音（牛头不对马嘴）。
      if (hasBackend()) url = await backendUrl(s, opts);
    } else if (s.demo) {
      // 本地演示曲直接用离线音轨：点击即播、断网可播、零等待。
      url = localUrl(s);
    } else {
      url = s.url || localUrl(s);
    }
    if (url) remember(ck, { url, ts: Date.now() });
    return url;
  }

  /** 加载失败时的兜底（player.js 调用）。在线歌曲不回落合成音轨，只提示无音源 */
  function getFallbackUrl(song, failedUrl) {
    if (song && song.online) return null; // 在线歌播错音源 = 牛头不对马嘴，宁可提示无音源
    const fb = localUrl(song);
    if (failedUrl && failedUrl.indexOf('offline-') >= 0) return null;
    return fb;
  }

  function invalidateSongUrl(song) {
    if (song) urlCache.delete('url:' + song.id);
  }

  function remember(k, v) {
    urlCache.set(k, v);
    if (urlCache.size > CACHE_MAX) urlCache.delete(urlCache.keys().next().value);
  }

  /** 搜索：全部走在线真实曲库（与桌面版一致），不再混入内置演示假歌 */
  async function search(keyword, source = 'all') {
    const kw = (keyword || '').trim();
    if (!kw) return [];
    Store.recordEvent('search', null, { keyword: kw });
    if (!hasBackend()) return []; // 无后台：不返回演示曲，由界面提示启动服务
    return backendSearch(kw, source, 40);
  }

  /** 音源管理（对标桌面版设置页）*/
  async function getSources() {
    return await apiGet('/api/sources', {}, 12000) || { list: [], lxStatus: { ready: false, meta: null } };
  }
  async function importSource(name, contentBase64) {
    return await apiPost('/api/source/import', { name, content: contentBase64 }, 20000);
  }
  async function switchSource(file) {
    return await apiPost('/api/source/switch', { file }, 20000);
  }
  async function deleteSource(file) {
    return await apiPost('/api/source/delete', { file }, 12000);
  }
  async function getSourceLogs() {
    const r = await apiGet('/api/source/logs', {}, 12000);
    return (r && r.logs) || [];
  }
  async function testMusicUrl(src, id, name, type = '128k') {
    return await apiPost('/api/source/test', {
      action: 'musicUrl', source: src,
      info: { type, musicInfo: { id, songId: id, source: src, name } }
    }, 30000);
  }

  /** 搜索联想词：后台在线联想（QQ smartbox + 网易 suggest）+ 本地曲库/历史 */
  async function suggest(kw) {
    kw = (kw || '').trim();
    if (!kw) return [];
    const k = kw.toLowerCase();
    const out = [];
    const push = (text, type) => {
      text = String(text || '').trim();
      if (!text || out.some(o => o.text === text)) return;
      out.push({ text, type, kw: text });
    };
    // 后台在线联想优先（真实热搜数据）
    if (hasBackend()) {
      const r = await apiGet('/api/suggest', { keyword: kw }, 8000);
      ((r && r.list) || []).forEach(text => push(text, '热搜'));
    }
    SONGS.forEach(s => {
      if (s.artist.toLowerCase().includes(k)) push(s.artist, '歌手');
      if (s.title.toLowerCase().includes(k)) push(s.title, '歌曲');
    });
    (Store.getSettings().searchHistory || []).slice(-8).reverse().forEach(h => {
      if (h.toLowerCase().includes(k)) push(h, '历史');
    });
    if (!out.length) {
      push(kw + ' 全部歌曲', '组合');
      const artist = SONGS.find(s => s.artist.toLowerCase().includes(k));
      if (artist) push(kw + ' ' + artist.title, '组合');
    }
    return out.slice(0, 10);
  }

  function rememberSearch(kw) {
    const s = Store.getSettings();
    const list = (s.searchHistory || []).filter(x => x !== kw);
    list.push(kw);
    s.searchHistory = list.slice(-20);
    Store.setSetting('searchHistory', s.searchHistory);
  }

  /** 歌单 / 榜单 */
  function getPlaylists() {
    const base = DemoLibrary.getPlaylists();
    const extra = [
      { id: 'chart-hot', name: '热歌榜', cover: SongArt.gradient('HOT', '#ff7a59'), description: '大家都在听 · 每日更新', demo: true },
      { id: 'chart-new', name: '新歌榜', cover: SongArt.gradient('NEW', '#7c6cf0'), description: ' fresh 上新 · 每日更新', demo: true },
      { id: 'daily', name: '潮趣日推', cover: SongArt.gradient('日推', '#f0a44b'), description: '为你量身打造的专属歌单', demo: true }
    ];
    return extra.concat(base);
  }

  function getPlaylistSongs(id) {
    const opl = onlinePlaylists.get('wy:' + String(id)) || onlinePlaylists.get('tx:' + String(id)) ||
      onlinePlaylists.get('kg:' + String(id)) || onlinePlaylists.get(String(id));
    if (opl && opl.songs && opl.songs.length) return opl.songs;
    if (id === 'chart-hot') return getCharts().hot;
    if (id === 'chart-new') return getCharts().newSongs;
    if (id === 'daily') return getDailyDiscoverSongs();
    return DemoLibrary.getPlaylistSongs(id).map(s => byId.get(String(s.id)) || s);
  }

  /* ---------------- 宝藏歌单库（网易云真实网友合集，与桌面版对齐） ---------------- */
  const treasureCache = new Map(); // offset -> { at, list }
  const onlinePlaylists = new Map(); // plId -> { id, name, cover, sub, songs }
  async function treasurePlaylists(limit = 10, offset = 0) {
    const key = String(offset);
    const hit = treasureCache.get(key);
    if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
    const r = await apiGet('/api/treasure', { limit, offset }, 15000);
    // 电脑端服务返回 {ok, list}；单机引擎直接返回数组 —— 两种都兼容
    const list = Array.isArray(r) ? r : ((r && r.ok && r.list) || []);
    if (list.length) treasureCache.set(key, { at: Date.now(), list });
    return list;
  }
  /** 拉取在线歌单详情并注册（前端先加载完成再进详情页，getPlaylistSongs 同步命中） */
  async function loadPlaylistDetail(id, platform = 'wy') {
    const cacheKey = platform + ':' + String(id);
    const cached = onlinePlaylists.get(cacheKey);
    if (cached && cached.songs && cached.songs.length) return cached;
    const r = await apiGet('/api/playlist', { id, platform }, 25000);
    // 电脑端服务返回 {ok, ...}；单机引擎直接返回 {name, cover, songs...} —— 两种都兼容
    const data = (r && r.ok) ? r : (r && Array.isArray(r.songs) && r.songs.length ? { ok: true, ...r } : null);
    if (!data || !Array.isArray(data.songs) || !data.songs.length) return null;
    const songs = data.songs.map(mapLxSong).filter(Boolean);
    regOnline(songs);
    const pl = {
      id: String(id), name: data.name || '歌单', cover: data.cover || '',
      sub: (data.creator ? '创建者 ' + data.creator : '') + (data.playCount ? ' · ' + fmtPlayCount(data.playCount) + '次播放' : ''),
      description: data.description || '', songs, online: true, platform
    };
    onlinePlaylists.set(cacheKey, pl);
    return pl;
  }

  /** 歌单搜索：platform = wy（网易云）| tx（QQ 音乐）| kg（酷狗音乐） */
  async function searchPlaylists(keyword, platform = 'wy', limit = 20) {
    const kw = String(keyword || '').trim();
    if (!kw || !hasBackend()) return [];
    const r = await apiGet('/api/playlist/search', { keyword: kw, platform, limit }, 25000);
    const list = Array.isArray(r) ? r : ((r && r.list) || []);
    return list.filter(p => p && p.id && p.name).map(p => ({ ...p, platform: p.platform || platform }));
  }

  /** 歌曲评论（网易云）：sort = hot | new，offset 分页 */
  async function getComments(song, opts = {}) {
    if (!song || !hasBackend()) return { ok: false, hot: [], comments: [], total: 0, hasMore: false };
    const payload = {
      id: song.id, title: song.title, artist: song.artist, album: song.album || '',
      duration: song.duration || 0, source: song.source || '', songmid: song.songmid || '',
      lx: song.lx || null
    };
    const r = await apiPost('/api/comments', {
      song: payload,
      limit: Math.min(50, parseInt(opts.limit, 10) || 20),
      offset: Math.max(0, parseInt(opts.offset, 10) || 0),
      sort: opts.sort === 'new' ? 'new' : 'hot'
    }, 15000);
    if (!r || r.ok === false) {
      return { ok: false, error: (r && r.error) || '评论暂时加载不出来', hot: [], comments: [], total: 0, hasMore: false };
    }
    return r;
  }
  /** 播放量格式化：16123 -> 1.6万（桌面版同款） */
  function fmtPlayCount(n) {
    n = Number(n) || 0;
    if (n >= 100000000) return (n / 100000000).toFixed(1).replace(/\.0$/, '') + '亿';
    if (n >= 10000) return (n / 10000).toFixed(1).replace(/\.0$/, '') + '万';
    return String(n);
  }
  /** 预取下一首播放链接与封面：切歌时缓存命中，几乎零等待（后台静默执行） */
  function prefetchNext() {
    try {
      const q = Player.getQueue();
      if (!q.length) return;
      const cur = Player.getCurrentIndex();
      const nextItem = q[(cur + 1) % q.length];
      const next = nextItem && (nextItem.song || nextItem);
      if (next && next.online) {
        if (!getCachedUrl('url:' + next.id)) {
          getSongUrl(next.id, next).catch(() => {});
        }
        if (next.cover && /^https?:/.test(next.cover)) {
          const img = new Image();
          img.src = next.cover;
        }
      }
    } catch (e) { /* ignore */ }
  }

  function getCharts() {
    if (onlineCharts) return onlineCharts;
    const hot = SONGS.slice().sort((a, b) => b.hot - a.hot).slice(0, 10);
    const newSongs = SONGS.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 10);
    return { hot, newSongs, updated: new Date().toLocaleDateString('zh-CN') };
  }

  /** 在线榜单（网易热歌/新歌，后台提供）；成功返回 true 供界面重渲染 */
  let onlineCharts = null;
  let chartsLoading = false;
  async function loadOnlineCharts() {
    if (onlineCharts || chartsLoading || !hasBackend()) return !!onlineCharts;
    chartsLoading = true;
    const r = await apiGet('/api/charts', {}, 20000);
    chartsLoading = false;
    if (r && r.ok && (r.hot || []).length) {
      const hot = (r.hot || []).map(mapLxSong).filter(Boolean);
      const newSongs = (r.new || []).map(mapLxSong).filter(Boolean);
      if (hot.length) {
        onlineCharts = { hot, newSongs: newSongs.length ? newSongs : hot.slice(0, 10), updated: r.updateTime || '' };
        return true;
      }
    }
    return false;
  }

  /** 潮趣日推：优先真实在线榜单体（与桌面版一致，无演示假歌），当天稳定缓存 */
  function getDailyDiscoverSongs() {
    // v2 key：旧缓存可能含演示假歌 ID，换 key 使其失效
    const key = 'daily_v2_' + new Date().toISOString().slice(0, 10);
    const cached = Store.getSettings()[key];
    if (Array.isArray(cached) && cached.length) {
      const local = cached.map(id => registryById(id) || byId.get(String(id))).filter(s => s && s.online);
      if (local.length) return local;
    }
    // 候选池：真实在线榜单 + 经典金曲搜索结果，避免"没听过的演示假歌"
    let pool = [];
    if (onlineCharts) pool = (onlineCharts.hot || []).concat(onlineCharts.newSongs || []);
    if (!pool.length) pool = SONGS.slice(); // 极端离线兜底
    const picked = Recommender.recommend(pool, Store.getEvents(), Store.getFavorites(), 12, 0.32);
    try { Store.setSetting(key, picked.map(s => s.id)); } catch (e) {}
    return picked;
  }
  // 由 app.js 注册的在线歌曲注册表（id → song），供日推缓存命中时用
  const onlineRegistry = new Map();
  function regOnline(songs) {
    (songs || []).forEach(s => { if (s && s.id) onlineRegistry.set(String(s.id), s); });
  }
  function registryById(id) { return onlineRegistry.get(String(id)) || null; }

  /** 个性化推荐（可解释理由）：候选池优先真实在线榜单，杜绝演示假歌 */
  function getRecommend(count = 20) {
    let pool = [];
    if (onlineCharts) pool = (onlineCharts.hot || []).concat(onlineCharts.newSongs || []);
    if (!pool.length) {
      // 在线榜单未就绪：用注册表里已加载过的真实在线歌曲（搜索/榜单进过页面的）
      const reg = Array.from(onlineRegistry.values());
      if (reg.length >= 8) pool = reg;
    }
    // 仅在完全离线、无任何真实在线歌曲时才回退演示曲库
    if (!pool.length) pool = SONGS.slice();
    return Recommender.recommend(pool, Store.getEvents(), Store.getFavorites(), count, 0.10);
  }

  function getProfileSummary() {
    Recommender.buildProfile(Store.getEvents(), Store.getFavorites());
    return Recommender.getProfileSummary();
  }

  async function getLyric(song) {
    if (!song) return [];
    const ck = 'lyric:' + song.id;
    if (urlCache.has(ck)) return urlCache.get(ck);
    let lines = song.lyric || [];
    if (song.online && hasBackend()) {
      const lrc = parseLRC(await backendLyric(song));
      if (lrc.length) lines = lrc;
    }
    if (!lines.length) lines = lyricFor(song);
    remember(ck, lines);
    return lines;
  }

  function getCover(song) {
    return (song && song.cover) || SongArt.gradient('AX', '#e8604c');
  }

  /** 在线服务连通性自检 */
  async function checkHealth() {
    const b = await probeBackend(true);
    if (b) {
      const src = b.lxSource ? ('，音源：' + b.lxSource.name) : '';
      return { ok: true, msg: '在线服务已连接（小蜗/小枸/小秋/小芸/小蜜/聚合大会' + src + '）' };
    }
    return { ok: false, msg: '本地后台未启动，当前为离线曲库模式（运行 启动服务.bat 即可开启在线搜索）' };
  }

  return {
    getAll, getById, getSongUrl, getFallbackUrl, invalidateSongUrl,
    search, suggest, rememberSearch, getPlaylists, getPlaylistSongs,
    getCharts, loadOnlineCharts, getDailyDiscoverSongs, getRecommend, getProfileSummary,
    getLyric, getCover, fetchCover, probeBackend, hasBackend, checkHealth,
    regOnline, getSources, importSource, switchSource, deleteSource, getSourceLogs, testMusicUrl,
    treasurePlaylists, loadPlaylistDetail, fmtPlayCount, prefetchNext,
    getComments, searchPlaylists,
    isApp, getApiBase, setApiBase, getBackendInfo, isStandalone,
    SOURCE_NAMES, SEARCH_SOURCES
  };
})();

/** 渐变封面生成器（与桌面版 SVG 封面风格一致） */
const SongArt = (() => {
  const PAIRS = [
    ['#f6d365', '#fda085'], ['#a1c4fd', '#c2e9fb'], ['#667eea', '#764ba2'],
    ['#11998e', '#38ef7d'], ['#f093fb', '#f5576c'], ['#30cfd0', '#330867'],
    ['#fa709a', '#fee140'], ['#4facfe', '#00f2fe']
  ];
  let n = 0;
  function gradient(label, color) {
    const [a, b] = PAIRS[(n++) % PAIRS.length];
    const c1 = color || a;
    const text = String(label || 'AX').slice(0, 4).replace(/[<>&"]/g, '');
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="300" height="300"><defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${c1}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect width="300" height="300" fill="url(#g)"/><circle cx="230" cy="70" r="90" fill="rgba(255,255,255,.10)"/><text x="150" y="165" font-size="54" font-weight="700" text-anchor="middle" fill="rgba(255,255,255,.92)" font-family="sans-serif">${text}</text></svg>`;
    return 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(svg);
  }
  return { gradient };
})();
