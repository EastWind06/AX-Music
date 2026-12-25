/**
 * 主进程 IPC 注册中心
 * 统一桥接窗口控制、数据持久化、桌面歌词、多平台抓取、LX 音源与在线 API
 */
const { app, ipcMain, shell } = require('electron');
const fs = require('fs');
const path = require('path');
const storage = require('./storage');
const lxManager = require('./lx-manager');
const platformFetch = require('./platform-fetch');
const lyricWin = require('./lyric-window');
const winMgr = require('./window');

const ROOT_DIR = path.join(__dirname, '..');

const API_PATH_MAP = {
  '/search': 'search',
  '/personalized': 'personalized',
  '/playlist/detail': 'playlist_detail',
  '/song/url/v1': 'song_url_v1',
  '/music/url': 'music_url',
  '/lyric': 'lyric',
  '/top/list': 'top_list'
};

/** 包装异步 IPC 处理，统一异常返回格式 */
function safeHandle(channel, fallback, handler) {
  ipcMain.handle(channel, async (event, payload) => {
    try {
      return await handler(event, payload);
    } catch (err) {
      return { ...fallback, error: err.message };
    }
  });
}

function registerIPC() {
  /* ---------------- 窗口与生命周期 ---------------- */
  ipcMain.handle('window:minimize', () => {
    const mw = winMgr.getMainWindow();
    if (mw) mw.minimize();
  });
  ipcMain.handle('window:maximize', () => {
    const mw = winMgr.getMainWindow();
    if (!mw) return;
    if (mw.isMaximized()) mw.unmaximize(); else mw.maximize();
  });
  ipcMain.on('app:version', (e) => { e.returnValue = app.getVersion(); });
  ipcMain.handle('window:close', () => {
    const mw = winMgr.getMainWindow();
    if (mw) mw.close();
  });
  ipcMain.handle('window:hide-to-tray', () => {
    const mw = winMgr.getMainWindow();
    if (mw && !mw.isDestroyed()) mw.hide();
    return true;
  });
  ipcMain.handle('window:quit', () => { winMgr.setQuitting(true); app.quit(); return true; });
  ipcMain.handle('app:quit', () => { winMgr.setQuitting(true); app.quit(); });
  ipcMain.handle('window:isMaximized', () => {
    const mw = winMgr.getMainWindow();
    return !!mw && mw.isMaximized();
  });

  /* ---------------- 数据持久化 ---------------- */
  ipcMain.handle('data:get', () => storage.readData());
  ipcMain.handle('data:save', (e, data) => { storage.writeData(data); return true; });
  ipcMain.on('data:save-sync', (e, data) => { try { storage.writeData(data); } catch (_) {} e.returnValue = true; });
  ipcMain.handle('data:path', () => storage.DATA_FILE);

  /* ---------------- 桌面歌词 ---------------- */
  ipcMain.handle('lyric:open', () => { lyricWin.createLyricWindow(); return true; });
  ipcMain.handle('lyric:close', () => { lyricWin.closeLyricWindow(); return true; });
  ipcMain.handle('lyric:status', () => lyricWin.isOpen());
  ipcMain.on('lyric:sync', (event, state) => lyricWin.syncLyricState(state));
  ipcMain.on('lyric:lock-hover', (event, ui) => lyricWin.setLyricLockHover(ui));
  ipcMain.on('lyric:cmd', (event, cmd) => {
    if (cmd === 'close') { lyricWin.closeLyricWindow(); return; }
    if (cmd === 'lock') { lyricWin.setLyricLock(!lyricWin.isLocked()); return; }
    const mw = winMgr.getMainWindow();
    if (mw && !mw.isDestroyed()) mw.webContents.send('lyric:cmd', cmd);
  });

  /* ---------------- 托盘状态同步 ---------------- */
  ipcMain.on('tray:state', (event, s) => winMgr.setTrayState(s));

  /* ---------------- 歌单多平台（QQ / 酷狗） ---------------- */
  safeHandle('playlist:search', { ok: false, list: [] }, async (e, { keyword, platform, limit }) => {
    const kw = String(keyword || '').trim();
    const n = Math.max(1, Math.min(50, Number(limit) || 24));
    if (!kw) return { ok: false, list: [] };
    if (platform === 'tx') return { ok: true, list: await platformFetch.qqPlaylistSearch(kw, n) };
    if (platform === 'kg') return { ok: true, list: await platformFetch.kgPlaylistSearch(kw, n) };
    return { ok: false, list: [] };
  });

  safeHandle('playlist:detail', { ok: false, songs: [] }, async (e, { id, platform }) => {
    if (!id) return { ok: false, songs: [] };
    if (platform === 'tx') return await platformFetch.qqPlaylistDetail(id);
    if (platform === 'kg') return await platformFetch.kgPlaylistDetail(id);
    return { ok: false, songs: [] };
  });

  safeHandle('playlist:qq-user', { ok: false, list: [] }, async (e, { uin }) => {
    const q = String(uin || '').trim();
    if (!/^\d{4,12}$/.test(q)) return { ok: false, list: [], error: 'QQ 号格式不对（5-12 位数字）' };
    return await platformFetch.qqUserPlaylists(q);
  });

  /* ---------------- 歌手与专辑多平台（QQ / 酷狗） ---------------- */
  safeHandle('artist:search', { ok: false, list: [] }, async (e, { keyword, platform, limit }) => {
    const kw = String(keyword || '').trim();
    const n = Math.max(1, Math.min(50, Number(limit) || 30));
    if (!kw) return { ok: false, list: [] };
    if (platform === 'tx') return { ok: true, list: await platformFetch.qqArtistSearch(kw, n) };
    if (platform === 'kg') return { ok: true, list: await platformFetch.kgArtistSearch(kw, n) };
    return { ok: false, list: [] };
  });

  safeHandle('artist:songs', { ok: false, list: [] }, async (e, { id, name, platform, limit }) => {
    const n = Math.max(1, Math.min(60, Number(limit) || 50));
    if (platform === 'tx') return { ok: true, list: await platformFetch.qqArtistSongs(id, name || '', n) };
    if (platform === 'kg') return { ok: true, list: await platformFetch.kgArtistSongs(id, n) };
    return { ok: false, list: [] };
  });

  safeHandle('artist:albums', { ok: false, list: [] }, async (e, { id, platform, limit }) => {
    const n = Math.max(1, Math.min(80, Number(limit) || 60));
    if (platform === 'tx') return { ok: true, list: await platformFetch.qqArtistAlbums(id, n) };
    if (platform === 'kg') return { ok: true, list: await platformFetch.kgArtistAlbums(id, n) };
    return { ok: false, list: [] };
  });

  safeHandle('album:detail', { ok: false, songs: [] }, async (e, { id, platform }) => {
    if (!id) return { ok: false, songs: [] };
    if (platform === 'tx') return await platformFetch.qqAlbumDetail(id);
    if (platform === 'kg') return await platformFetch.kgAlbumDetail(id);
    return { ok: false, songs: [] };
  });

  /* ---------------- 音源与 LX 沙箱 ---------------- */
  ipcMain.handle('api:status', () => !!lxManager.getMusicApi());
  ipcMain.handle('lx:status', () => lxManager.getStatus());
  ipcMain.handle('lx:call', (e, { action, source, info }) => lxManager.callLx(action, source, info));
  ipcMain.handle('lx:logs', () => lxManager.getLogs());

  ipcMain.handle('net:checkUrl', async (e, url) => {
    try {
      const { lxRequest } = require(path.join(ROOT_DIR, 'lx-sandbox'));
      return await new Promise(resolve => {
        let settled = false;
        const done = r => { if (!settled) { settled = true; resolve(r); } };
        const check = (u, redirects) => {
          if (redirects > 4) return done({ ok: false, reason: 'too many redirects' });
          lxRequest(u, { method: 'GET', timeout: 8000 }, (err, resp) => {
            if (err) return done({ ok: false, reason: err.message });
            const loc = resp.headers && (resp.headers.location || resp.headers.Location);
            if (resp.statusCode >= 300 && resp.statusCode < 400 && loc) {
              return check(loc.startsWith('http') ? loc : new URL(u).origin + loc, redirects + 1);
            }
            const ct = ((resp.headers && resp.headers['content-type']) || '').toLowerCase();
            const ok = resp.statusCode < 400 && (
              ct.includes('audio') || ct.includes('octet-stream') || ct.includes('video') ||
              (resp.body && resp.body.length > 1000 && !ct.includes('text/html'))
            );
            done({ ok, statusCode: resp.statusCode, contentType: ct, finalUrl: u });
          });
        };
        check(url, 0);
      });
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  });

  ipcMain.handle('lx:source:list', () => ({ list: lxManager.listSources(), disabledCount: lxManager.getDisabledList().length }));
  ipcMain.handle('lx:source:import', () => lxManager.importSources(winMgr.getMainWindow()));
  ipcMain.handle('lx:source:switch', (e, { dir, file }) => lxManager.switchSource(dir, file));
  ipcMain.handle('lx:source:delete', (e, { dir, file }) => lxManager.deleteSource(dir, file));
  ipcMain.handle('lx:source:restore', () => lxManager.restoreSources());

  /* ---------------- 洛雪内置搜索 / 榜单 / 联想 / 词图 ---------------- */
  ipcMain.handle('lx:search', async (e, { keyword, source, limit }) => {
    const t = Date.now();
    try {
      const LXR = require(path.join(ROOT_DIR, 'lx-renderer-search'));
      const res = await LXR.search(keyword, source || 'all', limit || 30);
      console.log(`[perf] lx:search ${source || 'all'} ${Date.now() - t}ms`);
      return res;
    } catch (err) {
      return { songs: [], results: {}, errors: { main: err.message } };
    }
  });

  ipcMain.handle('lx:charts', async () => {
    try {
      return await require(path.join(ROOT_DIR, 'lx-renderer-search')).getCharts(100);
    } catch (err) {
      return { hot: [], new: [], updateTime: '', error: err.message };
    }
  });

  ipcMain.handle('lx:suggest', async (e, { keyword, history }) => {
    try {
      return { list: await require(path.join(ROOT_DIR, 'lx-suggest')).getSuggest(keyword, history || []) };
    } catch (_) {
      return { list: [] };
    }
  });

  ipcMain.handle('lx:lyric', async (e, { song }) => {
    try {
      return { lyric: await require(path.join(ROOT_DIR, 'lx-enrich')).getLyric(song || {}) };
    } catch (_) {
      return { lyric: '' };
    }
  });

  ipcMain.handle('lx:cover', async (e, { song }) => {
    try {
      return { cover: await require(path.join(ROOT_DIR, 'lx-enrich')).getCover(song || {}) };
    } catch (_) {
      return { cover: '' };
    }
  });

  ipcMain.handle('search:multi', async (e, { keyword, source, limit }) => {
    try {
      return await require(path.join(ROOT_DIR, 'search-api')).search(keyword, source || 'all', limit || 20);
    } catch (err) {
      return { songs: [], results: {}, errors: { main: err.message } };
    }
  });

  ipcMain.handle('search:sources', () => require(path.join(ROOT_DIR, 'search-api')).SOURCE_NAMES);

  /* ---------------- NeteaseCloudMusicApi 通用代理 ---------------- */
  ipcMain.handle('api:request', async (e, { path: p, query = {} }) => {
    const musicApi = lxManager.getMusicApi();
    if (!musicApi) return { code: 503, error: '音源未加载' };
    const fnName = API_PATH_MAP[p] || p.replace(/^\//, '').replace(/\//g, '_');
    const fn = musicApi[fnName];
    if (typeof fn !== 'function') return { code: 404, error: '未知接口: ' + fnName };
    try {
      const params = { ...query };
      if ((fnName === 'song_url_v1' || fnName === 'music_url') && typeof params.id === 'string') {
        params.id = params.id.split(',').map(x => Number(x) || x);
      }
      if (fnName === 'playlist_detail' || fnName === 'lyric' || fnName === 'top_list') {
        params.id = Number(params.id);
        if (fnName === 'top_list') params.idx = Number(params.idx);
      }
      if (fnName === 'search') {
        params.limit = Number(params.limit) || 30;
        params.type = Number(params.type) || 1;
        params.offset = Number(params.offset) || 0;
      }
      if (!params.cookie) params.cookie = {};
      const result = await fn(params);
      if (result && typeof result === 'object' && 'body' in result && 'status' in result) {
        return result.body;
      }
      return result;
    } catch (err) {
      console.error('[MusicAPI] request error', p, err.message);
      return { code: 500, error: err.message };
    }
  });

  // 渲染层日志落盘到 app.log（打包版写入 userData 避免 app.asar 只读失败；环形超过 1MB 截断保留后半段）
  ipcMain.on('log:write', (e, { level, scope, line }) => {
    try {
      const logDir = app.isPackaged ? app.getPath('userData') : ROOT_DIR;
      if (!fs.existsSync(logDir)) fs.mkdirSync(logDir, { recursive: true });
      const logPath = path.join(logDir, 'app.log');
      const text = String(line || '').slice(0, 1000) + '\n';
      if (fs.existsSync(logPath) && fs.statSync(logPath).size > 1024 * 1024) {
        const prev = fs.readFileSync(logPath, 'utf8');
        fs.writeFileSync(logPath, prev.slice(-512 * 1024));
      }
      fs.appendFileSync(logPath, text);
    } catch (err) { /* 日志写入失败不影响主流程 */ }
  });

  ipcMain.handle('shell:openExternal', (e, url) => {
    try {
      const parsed = new URL(String(url || ''));
      if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
        console.warn('[Security] 拦截非法外链协议:', parsed.protocol);
        return false;
      }
      return shell.openExternal(parsed.toString());
    } catch (_) {
      return false;
    }
  });
}

module.exports = { registerIPC };
