/**
 * AXRuntime - 单机引擎（无需电脑端服务，全部在 WebView 内运行）
 *
 * 组成：
 *   1. CommonJS 沙箱：加载与桌面版同源的 server 模块（搜索/歌词/封面/联想）
 *   2. LX 音源脚本沙箱：与 server/lx-sandbox.js 同构（new Function 版）
 *   3. Engine：镜像 server.js 的 /api/* 行为，供 api-mobile.js 单机模式调用
 *
 * 音源脚本与设置存 localStorage，跨启动保留。
 */
(function (root) {
  'use strict';
  const AXBuffer = root.AXBuffer;
  const AXCrypto = root.AXCrypto;
  const { lxRequest } = root.AXNet;

  const STORE_KEY = 'ax_sources_v1';
  const LOG_KEY = 'ax_source_logs_v1';

  /* ---------------------------------------------------------------- */
  /* CommonJS 模块加载器                                              */
  /* ---------------------------------------------------------------- */
  const zlibShim = {
    inflateSync: () => { throw new Error('浏览器单机模式暂不支持 zlib 解压（KRC 将自动回退 LRC）'); },
    gunzipSync: () => { throw new Error('浏览器单机模式暂不支持 gzip（传输层已自动解压）'); },
    brotliDecompressSync: () => { throw new Error('浏览器单机模式暂不支持 brotli'); }
  };

  function runModule(name, code, requireMap) {
    const module = { exports: {} };
    const requireFn = n => {
      if (requireMap[n] !== undefined) return requireMap[n];
      throw new Error('[AXRuntime] require 不可用: ' + n + ' @ ' + name);
    };
    // eslint-disable-next-line no-new-func
    const fn = new Function('module', 'exports', 'require', 'Buffer',
      code + '\n//# sourceURL=ax-mod-' + name);
    fn(module, module.exports, requireFn, AXBuffer);
    return module.exports;
  }

  /* ---------------------------------------------------------------- */
  /* LX 音源脚本沙箱（与 server/lx-sandbox.js 的 loadSource 同构）     */
  /* ---------------------------------------------------------------- */
  const EVENT_NAMES = {
    inited: 'inited', request: 'request', lyric: 'lyric', musicUrl: 'musicUrl', pic: 'pic'
  };

  function loadSourceFromCode(code, logCallback = () => {}) {
    let requestHandler = null;
    let initMeta = null;
    const logs = [];
    function safeLog(...args) {
      const line = args.map(a => {
        if (typeof a === 'object') { try { return JSON.stringify(a); } catch (e) { return String(a); } }
        return String(a);
      }).join(' ');
      logs.push(line);
      if (logs.length > 200) logs.shift();
      try { logCallback(line); } catch (e) { /* ignore */ }
    }

    let scriptName = 'unknown', scriptVersion = '1.0.0', scriptAuthor = '';
    const nameMatch = code.match(/@name\s+(\S+)/);
    const verMatch = code.match(/@version\s+(\S+)/);
    const authorMatch = code.match(/@author\s+(\S+)/);
    if (nameMatch) scriptName = nameMatch[1];
    if (verMatch) scriptVersion = verMatch[1];
    if (authorMatch) scriptAuthor = authorMatch[1];

    const toBuf = v => AXBuffer.isBuffer(v) ? v
      : AXBuffer.from(String(v), typeof v === 'string' && /^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0 ? 'hex' : 'utf8');

    const lxEnv = {
      EVENT_NAMES: { ...EVENT_NAMES, updateAlert: 'updateAlert', musicSearch: 'musicSearch' },
      request: lxRequest,
      on: (event, handler) => { if (event === EVENT_NAMES.request || event === 'request') requestHandler = handler; },
      send: (event, data) => { if (event === EVENT_NAMES.inited || event === 'inited') initMeta = data; },
      env: { name: 'lx-music-desktop', version: '2.12.6', isDev: false, os: 'android', platform: 'mobile' },
      version: '2.12.6',
      utils: {
        crypto: {
          md5: s => AXCrypto.createHash('md5').update(String(s)).digest('hex'),
          sha1: s => AXCrypto.createHash('sha1').update(String(s)).digest('hex'),
          sha256: s => AXCrypto.createHash('sha256').update(String(s)).digest('hex'),
          randomBytes: n => AXCrypto.randomBytes(n),
          aesEncrypt: (data, mode, key, iv) => {
            const cipher = AXCrypto.createCipheriv(mode, toBuf(key), toBuf(iv));
            return AXBuffer.concat([cipher.update(toBuf(data)), cipher.final()]);
          },
          aesDecrypt: (data, mode, key, iv) => {
            const decipher = AXCrypto.createDecipheriv(mode, toBuf(key), toBuf(iv));
            return AXBuffer.concat([decipher.update(toBuf(data)), decipher.final()]);
          },
          rsaEncrypt: (data, key) => AXCrypto.publicEncrypt({ key: String(key).trim() }, toBuf(data))
        },
        buffer: AXBuffer,
        zlib: zlibShim,
        base64encode: s => AXBuffer.from(String(s)).toString('base64'),
        base64decode: s => AXBuffer.from(String(s), 'base64').toString('utf8')
      },
      currentScriptInfo: { name: scriptName, version: scriptVersion, author: scriptAuthor }
    };

    // 用参数遮蔽方式构造脚本运行环境（与 vm.createContext 等效）
    // eslint-disable-next-line no-new-func
    const fn = new Function(
      'globalThis', 'lx', 'console', 'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
      'URL', 'URLSearchParams', 'encodeURIComponent', 'decodeURIComponent', 'encodeURI', 'decodeURI',
      'Date', 'Math', 'JSON', 'Promise', 'Error', 'Buffer', 'String', 'Number', 'Boolean',
      'Object', 'Array', 'TextEncoder', 'TextDecoder', 'atob', 'btoa',
      'RegExp', 'isNaN', 'parseInt', 'parseFloat', 'ArrayBuffer', 'Uint8Array', 'Infinity', 'NaN', 'undefined',
      '"use strict";\n' + code + '\n//# sourceURL=lx-source-' + scriptName
    );
    const sandbox = { lx: lxEnv };
    sandbox.globalThis = sandbox;
    const b64s = s => AXBuffer.from(String(s), 'utf8').toString('base64');
    const b64d = s => AXBuffer.from(String(s), 'base64').toString('utf8');
    try {
      fn(sandbox, lxEnv,
        { log: safeLog, error: safeLog, warn: safeLog, debug: safeLog, info: safeLog },
        (f, ...a) => { const t = setTimeout(f, ...a); return t; },
        t => clearTimeout(t),
        (f, ...a) => setInterval(f, ...a),
        t => clearInterval(t),
        URL, URLSearchParams, encodeURIComponent, decodeURIComponent, encodeURI, decodeURI,
        Date, Math, JSON, Promise, Error, AXBuffer, String, Number, Boolean,
        Object, Array, TextEncoder, TextDecoder, b64d, b64s,
        RegExp, isNaN, parseInt, parseFloat, ArrayBuffer, Uint8Array, Infinity, NaN, undefined);
    } catch (e) {
      safeLog('[Sandbox] 脚本加载失败:', e && e.message);
      throw e;
    }

    async function call(action, source, info) {
      if (!requestHandler) throw new Error('音源脚本未注册 request 处理器');
      return Promise.resolve(requestHandler({
        source,
        action,
        info: { ...info, musicInfo: info.musicInfo || info }
      }));
    }
    return { call, getMeta: () => initMeta, getLogs: () => logs.slice(), ready: () => !!requestHandler };
  }

  /* ---------------------------------------------------------------- */
  /* 引擎                                                             */
  /* ---------------------------------------------------------------- */
  const fmtDur = ms => {
    ms = Number(ms) || 0;
    if (!ms) return '';
    const s = Math.round(ms / 1000);
    return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
  };

  function unifyLxSong(s) {
    if (!s || !s.name) return null;
    let dur = Number(s._interval) * 1000 || 0;
    if (!dur && typeof s.interval === 'string' && /^\d+:\d+$/.test(s.interval)) {
      const [m, sec] = s.interval.split(':').map(Number);
      dur = (m * 60 + sec) * 1000;
    }
    return {
      name: s.name,
      singer: s.singer || '',
      albumName: s.albumName || '',
      source: s.source,
      songmid: String(s.songmid || ''),
      songId: String(s.songId || ''),
      fileHash: s.fileHash || '',
      hash: s.hash || '',
      img: s.img || '',
      duration: dur,
      interval: s.interval || fmtDur(dur),
      _interval: Math.round(dur / 1000),
      albumId: s.albumId || '',
      albumAudioId: s.albumAudioId || '',
      qualities: (s.types || []).map(t => t.type).filter(Boolean),
      types: s.types || [],
      typeUrl: s.typeUrl || {}
    };
  }

  /* ---- 音源脚本存储（localStorage） ---- */
  function readStore() {
    try { return JSON.parse(root.localStorage.getItem(STORE_KEY) || '[]'); }
    catch (e) { return []; }
  }
  function writeStore(list) {
    try { root.localStorage.setItem(STORE_KEY, JSON.stringify(list)); } catch (e) { /* 空间不足 */ }
  }
  function pushLog(line) {
    try {
      const logs = JSON.parse(root.localStorage.getItem(LOG_KEY) || '[]');
      logs.push(new Date().toLocaleTimeString('zh-CN', { hour12: false }) + ' ' + line);
      while (logs.length > 200) logs.shift();
      root.localStorage.setItem(LOG_KEY, JSON.stringify(logs));
    } catch (e) { /* ignore */ }
  }

  const Engine = {
    kind: 'standalone',
    version: '1.1.2',
    _modules: null,
    _lxSource: null,
    _lxMeta: null,
    _readyPromise: null,
    urlResultCache: new Map(),
    treasureCache: new Map(),
    playListCache: new Map(),

    /** 加载同源模块（一次性） */
    ready() {
      if (this._readyPromise) return this._readyPromise;
      this._readyPromise = (async () => {
        const SRC = root.__AX_SOURCES || {};
        const renderer = runModule('lx-renderer-search.js', SRC['lx-renderer-search.js'] || '', {
          crypto: AXCrypto, url: { URL, URLSearchParams }, './lx-sandbox': { lxRequest, loadSource: loadSourceFromCode, EVENT_NAMES }
        });
        const searchApi = runModule('search-api.js', SRC['search-api.js'] || '', {
          crypto: AXCrypto, './lx-sandbox': { lxRequest }
        });
        const enrich = runModule('lx-enrich.js', SRC['lx-enrich.js'] || '', {
          crypto: AXCrypto, zlib: zlibShim, './lx-sandbox': { lxRequest }, './lx-renderer-search': renderer
        });
        const suggest = runModule('lx-suggest.js', SRC['lx-suggest.js'] || '', {
          crypto: AXCrypto, './lx-sandbox': { lxRequest }
        });
        this._modules = { renderer, searchApi, enrich, suggest };
        // 恢复已启用的音源脚本
        const list = readStore();
        const active = list.find(s => s.active);
        if (active) this._startScript(active);
        else pushLog('[Engine] 单机引擎就绪，未启用音源脚本');
        return true;
      })();
      return this._readyPromise;
    },

    _startScript(entry) {
      try {
        this._lxSource = loadSourceFromCode(entry.code, line => pushLog('[LX] ' + line));
        const meta = this._lxSource.getMeta();
        this._lxMeta = (meta && meta.meta) || null;
        pushLog('[Engine] 音源已启用: ' + entry.file + (this._lxMeta ? ' (' + this._lxMeta.name + ' v' + (this._lxMeta.version || '') + ')' : ''));
        return { ok: true, loaded: entry.file, name: this._lxMeta && this._lxMeta.name };
      } catch (e) {
        this._lxSource = null; this._lxMeta = null;
        return { ok: false, error: e && e.message };
      }
    },

    status() {
      return {
        ready: !!(this._lxSource && this._lxSource.ready()),
        meta: this._lxMeta,
        active: (readStore().find(s => s.active) || {}).file || null
      };
    },

    /* ---------------- 搜索 / 榜单 / 歌单 ---------------- */
    async search(keyword, source = 'all', limit = 40) {
      await this.ready();
      const kw = (keyword || '').trim();
      if (!kw) return { songs: [], errors: {} };
      const src = source === 'online' ? 'all' : source;
      try {
        const r = await this._modules.renderer.search(kw, src, Math.min(60, limit));
        return { songs: (r.songs || []).map(unifyLxSong).filter(Boolean), errors: r.errors || {} };
      } catch (e) {
        return { songs: [], errors: { [src]: e && e.message } };
      }
    },

    async suggest(keyword) {
      await this.ready();
      const list = keyword ? await this._modules.suggest.getSuggest(keyword.trim()).catch(() => []) : [];
      return { list };
    },

    async charts() {
      await this.ready();
      try {
        const r = await this._modules.renderer.getCharts(30);
        return { ok: true, hot: r.hot || [], new: r.new || [], updateTime: r.updateTime || '' };
      } catch (e) {
        return { ok: false, hot: [], new: [], error: e && e.message };
      }
    },

    /* ---- 网易歌单（与 server.js 同构） ---- */
    _netGetJSON(url) {
      return new Promise((resolve, reject) => {
        lxRequest(url, {
          timeout: 9000,
          headers: { Referer: 'https://music.163.com', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)', Cookie: 'appver=2.9.7' }
        }, (err, resp) => {
          if (err) return reject(err);
          if (!resp.body) return reject(new Error('空响应 HTTP ' + resp.statusCode));
          try { resolve(JSON.parse(resp.body)); } catch (e) { reject(e); }
        });
      });
    },
    async treasurePlaylists(limit, offset) {
      await this.ready();
      const key = String(offset);
      const hit = this.treasureCache.get(key);
      if (hit && Date.now() - hit.at < 5 * 60 * 1000) return hit.list;
      const j = await this._netGetJSON('https://music.163.com/api/playlist/list?limit=' + limit + '&offset=' + offset + '&order=hot&cat=' + encodeURIComponent('全部'));
      const list = ((j && j.playlists) || []).map(p => ({
        id: String(p.id), name: p.name, cover: p.coverImgUrl || '',
        playCount: p.playCount || 0, trackCount: p.trackCount || 0,
        creator: (p.creator && p.creator.nickname) || ''
      })).filter(p => p.id && p.name);
      if (list.length) this.treasureCache.set(key, { at: Date.now(), list });
      return list;
    },
    /** 通用 GET → JSON（自定义头，随请求走原生桥，无 CORS 限制） */
    _getJSON(url, headers, timeout = 12000) {
      return new Promise(resolve => {
        lxRequest(url, { timeout, headers: headers || {} }, (err, resp) => {
          if (err || !resp || !resp.body) return resolve(null);
          try { resolve(JSON.parse(resp.body)); } catch (e) { resolve(null); }
        });
      });
    },

    /* ---------------- 多平台歌单搜索（与桌面版 main.js 同构） ---------------- */
    async searchPlaylists(keyword, platform = 'wy', limit = 20) {
      await this.ready();
      const kw = String(keyword || '').trim();
      if (!kw) return { ok: true, list: [] };
      const cacheKey = platform + ':' + kw + ':' + limit;
      const hit = this.plSearchCache && this.plSearchCache.get(cacheKey);
      if (hit && Date.now() - hit.at < 5 * 60 * 1000) return { ok: true, list: hit.list, cached: true };
      let list = [];
      try {
        if (platform === 'tx') list = await this._txPlaylistSearch(kw, limit);
        else if (platform === 'kg') list = await this._kgPlaylistSearch(kw, limit);
        else list = await this._wyPlaylistSearch(kw, limit);
      } catch (e) {
        return { ok: false, list: [], error: e && e.message };
      }
      if (list.length) {
        if (!this.plSearchCache) this.plSearchCache = new Map();
        this.plSearchCache.set(cacheKey, { at: Date.now(), list });
      }
      return { ok: list.length > 0, list };
    },
    async _wyPlaylistSearch(kw, limit) {
      const j = await this._netGetJSON('https://music.163.com/api/search/get?s=' + encodeURIComponent(kw) +
        '&type=1000&limit=' + limit + '&offset=0');
      return ((j && j.result && j.result.playlists) || []).map(p => ({
        id: String(p.id), name: p.name || '未命名歌单',
        cover: p.coverImgUrl || p.picUrl || '',
        creator: (p.creator && p.creator.nickname) || '',
        trackCount: p.trackCount || 0, playCount: p.playCount || 0, platform: 'wy'
      })).filter(p => p.id && p.name);
    },
    async _txPlaylistSearch(kw, limit) {
      const payload = {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.search.SearchCgiService', method: 'DoSearchForQQMusicDesktop',
          param: { query: kw, search_type: 3, num_per_page: limit, page_num: 1 }
        }
      };
      const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(payload));
      const headers = { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', Referer: 'https://y.qq.com/' };
      // QQ 偶尔返回 req.code=2001（限流），重试一次再放弃
      for (let attempt = 0; attempt < 2; attempt++) {
        const j = await this._getJSON(url, headers).catch(() => null);
        const body = j && j.req && j.req.data && j.req.data.body;
        const list = ((body && body.songlist && body.songlist.list) || []).map(p => ({
          id: String(p.dissid || p.dissId || ''),
          name: p.dissname || p.title || '未命名歌单',
          cover: String(p.imgurl || '').replace(/^http:/, 'https:'),
          creator: (p.creator && p.creator.name) || '',
          trackCount: p.song_count || 0, playCount: p.listennum || 0, platform: 'tx'
        })).filter(p => p.id && p.name);
        if (list.length) return list;
        if (attempt === 0) await new Promise(r => setTimeout(r, 900));
      }
      return [];
    },
    async _kgPlaylistSearch(kw, limit) {
      const j = await this._getJSON('http://mobilecdn.kugou.com/api/v3/search/special?keyword=' + encodeURIComponent(kw) +
        '&page=1&pagesize=' + limit + '&showtype=3',
        { 'User-Agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148', Referer: 'http://m.kugou.com/' });
      const info = (j && j.data && j.data.info) || [];
      return info.map(p => ({
        id: String(p.specialid || ''),
        name: p.specialname || '未命名歌单',
        cover: String(p.imgurl || '').replace('{size}', '240').replace(/^http:/, 'https:'),
        creator: p.nickname || '',
        trackCount: p.songcount || 0, playCount: p.playcount || 0, platform: 'kg'
      })).filter(p => p.id);
    },
    async _txPlaylistDetail(id) {
      const payload = {
        comm: { ct: 19, cv: 1859, uin: '0' },
        req: {
          module: 'music.srfDissInfo.aiDissInfo', method: 'uniform_get_Dissinfo',
          param: { disstid: Number(id) || id, enc_host_uin: '', tag: 1, userinfo: 1, song_begin: 0, song_num: 300 }
        }
      };
      const j = await this._getJSON('https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(payload)),
        { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36', Referer: 'https://y.qq.com/' });
      const data = (j && j.req && j.req.data) || {};
      const info = data.dirinfo || {};
      const songs = (data.songlist || []).map(s => ({
        name: s.name || s.title || '',
        singer: (s.singer || []).map(x => x.name).filter(Boolean).join('、'),
        albumName: (s.album && s.album.name) || '',
        source: 'tx',
        songmid: s.mid || String(s.id || ''),
        hash: '',
        img: (s.album && s.album.mid) ? 'https://y.qq.com/music/photo_new/T002R300x300M000' + s.album.mid + '.jpg' : '',
        duration: (s.interval || 0) * 1000,
        interval: '',
        _interval: s.interval || 0,
        qualities: [], types: [], typeUrl: {}
      })).filter(s => s.name && s.songmid);
      return {
        name: info.title || 'QQ 音乐歌单',
        cover: info.picurl ? String(info.picurl).replace(/^http:/, 'https:') : '',
        description: info.desc || '',
        creator: (info.creator && info.creator.name) || '',
        playCount: 0, songs
      };
    },
    async _kgPlaylistDetail(id) {
      const sid = encodeURIComponent(id);
      const UA = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148';
      const metaRes = await this._getJSON('https://m.kugou.com/plist/list/' + sid + '?json=true',
        { 'User-Agent': UA, Referer: 'https://m.kugou.com/' });
      const meta = (metaRes && metaRes.info && metaRes.info.list) || {};
      let raw = [];
      for (let page = 1; page <= 3; page++) {
        const j = await this._getJSON('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid +
          '&page=' + page + '&pagesize=100&version=8000',
          { 'User-Agent': UA, Referer: 'http://m.kugou.com/' });
        const info = j && j.data && j.data.info;
        if (!info || !info.length) break;
        raw = raw.concat(info);
        const total = (j.data && j.data.total) || info.length;
        if (raw.length >= Math.min(total, 200)) break;
      }
      const seen = new Set();
      const songs = raw.map(s => {
        const fn = String(s.filename || '');
        const cut = fn.indexOf(' - ');
        return {
          name: cut > 0 ? fn.slice(cut + 3) : fn,
          singer: cut > 0 ? fn.slice(0, cut) : '',
          albumName: s.album_name || '',
          source: 'kg',
          songmid: s.hash,
          hash: s.hash,
          img: '',
          duration: (s.duration || 0) * 1000,
          interval: '', _interval: s.duration || 0,
          qualities: [], types: [], typeUrl: {}
        };
      }).filter(s => {
        if (!s.name || !s.songmid || seen.has(s.songmid)) return false;
        seen.add(s.songmid);
        return true;
      });
      return {
        name: meta.specialname || '酷狗歌单',
        cover: String(meta.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:'),
        description: (meta.tags || []).map(t => t.tagname).filter(Boolean).join(' · '),
        creator: '', playCount: 0, songs
      };
    },

    /* ---------------- 歌曲评论（网易云，热门/最新 + 分页） ---------------- */
    /** 网易云候选条目：先走音源 renderer，失败回落到网易云官方搜索接口 */
    async _wyCandidates(kw, limit = 10) {
      let list = [];
      try {
        const r = await this._modules.renderer.search(kw, 'wy', limit);
        list = (r.songs || []).map(s => ({
          id: String(s.songid || s.songId || s.songmid || ''),
          name: s.name || s.title || '',
          singer: s.singer || s.artist || '',
          dur: this._durSec(s)
        }));
      } catch (e) { list = []; }
      if (!list.length) {
        const j = await this._getJSON(
          'https://music.163.com/api/search/get/web?csrf_token=&s=' + encodeURIComponent(kw) + '&type=1&offset=0&limit=' + limit,
          { Referer: 'https://music.163.com/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36' }
        );
        const arr = (j && j.result && j.result.songs) || [];
        list = arr.map(s => ({
          id: String(s.id || ''),
          name: s.name || '',
          singer: ((s.artists || s.ar || []).map(a => a.name).filter(Boolean)).join(' / '),
          dur: Math.round((Number(s.duration || s.dt) || 0) / 1000)
        }));
      }
      return list.filter(x => /^\d+$/.test(x.id) && x.name);
    },
    async _wySongId(song) {
      const sid = String((song && song.lx && song.lx.songmid) || '');
      const src = (song && (song.source || (song.lx && song.lx.source))) || '';
      const cand0 = String((song && (song.songId || song.songmid)) || '');
      if (src === 'wy') {
        const id = /^\d+$/.test(sid) ? sid : (/^\d+$/.test(cand0) ? cand0 : '');
        if (id) return id;
      }
      const name = (song && song.title) || (song && song.name) || '';
      const singer = (song && (song.artist || song.singer)) || '';
      if (!name) return null;
      if (!this._wyIdCache) this._wyIdCache = new Map();
      const ck = this._normText(name) + '|' + this._normText(singer);
      if (this._wyIdCache.has(ck)) return this._wyIdCache.get(ck) || null;

      const nName = this._normText(name);
      const refDur = this._durSec(song);
      const tokens = String(singer).split(/[、,，/／&\s]+/).map(t => t.trim()).filter(Boolean);
      const lead = tokens[0] || '';
      const list = await this._wyCandidates(name + (singer ? ' ' + singer : ''), 12);
      // 先精确同名，再退化为「包含」
      let pool = list.filter(c => this._normText(c.name) === nName);
      if (!pool.length) pool = list.filter(c => this._normText(c.name).includes(nName) || nName.includes(this._normText(c.name)));
      const score = c => {
        let sc = 0;
        const sg = String(c.singer || '');
        if (lead && sg.includes(lead)) sc += 3;
        else if (tokens.some(t => t && sg.includes(t))) sc += 2;
        if (refDur && c.dur) sc -= Math.min(2, Math.abs(c.dur - refDur) / 45);
        return sc;
      };
      // 必须命中歌手（score>=1），否则宁可不显示评论，也不能拿翻唱/伴奏的评论冒充
      const best = pool.map(c => ({ c, sc: score(c) })).filter(x => x.sc >= 1)
        .sort((a, b) => b.sc - a.sc)[0];
      const found = best ? best.c.id : null;
      this._wyIdCache.set(ck, found || '');
      return found;
    },
    _fmtCmtTime(ms) {
      if (!ms) return '';
      const d = new Date(Number(ms));
      const pad = n => String(n).padStart(2, '0');
      const now = new Date();
      if (d.toDateString() === now.toDateString()) return '今天 ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
      if (d.getFullYear() === now.getFullYear()) return (d.getMonth() + 1) + '月' + d.getDate() + '日';
      return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
    },
    _normCmt(c) {
      if (!c) return null;
      const u = c.user || {};
      return {
        user: u.nickname || '匿名用户',
        avatar: String(u.avatarUrl || '').replace(/^http:/, 'https:'),
        content: String(c.content || ''),
        liked: Number(c.likedCount) || 0,
        time: this._fmtCmtTime(c.time)
      };
    },
    async comments(song, opts = {}) {
      await this.ready();
      const limit = Math.min(50, Math.max(1, parseInt(opts.limit, 10) || 20));
      const offset = Math.max(0, parseInt(opts.offset, 10) || 0);
      const sort = opts.sort === 'new' ? 'new' : 'hot';
      if (!this._cmtCache) this._cmtCache = new Map();
      const ck = String((song && song.id) || (song && (song.title || '') + '/' + (song.artist || ''))) + '|' + sort + '|' + offset + '|' + limit;
      const hit = this._cmtCache.get(ck);
      if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.data;
      const id = await this._wySongId(song);
      if (!id) return { ok: true, empty: true, reason: 'no-match', hot: [], comments: [], total: 0, hasMore: false };
      const url = 'https://music.163.com/api/v1/resource/comments/R_SO_4_' + id +
        '?limit=' + limit + '&offset=' + offset + (sort === 'new' ? '&sortType=2' : '');
      const j = await this._netGetJSON(url).catch(() => null);
      if (!j || j.code !== 200) return { ok: false, error: '评论接口暂时不可用', hot: [], comments: [], total: 0, hasMore: false };
      const rawHot = offset === 0 ? (j.hotComments || []) : [];
      const hot = rawHot.map(c => this._normCmt(c)).filter(Boolean);
      const comments = (j.comments || []).map(c => this._normCmt(c)).filter(Boolean);
      if (sort === 'new') comments.sort((a, b) => (b.time > a.time ? 1 : -1));
      const data = {
        ok: true, wyId: id, hot, comments,
        total: Number(j.total) || 0,
        hasMore: !!j.more || comments.length >= limit
      };
      this._cmtCache.set(ck, { at: Date.now(), data });
      return data;
    },

    async playlistDetail(id, platform = 'wy') {
      await this.ready();
      if (platform === 'tx' || platform === 'kg') {
        const ck2 = platform + ':' + id;
        const h2 = this.playListCache.get(ck2);
        if (h2 && Date.now() - h2.at < 30 * 60 * 1000) return h2.data;
        const d2 = platform === 'tx' ? await this._txPlaylistDetail(id) : await this._kgPlaylistDetail(id);
        if (d2.songs.length) this.playListCache.set(ck2, { at: Date.now(), data: d2 });
        return d2;
      }
      const key = String(id);
      const hit = this.playListCache.get(key);
      if (hit && Date.now() - hit.at < 30 * 60 * 1000) return hit.data;
      const j = await this._netGetJSON('https://music.163.com/api/playlist/detail?id=' + encodeURIComponent(key));
      const pl = (j && j.result) || {};
      let tracks = pl.tracks || [];
      if (Array.isArray(pl.trackIds) && pl.trackIds.length > tracks.length) {
        const ids = pl.trackIds.slice(0, 100).map(t => t.id).join(',');
        try {
          const d = await this._netGetJSON('https://music.163.com/api/song/detail?ids=[' + ids + ']');
          if (d && d.songs && d.songs.length > tracks.length) tracks = d.songs;
        } catch (e) { /* 保留 tracks */ }
      }
      const songs = tracks.map(t => ({
        name: t.name || '未知歌曲',
        singer: Array.isArray(t.artists) ? t.artists.map(a => a.name).filter(Boolean).join('、') : (t.artist && t.artist.name) || '',
        albumName: (t.album && t.album.name) || '',
        source: 'wy',
        songmid: String(t.id || ''),
        hash: '',
        img: (t.album && t.album.picUrl) || '',
        duration: Number(t.duration) || 0,
        interval: fmtDur(Number(t.duration) || 0),
        _interval: Math.round((Number(t.duration) || 0) / 1000),
        albumId: (t.album && t.album.id) || '',
        albumAudioId: '',
        qualities: [],
        types: [],
        typeUrl: {}
      })).filter(s => s.songmid && s.songmid !== 'undefined');
      const data = {
        name: pl.name || '歌单', cover: pl.coverImgUrl || '', description: (pl.description || '').trim(),
        creator: (pl.creator && pl.creator.nickname) || '', playCount: pl.playCount || 0,
        updateTime: pl.updateTime ? new Date(pl.updateTime).toLocaleDateString('zh-CN') : '',
        songs
      };
      if (data.songs.length) this.playListCache.set(key, { at: Date.now(), data });
      return data;
    },

    /* ---------------- 歌词 / 封面 ---------------- */
    async lyric(song) {
      await this.ready();
      return { lyric: (await this._modules.enrich.getLyric(song || {}).catch(() => '')) || '' };
    },
    async cover(song) {
      await this.ready();
      return { cover: (await this._modules.enrich.getCover(song || {}).catch(() => '')) || '' };
    },

    /* ---------------- 播放链接 ---------------- */
    _wyOuterUrl(songmid) {
      return 'http://music.163.com/song/media/outer/url?id=' + encodeURIComponent(songmid) + '.mp3';
    },
    /** 校验链接可用（与 server.js checkUrl 同构：跟随 3xx、看 content-type） */
    checkUrl(url, redirects = 0) {
      return new Promise(resolve => {
        if (!url || redirects > 5) return resolve(null);
        lxRequest(url, { method: 'GET', timeout: 8000 }, (err, resp) => {
          if (err) return resolve(null);
          const loc = resp.headers && (resp.headers.location || resp.headers.Location);
          if (resp.statusCode >= 300 && resp.statusCode < 400 && loc) {
            const next = loc.startsWith('http') ? loc : 'https://music.163.com' + loc;
            return resolve(this.checkUrl(next, redirects + 1));
          }
          const ct = ((resp.headers && resp.headers['content-type']) || '').toLowerCase();
          const ok = resp.statusCode < 400 && (
            ct.includes('audio') || ct.includes('octet-stream') || ct.includes('video') ||
            (resp.body && resp.body.length > 1000 && !ct.includes('text/html'))
          );
          resolve(ok ? url : null);
        });
      });
    },
    _kwPlayUrl(rid) {
      return new Promise(resolve => {
        lxRequest('http://www.kuwo.cn/api/v1/www/music/playUrl?mid=' + encodeURIComponent(rid) +
          '&type=music&httpsFlag=1', {
          timeout: 8000,
          headers: { Referer: 'http://www.kuwo.cn/', 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }
        }, (err, resp) => {
          if (err) return resolve(null);
          try {
            const j = JSON.parse(resp.body);
            resolve(j && j.data && j.data.url ? j.data.url : null);
          } catch (e) { resolve(null); }
        });
      });
    },
    /** 文本归一化：去空白/标点，供歌名严格比对（防串歌） */
    _normText(t) {
      return String(t || '').toLowerCase()
        .replace(/[\s\u3000\u3001\u3002\uff08\uff09()\[\]【】\-_.~·'"“”‘’！!?？,，、:：;；]+/g, '');
    },
    /** 时长秒数（兼容 _interval / interval 两种形态） */
    _durSec(x) {
      const n = Number(x && x._interval);
      if (n > 0) return n;
      if (x && typeof x.interval === 'string' && /^\d+:\d+$/.test(x.interval)) {
        const [m, s] = x.interval.split(':').map(Number);
        return m * 60 + s;
      }
      const ms = Number(x && x.duration);
      return ms > 0 ? Math.round(ms / 1000) : 0;
    },
    /**
     * 跨平台兜底 —— 严格匹配防串歌（挂羊头卖狗肉）：
     * 1) 歌名归一化后必须完全一致；2) 歌手须含原歌手主名；3) 时长偏差 ≤ 10s（双方都已知时）。
     * 任一不满足直接跳过候选，宁可无音源也不放错歌。
     */
    async crossPlatformUrl(musicInfo) {
      await this.ready();
      const name = musicInfo.name || musicInfo.songName || musicInfo.title || '';
      const singer = musicInfo.singer || musicInfo.artist || '';
      if (!name) return null;
      const refDur = this._durSec(musicInfo);
      const nName = this._normText(name);
      const leadArtist = String(singer).split(/[、,，/／&]/)[0].trim();
      try {
        const r = await this._modules.searchApi.search(name + (singer ? ' ' + singer : ''), 'wy', 10);
        for (const s of (r.songs || [])) {
          if (this._normText(s.name) !== nName) continue;
          if (leadArtist && !String(s.singer || '').includes(leadArtist)) continue;
          const candDur = this._durSec(s);
          if (refDur && candDur && Math.abs(candDur - refDur) > 10) continue;
          const url = await this.checkUrl(this._wyOuterUrl(s.songId));
          if (url) return url;
        }
      } catch (e) { /* ignore */ }
      return null;
    },
    /** 非原唱版本（翻唱/现场/Remix/伴奏）——与桌面版 isCoverVersion 同款 */
    _isCover(name) {
      return /翻唱|原唱|cover|live|现场|演唱会|remix|混音|伴奏|instrumental|纯音乐|dj\b|dj版|karaoke|ktv/i.test(String(name || ''));
    },
    _cleanBaseTitle(name) {
      return String(name || '')
        .replace(/[\(（\[【][^\)）\]】]{0,40}[\)）\]】]/g, ' ')
        .replace(/\s*[-–—]\s*(?:live|现场|伴奏|纯音乐|remix|dj版?|cover|翻唱|影视原声|主题曲|插曲|片尾曲|片头曲|电视剧.*|电影.*|综艺.*)$/i, '')
        .trim();
    },
    /** 并发竞速：任一成功立即返回，全失败返回 null */
    _raceSuccess(promises) {
      return new Promise(resolve => {
        let pending = promises.length;
        if (!pending) return resolve(null);
        let done = false;
        promises.forEach(p => Promise.resolve(p).then(v => {
          if (done) return;
          if (v) { done = true; resolve(v); }
          else if (--pending === 0 && !done) { done = true; resolve(null); }
        }, () => { if (--pending === 0 && !done) { done = true; resolve(null); } }));
      });
    },
    /** 用严格匹配的歌曲构建完整 musicInfo（保留各平台字段，交给音源脚本自己解析） */
    _buildMusicInfo(m, platform) {
      const x = m || {};
      const id = x.songId || x.songmid || x.id || '';
      const nm = x.name || x.songName || x.title || '';
      const sg = x.singer || x.artist || '';
      return {
        ...x,
        id,
        songId: id,
        songmid: x.songmid || id,
        hash: x.hash || x.fileHash || '',
        source: platform,
        name: nm,
        songName: nm,
        singer: sg,
        artist: sg,
        album: x.albumName || x.album || ''
      };
    },
    /** 请求一次播放链接（只走 LX 音源脚本；网易外链额外做可用性校验；支持 // 补全与 128k 降级） */
    async _requestUrlOnce(platform, musicInfo, type, excludeUrl) {
      if (!this._lxSource || !this._lxSource.ready()) return null;
      const tryQualities = (type && type !== '128k') ? [type, '128k'] : [type || '128k'];
      for (const q of tryQualities) {
        try {
          const r = await this._lxSource.call('musicUrl', platform, { type: q, musicInfo });
          let url = r && (typeof r === 'string' ? r : r.url || r.data);
          if (url && typeof url === 'string') {
            url = url.trim();
            if (url.startsWith('//')) url = 'https:' + url;
            if (url.startsWith('http')) {
              if (excludeUrl && url === excludeUrl) continue;
              // 音源脚本返回的可能是网易外链（VIP 会 403/404），必须校验；其他平台直链直接采用
              if (/music\.163\.com\/song\/media\/outer\/url/i.test(url)) {
                const ok = await this.checkUrl(url);
                if (ok) return url;
                continue;
              }
              return url;
            }
          }
        } catch (e) { /* 失败回落 */ }
      }
      return null;
    },
    /** 同平台/跨平台严格匹配：清洗副标题 + 歌名归一 + 歌手主名 + 原唱优先 + 时长接近 */
    async _findMatchingSong(song, platform) {
      const name = song.name || song.songName || song.title || '';
      const singer = song.singer || song.artist || '';
      if (!name) return null;
      const baseName = this._cleanBaseTitle(name) || name;
      const nName = this._normText(name);
      const nBase = this._normText(baseName);
      const lead = String(singer).split(/[、,，/／&]/)[0].trim();
      const leadNorm = this._normText(lead);
      try {
        const r = await this.search(baseName + (lead ? ' ' + lead : ''), platform, 12);
        const cands = [];
        for (const s of (r.songs || [])) {
          const sn = this._normText(s.name);
          const snBase = this._normText(this._cleanBaseTitle(s.name) || s.name);
          const titleOk = sn === nName || snBase === nBase || (nBase.length >= 2 && (snBase.startsWith(nBase) || nBase.startsWith(snBase)));
          if (!titleOk) continue;
          if (leadNorm) {
            const sSinger = this._normText(s.singer || '');
            if (!sSinger.includes(leadNorm) && !leadNorm.includes(sSinger)) continue;
          }
          const d1 = this._durSec(song), d2 = this._durSec(s);
          if (d1 && d2 && Math.abs(d1 - d2) > 15) continue;
          const exactBonus = (sn === nName || snBase === nBase) ? 0 : 1;
          const coverPenalty = (this._isCover(s.name) || this._isCover(s.albumName)) ? 2 : 0;
          cands.push({ s, penalty: exactBonus + coverPenalty });
        }
        cands.sort((a, b) => a.penalty - b.penalty);
        return cands.length ? cands[0].s : null;
      } catch (e) { return null; }
    },
    async resolveMusicUrl({ source, musicInfo, type, forceFresh, excludeUrl }) {
      await this.ready();
      const src = source || 'wy';
      const TTL = 15 * 60 * 1000;
      const ck = src + '|' + (musicInfo && (musicInfo.songmid || musicInfo.songId || musicInfo.id)) + '|' + (type || '128k');
      if (!forceFresh && this.urlResultCache.has(ck)) {
        const hit = this.urlResultCache.get(ck);
        if (hit && hit.ts && (Date.now() - hit.ts) < TTL && (!excludeUrl || hit.val.url !== excludeUrl)) {
          return hit.val;
        }
        this.urlResultCache.delete(ck);
      }
      const resolved = await this._resolveInner({ source: src, musicInfo, type: type || '128k', excludeUrl });
      if (resolved && resolved.url) {
        this.urlResultCache.set(ck, { val: resolved, ts: Date.now() });
        if (this.urlResultCache.size > 120) this.urlResultCache.delete(this.urlResultCache.keys().next().value);
      }
      return resolved;
    },
    async _resolveInner({ source, musicInfo, type, excludeUrl }) {
      // 只走 LX 音源脚本 + 严格 musicInfo 匹配，优先 kw/kg 并发竞速，兼顾 wy 兜底（与桌面版 v2.1.3 对齐）
      const info = this._buildMusicInfo(musicInfo, source);
      // 1. 用搜索返回的真实 musicInfo 直接请求
      let url = await this._requestUrlOnce(source, info, type, excludeUrl);
      if (url) return { url, via: '音源脚本' };

      // 2. 跨平台并发流式竞速（优先 kw/kg，命中即返，含 wy 兜底与同平台重搜）
      const targets = ['kw', 'kg', 'tx', 'wy', 'mg', source].filter((v, i, a) => v && a.indexOf(v) === i);
      const matchPromises = targets.map(async p => {
        const m = await this._findMatchingSong(musicInfo || {}, p);
        if (!m) return null;
        return await this._requestUrlOnce(p, this._buildMusicInfo(m, p), type, excludeUrl);
      });
      const winner = await this._raceSuccess(matchPromises);
      if (winner) return { url: winner, via: '音源智能匹配' };
      return { url: null, error: '未找到可播放的原唱音源（可能是 VIP 歌曲，可导入自己的 LX 音源脚本解锁）' };
    },

    /** 播放链接测试（设置页「开始测试」） */
    async testMusicUrl(action, source, info) {
      await this.ready();
      if (!this._lxSource || !this._lxSource.ready()) {
        return { error: '未启用音源脚本' };
      }
      try {
        const r = await this._lxSource.call(action || 'musicUrl', source, info || {});
        return { result: r };
      } catch (e) {
        return { error: e && e.message };
      }
    },

    /* ---------------- 音源管理 ---------------- */
    getSources() {
      const list = readStore().map(s => ({
        file: s.file, name: s.name, version: s.version || '', author: s.author || '',
        dir: 'user', active: !!s.active
      }));
      return { list, lxSource: this._lxMeta, lxStatus: this.status() };
    },
    importSource(name, contentBase64) {
      let code;
      try { code = AXBuffer.from(String(contentBase64 || ''), 'base64').toString('utf8'); }
      catch (e) { return { ok: false, error: '文件内容解码失败' }; }
      if (!code || code.length < 10) return { ok: false, error: '文件为空' };
      let file = String(name || 'imported-source.js').replace(/[\\/:*?"<>|]/g, '_');
      if (!/\.js$/i.test(file)) file += '.js';
      const nm = (code.match(/@name\s+(\S+)/) || [, 'unknown'])[1];
      const ver = (code.match(/@version\s+(\S+)/) || [, ''])[1];
      const author = (code.match(/@author\s+(\S+)/) || [, ''])[1];
      const list = readStore();
      const exist = list.findIndex(s => s.file === file);
      const entry = { file, name: nm, version: ver, author, code, active: true };
      if (exist >= 0) list[exist] = entry; else list.push(entry);
      // 单启用：其他全部取消
      list.forEach(s => { s.active = s.file === file; });
      try { writeStore(list); } catch (e) { return { ok: false, error: '本地存储失败（脚本过大？）' }; }
      const r = this._startScript(entry);
      return { ...r, file, list: this.getSources().list, lxStatus: this.status() };
    },
    switchSource(file) {
      const list = readStore();
      const entry = list.find(s => s.file === file);
      if (!entry) return { ok: false, error: '音源不存在: ' + file };
      list.forEach(s => { s.active = s.file === file; });
      writeStore(list);
      const r = this._startScript(entry);
      return { ...r, list: this.getSources().list, lxStatus: this.status() };
    },
    deleteSource(file) {
      let list = readStore();
      const entry = list.find(s => s.file === file);
      if (!entry) return { ok: false, error: '音源不存在: ' + file };
      list = list.filter(s => s.file !== file);
      writeStore(list);
      const wasActive = entry.active;
      this._lxSource = null; this._lxMeta = null;
      if (wasActive && list.length) {
        list[0].active = true;
        writeStore(list);
        this._startScript(list[0]);
      }
      return { ok: true, list: this.getSources().list, lxStatus: this.status() };
    },
    getSourceLogs() {
      try { return { logs: JSON.parse(root.localStorage.getItem(LOG_KEY) || '[]') }; }
      catch (e) { return { logs: [] }; }
    },

    /* ---------------- 健康信息 ---------------- */
    health() {
      return {
        ok: true, backend: 'ax-standalone', version: this.version,
        platforms: ['wy', 'kg', 'tx', 'kw', 'mg'],
        standalone: true, lan: null,
        sources: this.getSources().list,
        lxSource: this._lxMeta ? { name: this._lxMeta.name, version: this._lxMeta.version } : null,
        lxStatus: this.status()
      };
    }
  };

  root.AXEngine = Engine;
})(typeof self !== 'undefined' ? self : this);
