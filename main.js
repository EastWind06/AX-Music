/**
 * AX Music - Electron 主进程
 * 负责：窗口管理、在线音源服务、用户数据持久化、IPC 桥接
 */
const { app, BrowserWindow, ipcMain, Menu, shell, Tray, dialog, globalShortcut } = require('electron');
const path = require('path');
const fs = require('fs');

// 打包发行版使用独立数据目录 AX Music，与开发环境 (melody-music) 完全隔离：
// 确保发行包在任何机器上首次运行都是干净状态（不带任何用户数据与音源）
if (app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'AX Music'));
}

const USER_DATA_DIR = path.join(app.getPath('userData'), 'melody-data');
const DATA_FILE = path.join(USER_DATA_DIR, 'userdata.json');

let mainWindow = null;
let musicApi = null;
let lxSource = null;       // LX 音源沙箱实例
let lxMeta = null;         // LX 音源元数据
let tray = null;           // 系统托盘图标
let isQuitting = false;    // 区分「关闭窗口」与「真退出」，close 事件据此拦截
let isDev = process.argv.includes('--dev');

/* ---------------- 数据持久化 ---------------- */
function ensureDataDir() {
  if (!fs.existsSync(USER_DATA_DIR)) fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify({ events: [], favorites: [], playlists: [], settings: {} }, null, 2));
  }
}
function readData() {
  try { return JSON.parse(fs.readFileSync(DATA_FILE, 'utf8')); }
  catch (e) { return { events: [], favorites: [], playlists: [], settings: {} }; }
}
function writeData(data) {
  // 原子写入：先写临时文件再改名，避免写入中途崩溃导致文件损坏
  const tmp = DATA_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
  try { fs.renameSync(tmp, DATA_FILE); }
  catch (e) { fs.writeFileSync(DATA_FILE, JSON.stringify(data, null, 2)); fs.unlinkSync(tmp); }
}

/* 音源设置独立持久化：activeSource / disabledSources 必须与渲染进程的 userdata.json 隔离，
 * 否则渲染进程整份写回播放数据时会把切音源的选择覆盖回旧值（已知的「切换后弹回」bug 根因） */
const SOURCE_SETTINGS_FILE = path.join(app.getPath('userData'), 'source-settings.json');

function readSourceSettings() {
  try { return JSON.parse(fs.readFileSync(SOURCE_SETTINGS_FILE, 'utf8')); }
  catch (e) { return {}; }
}
function writeSourceSettings(s) {
  const tmp = SOURCE_SETTINGS_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(s, null, 2));
  try { fs.renameSync(tmp, SOURCE_SETTINGS_FILE); }
  catch (e) { fs.writeFileSync(SOURCE_SETTINGS_FILE, JSON.stringify(s, null, 2)); fs.unlinkSync(tmp); }
}

/** 旧版本音源设置存在 userdata.json 里，首次运行新版时迁移到独立文件 */
function migrateSourceSettings() {
  const cur = readSourceSettings();
  if (cur.activeSource !== undefined || (Array.isArray(cur.disabledSources) && cur.disabledSources.length)) return;
  const data = readData();
  const s = data.settings || {};
  if (s.activeSource !== undefined || (Array.isArray(s.disabledSources) && s.disabledSources.length)) {
    writeSourceSettings({
      activeSource: s.activeSource || null,
      disabledSources: Array.isArray(s.disabledSources) ? s.disabledSources : []
    });
    delete s.activeSource;
    delete s.disabledSources;
    writeData(data);
    console.log('[LXSource] 已迁移音源设置到独立文件 source-settings.json');
  }
}

/* ---------------- 在线音源 ---------------- */
function startMusicApi() {
  try {
    musicApi = require('NeteaseCloudMusicApi');
    console.log('[MusicAPI] loaded, functions:', Object.keys(musicApi).length);
  } catch (e) {
    console.error('[MusicAPI] failed to load:', e.message);
    musicApi = null;
  }
}

/* ---------------- LX 音源沙箱（支持多音源导入与切换） ---------------- */
const BUILTIN_SOURCES_DIR = path.join(__dirname, 'sources');
const USER_SOURCES_DIR = path.join(app.getPath('userData'), 'melody-sources');

function ensureSourceDirs() {
  if (!fs.existsSync(USER_SOURCES_DIR)) fs.mkdirSync(USER_SOURCES_DIR, { recursive: true });
}

/** 快速解析音源脚本头部元信息（不执行脚本） */
function parseSourceMeta(filePath) {
  try {
    const head = fs.readFileSync(filePath, 'utf8').slice(0, 60000);
    return {
      name: (head.match(/@name\s+(\S+)/) || [])[1] || path.basename(filePath, '.js'),
      version: (head.match(/@version\s+(\S+)/) || [])[1] || '',
      author: (head.match(/@author\s+(\S+)/) || [])[1] || ''
    };
  } catch (e) {
    return { name: path.basename(filePath, '.js'), version: '', author: '' };
  }
}

/** 被用户移除（隐藏）的内置音源列表 */
function getDisabledList() {
  const s = readSourceSettings().disabledSources;
  return Array.isArray(s) ? s : [];
}

/** 默认音源：优先内置 KH-测试音源.js，被隐藏则取第一个可用音源 */
function getDefaultSource() {
  const disabled = getDisabledList();
  const isDisabled = (dir, file) => disabled.some(d => d.dir === dir && d.file === file);
  if (!isDisabled('builtin', 'KH-测试音源.js') && fs.existsSync(path.join(BUILTIN_SOURCES_DIR, 'KH-测试音源.js'))) {
    return { dir: 'builtin', file: 'KH-测试音源.js' };
  }
  const dirs = [[BUILTIN_SOURCES_DIR, 'builtin'], [USER_SOURCES_DIR, 'user']];
  for (const [d, t] of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (f.toLowerCase().endsWith('.js') && !isDisabled(t, f)) return { dir: t, file: f };
    }
  }
  return null;
}

/** 扫描内置 + 用户导入的音源目录（过滤被移除的内置音源） */
function listSources() {
  const ss = readSourceSettings();
  const disabled = getDisabledList();
  const isDisabled = (dir, file) => disabled.some(d => d.dir === dir && d.file === file);
  let active = ss.activeSource || null;
  // 未保存过选择时，默认使用默认音源（与 startLxSource 的回退逻辑一致）
  if (!active) active = getDefaultSource();
  const out = [];
  const scan = (dir, dirType) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.js')) continue;
      if (isDisabled(dirType, f)) continue;
      const meta = parseSourceMeta(path.join(dir, f));
      out.push({
        dir: dirType, file: f,
        name: meta.name, version: meta.version, author: meta.author,
        active: !!active && active.dir === dirType && active.file === f
      });
    }
  };
  scan(BUILTIN_SOURCES_DIR, 'builtin');
  scan(USER_SOURCES_DIR, 'user');
  return out;
}

/** 音源未就绪时自动重载：网络抖动导致脚本 init 失败时无需重启软件 */
let _sourceReloadTimers = [];
let _sourceFailCount = 0;
function autoReloadSource() {
  scheduleSourceReload();
}
function scheduleSourceReload() {
  _sourceReloadTimers.forEach(clearTimeout);
  _sourceReloadTimers = [];
  if (_sourceFailCount >= 3) { console.error('[LXSource] 自动重载 3 次仍未就绪，停止重试'); return; }
  _sourceFailCount++;
  const n = _sourceFailCount;
  const timer = setTimeout(() => {
    if (lxSource && lxSource.ready()) { _sourceFailCount = 0; return; } // 已自行就绪
    console.log(`[LXSource] 音源未就绪，自动重载（第 ${n}/3 次）`);
    startLxSource();
  }, 6000 * n);
  _sourceReloadTimers.push(timer);
}

function startLxSource() {
  try {
    ensureSourceDirs();
    const { loadSource } = require('./lx-sandbox');
    let scriptPath = null;
    // 优先使用用户切换保存的音源（独立音源设置文件）
    const act = readSourceSettings().activeSource;
    if (act && act.file) {
      const dir = act.dir === 'user' ? USER_SOURCES_DIR : BUILTIN_SOURCES_DIR;
      const p = path.join(dir, path.basename(act.file));
      if (fs.existsSync(p)) scriptPath = p;
    }
    // 兜底：默认音源（跳过被移除的），并持久化选择以便列表正确标记
    if (!scriptPath) {
      const def = getDefaultSource();
      if (def) {
        scriptPath = path.join(def.dir === 'user' ? USER_SOURCES_DIR : BUILTIN_SOURCES_DIR, def.file);
        try {
          const ss = readSourceSettings();
          ss.activeSource = def;
          writeSourceSettings(ss);
        } catch (e) { /* 忽略持久化失败 */ }
      }
    }
    if (!scriptPath) { console.log('[LXSource] 未找到任何音源脚本'); lxSource = null; lxMeta = null; return; }
    lxSource = loadSource(scriptPath, line => {
      if (isDev) console.log('[LX]', line);
    });
    const meta = lxSource.getMeta();
    lxMeta = meta && meta.meta;
    console.log('[LXSource] 已加载:', lxMeta && lxMeta.name, 'v' + (lxMeta && lxMeta.version),
      '平台:', Object.keys((meta && meta.sources) || {}).join(','),
      '脚本:', path.basename(scriptPath));
    // 音源脚本初始化依赖网络（代理抖动/断网会导致 init 失败）：
    // 未就绪时自动重载，最多 3 次，避免「必须重启软件才能恢复」
    autoReloadSource();
    // 主动通知渲染进程：音源就绪后刷新底部状态/菜单（避免一直显示「未加载音源」）
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lx:source-ready');
  } catch (e) {
    console.error('[LXSource] 加载失败:', e.message);
    lxSource = null;
  }
}

/* ---------------- 窗口 ---------------- */
function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    backgroundColor: '#f5f6f8',
    show: false,
    icon: fs.existsSync(path.join(__dirname, 'build', 'icon.png'))
      ? path.join(__dirname, 'build', 'icon.png')
      : undefined,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  mainWindow.loadFile(path.join(__dirname, 'src', 'index.html'));
  mainWindow.once('ready-to-show', () => {
    mainWindow.show();
    if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });
  });
  // 点 × / Alt+F4 不直接退出：让渲染层弹出「最小化到托盘 / 退出」选择
  mainWindow.on('close', (e) => {
    if (!isQuitting && mainWindow && !mainWindow.isDestroyed()) {
      e.preventDefault();
      mainWindow.webContents.send('window:close-request');
    }
  });
  mainWindow.on('closed', () => { mainWindow = null; });
}

/* ---------------- 桌面歌词（透明置顶 · 可拖动） ---------------- */
let lyricWindow = null;
let lastLyricState = null;
let lyricBoundsTimer = null;
let lyricLocked = false;
let lyricLockShortcut = null;
const LYRIC_BOUNDS_FILE = path.join(app.getPath('userData'), 'lyric-window.json');

function readLyricBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(LYRIC_BOUNDS_FILE, 'utf8'));
    if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) return b;
  } catch (e) { /* 首次运行没有记录 */ }
  return null;
}
/** 保存的位置是否还在当前显示器范围内（拔掉副屏后避免歌词跑到看不见的地方） */
function boundsOnScreen(b) {
  try {
    const { screen } = require('electron');
    return screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return b.x >= a.x - 40 && b.x <= a.x + a.width - 200 && b.y >= a.y - 20 && b.y <= a.y + a.height - 60;
    });
  } catch (e) { return false; }
}

function saveLyricBounds() {
  if (!lyricWindow || lyricWindow.isDestroyed()) return;
  const b = lyricWindow.getBounds();
  try { fs.writeFileSync(LYRIC_BOUNDS_FILE, JSON.stringify({ x: b.x, y: b.y })); } catch (e) { /* 忽略 */ }
}

function createLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) { lyricWindow.showInactive(); return lyricWindow; }
  const { screen } = require('electron');
  const wa = screen.getPrimaryDisplay().workArea;
  const W = 900, H = 178;
  const raw = readLyricBounds();
  const saved = raw && boundsOnScreen(raw) ? raw : null;
  // 首次出现放在任务栏上方居中，之后沿用用户拖动的位置
  const x = saved ? saved.x : Math.round(wa.x + (wa.width - W) / 2);
  const y = saved ? saved.y : Math.round(wa.y + wa.height - H - 92);
  lyricWindow = new BrowserWindow({
    width: W, height: H, x, y,
    frame: false, transparent: true, backgroundColor: '#00000000',
    resizable: false, maximizable: false, minimizable: false, fullscreenable: false,
    skipTaskbar: true, hasShadow: false, alwaysOnTop: true, show: false,
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });
  // screen-saver 层级：全屏游戏/视频之上也能看见
  lyricWindow.setAlwaysOnTop(true, 'screen-saver');
  lyricWindow.loadFile(path.join(__dirname, 'src', 'lyric.html'));
  lyricWindow.once('ready-to-show', () => {
    if (!lyricWindow || lyricWindow.isDestroyed()) return;
    lyricWindow.showInactive();
    if (lastLyricState) lyricWindow.webContents.send('lyric:state', lastLyricState);
    // 从托盘菜单打开时主界面并不知道，通知它开始推送歌词
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:opened');
  });
  lyricWindow.on('moved', () => {
    clearTimeout(lyricBoundsTimer);
    lyricBoundsTimer = setTimeout(saveLyricBounds, 400);
  });
  lyricWindow.on('closed', () => {
    lyricWindow = null;
    lyricLocked = false;
    refreshTrayMenu();
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:closed');
  });
  refreshTrayMenu();
  return lyricWindow;
}

function closeLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.destroy();
  lyricWindow = null;
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:closed');
}

/** 锁定 = 鼠标穿透（不挡桌面操作），解锁用 Ctrl+Alt+L 或托盘菜单 */
function setLyricLock(on) {
  lyricLocked = !!on;
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.setIgnoreMouseEvents(lyricLocked, { forward: true });
    lyricWindow.webContents.send('lyric:lock', lyricLocked);
  }
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:lock', lyricLocked);
  refreshTrayMenu();
}

// 锁定 = 默认鼠标穿透；但悬停在控制条/按钮上时临时放开，保证锁定后仍可操作
ipcMain.on('lyric:lock-hover', (event, ui) => {
  if (process.env.AX_DEBUG_NET) console.log('[lyric] lock-hover', ui);
  if (!lyricLocked || !lyricWindow || lyricWindow.isDestroyed()) return;
  try { lyricWindow.setIgnoreMouseEvents(!ui, { forward: true }); } catch (e) {}
});

/* ---------------- 歌单多平台抓取（QQ 音乐 / 酷狗音乐） ---------------- */
const UA_PC = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0 Safari/537.36';
const UA_MB = 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_6 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/16.6 Mobile/15E148 Safari/604.1';

/** 简单 GET → JSON（走系统代理，自带超时与失败兜底） */
function httpJson(url, headers, timeout = 12000) {
  return new Promise(resolve => {
    let done = false;
    const finish = v => { if (!done) { done = true; resolve(v); } };
    try {
      const { net } = require('electron');
      const req = net.request({ method: 'GET', url, redirect: 'follow' });
      Object.entries(headers || {}).forEach(([k, v]) => req.setHeader(k, v));
      const timer = setTimeout(() => { try { req.abort(); } catch (e) { /* 已结束 */ } finish(null); }, timeout);
      req.on('response', res => {
        if (process.env.AX_DEBUG_NET) console.log('[netJson]', res.statusCode, String(url).slice(0, 90));
        const chunks = [];
        res.on('data', c => chunks.push(c));
        res.on('end', () => {
          clearTimeout(timer);
          const text = Buffer.concat(chunks).toString('utf8');
          if (process.env.AX_DEBUG_NET) console.log('[netJson] len', text.length, JSON.stringify(text.slice(0, 120)));
          try { finish(JSON.parse(text)); }
          catch (e) { finish(null); }
        });
      });
      req.on('error', (e) => { if (process.env.AX_DEBUG_NET) console.log('[netJson] error', e.message, String(url).slice(0, 80)); clearTimeout(timer); finish(null); });
      req.end();
    } catch (e) { finish(null); }
  });
}

function qqMusicu(req) {
  const payload = { comm: { ct: 19, cv: 1859, uin: '0' }, req };
  const url = 'https://u.y.qq.com/cgi-bin/musicu.fcg?data=' + encodeURIComponent(JSON.stringify(payload));
  return httpJson(url, { 'User-Agent': UA_PC, Referer: 'https://y.qq.com/' });
}

/** QQ 音乐歌单搜索 */
async function qqPlaylistSearch(keyword, limit) {
  const j = await qqMusicu({
    module: 'music.search.SearchCgiService',
    method: 'DoSearchForQQMusicDesktop',
    param: { query: keyword, search_type: 3, num_per_page: limit, page_num: 1 }
  });
  const body = j && j.req && j.req.data && j.req.data.body;
  const list = (body && body.songlist && body.songlist.list) || [];
  return list.map(p => ({
    id: String(p.dissid || p.dissId || ''),
    name: p.dissname || p.title || '未命名歌单',
    cover: String(p.imgurl || '').replace(/^http:/, 'https:'),
    description: (p.creator && p.creator.name) ? 'by ' + p.creator.name : '',
    count: p.song_count || 0,
    playCount: p.listennum || 0,
    platform: 'tx'
  })).filter(p => p.id);
}

/** QQ 音乐歌单详情 */
async function qqPlaylistDetail(id) {
  const j = await qqMusicu({
    module: 'music.srfDissInfo.aiDissInfo',
    method: 'uniform_get_Dissinfo',
    param: { disstid: Number(id) || id, enc_host_uin: '', tag: 1, userinfo: 1, song_begin: 0, song_num: 300 }
  });
  const data = (j && j.req && j.req.data) || {};
  const info = data.dirinfo || {};
  const songs = (data.songlist || []).map(s => ({
    id: s.mid || String(s.id || ''),
    title: s.name || s.title || '',
    artist: (s.singer || []).map(x => x.name).filter(Boolean).join(' / '),
    album: (s.album && s.album.name) || '',
    cover: (s.album && s.album.mid) ? 'https://y.qq.com/music/photo_new/T002R300x300M000' + s.album.mid + '.jpg' : '',
    duration: (s.interval || 0) * 1000,
    source: 'tx'
  })).filter(s => s.title);
  return {
    ok: songs.length > 0,
    name: info.title || '',
    cover: info.picurl ? String(info.picurl).replace(/^http:/, 'https:') : '',
    description: info.desc || (info.creator && info.creator.name ? 'by ' + info.creator.name : ''),
    songs
  };
}

/** 酷狗音乐歌单搜索 */
async function kgPlaylistSearch(keyword, limit) {
  const url = 'http://mobilecdn.kugou.com/api/v3/search/special?keyword=' + encodeURIComponent(keyword) +
    '&page=1&pagesize=' + limit + '&showtype=3';
  const j = await httpJson(url, { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
  const list = (j && j.data && j.data.info) || [];
  return list.map(p => ({
    id: String(p.specialid || ''),
    name: p.specialname || '未命名歌单',
    cover: String(p.imgurl || '').replace('{size}', '240').replace(/^http:/, 'https:'),
    description: p.nickname ? 'by ' + p.nickname : '',
    count: p.songcount || 0,
    playCount: p.playcount || 0,
    platform: 'kg'
  })).filter(p => p.id);
}

/** 酷狗音乐歌单详情（歌曲列表用移动端接口，支持分页；元信息用 plist 接口） */
async function kgPlaylistDetail(id) {
  const sid = encodeURIComponent(id);
  const metaRes = await httpJson('https://m.kugou.com/plist/list/' + sid + '?json=true',
    { 'User-Agent': UA_MB, Referer: 'https://m.kugou.com/' });
  const meta = (metaRes && metaRes.info && metaRes.info.list) || {};

  let raw = [];
  let total = 0;
  for (let page = 1; page <= 3; page++) {
    const j = await httpJson('http://mobilecdn.kugou.com/api/v3/special/song?specialid=' + sid +
      '&page=' + page + '&pagesize=100&version=8000',
      { 'User-Agent': UA_MB, Referer: 'http://m.kugou.com/' });
    const info = j && j.data && j.data.info;
    if (!info || !info.length) break;
    total = (j.data && j.data.total) || info.length;
    raw = raw.concat(info);
    if (raw.length >= Math.min(total, 200)) break;
  }

  const seen = new Set();
  const songs = raw.map(s => {
    // 酷狗返回 filename = "歌手 - 歌名"
    const fn = String(s.filename || '');
    const cut = fn.indexOf(' - ');
    const artist = cut > 0 ? fn.slice(0, cut) : '';
    const title = cut > 0 ? fn.slice(cut + 3) : fn;
    return {
      id: s.hash,
      title,
      artist,
      album: s.album_name || '',
      cover: '',
      duration: (s.duration || 0) * 1000,
      songmid: s.hash,
      source: 'kg'
    };
  }).filter(s => {
    if (!s.title || !s.id || seen.has(s.id)) return false;
    seen.add(s.id);
    return true;
  });

  return {
    ok: songs.length > 0,
    name: meta.specialname || '',
    cover: String(meta.imgurl || '').replace('{size}', '300').replace(/^http:/, 'https:'),
    description: (meta.tags || []).map(t => t.tagname).filter(Boolean).join(' · '),
    songs
  };
}

/* ---------------- 系统托盘 ---------------- */
function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const hasLyric = !!(lyricWindow && !lyricWindow.isDestroyed());
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: '显示主界面', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
    { type: 'separator' },
    {
      label: hasLyric ? (lyricLocked ? '解锁桌面歌词（可拖动）' : '锁定桌面歌词（鼠标穿透）') : '打开桌面歌词',
      click: () => {
        if (!hasLyric) { createLyricWindow(); return; }
        setLyricLock(!lyricLocked);
      }
    },
    { label: '关闭桌面歌词', enabled: hasLyric, click: () => closeLyricWindow() },
    { type: 'separator' },
    { label: '退出 AX Music', click: () => { isQuitting = true; app.quit(); } }
  ]));
}

function createTray() {
  // 打包时 build/ 不进 asar，托盘图标放在 src/ 下保证存在；开发环境回退 build/
  const icon = [path.join(__dirname, 'src', 'icon.png'), path.join(__dirname, 'build', 'icon.png')]
    .find(p => fs.existsSync(p));
  if (!icon) { console.error('[Tray] 找不到托盘图标，托盘未创建'); return; }
  try {
    tray = new Tray(icon);
    tray.setToolTip('AX Music');
    refreshTrayMenu();
    // 单击托盘图标直接恢复窗口
    tray.on('click', () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } });
  } catch (e) { console.error('[Tray] 初始化失败:', e.message); }
}

/* ---------------- IPC ---------------- */
function registerIPC() {
  ipcMain.handle('window:minimize', () => mainWindow && mainWindow.minimize());
  ipcMain.handle('window:maximize', () => {
    if (!mainWindow) return;
    if (mainWindow.isMaximized()) mainWindow.unmaximize(); else mainWindow.maximize();
  });
  ipcMain.on('app:version', (e) => { e.returnValue = app.getVersion(); });
  ipcMain.handle('window:close', () => mainWindow && mainWindow.close());
  ipcMain.handle('window:hide-to-tray', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide(); return true; });
  ipcMain.handle('window:quit', () => { isQuitting = true; app.quit(); return true; });
  ipcMain.handle('window:isMaximized', () => !!mainWindow && mainWindow.isMaximized());

  ipcMain.handle('data:get', () => readData());
  ipcMain.handle('data:save', (e, data) => { writeData(data); return true; });
  // 同步保存：窗口关闭瞬间使用，保证退出前数据落盘
  ipcMain.on('data:save-sync', (e, data) => { try { writeData(data); } catch (err) {} e.returnValue = true; });
  ipcMain.handle('data:path', () => DATA_FILE);

  /* 桌面歌词：开 / 关 / 状态 / 进度同步 / 控制指令 */
  ipcMain.handle('lyric:open', () => { createLyricWindow(); return true; });
  ipcMain.handle('lyric:close', () => { closeLyricWindow(); return true; });
  ipcMain.handle('lyric:status', () => !!(lyricWindow && !lyricWindow.isDestroyed()));
  ipcMain.on('lyric:sync', (event, state) => {
    lastLyricState = state;
    if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.webContents.send('lyric:state', state);
  });
  ipcMain.on('lyric:cmd', (event, cmd) => {
    if (cmd === 'close') { closeLyricWindow(); return; }
    if (cmd === 'lock') { setLyricLock(!lyricLocked); return; }
    if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('lyric:cmd', cmd);
  });

  /* 歌单多平台（QQ 音乐 / 酷狗音乐） */
  ipcMain.handle('playlist:search', async (event, { keyword, platform, limit }) => {
    try {
      const kw = String(keyword || '').trim();
      const n = Math.max(1, Math.min(50, Number(limit) || 24));
      if (!kw) return { ok: false, list: [] };
      if (platform === 'tx') return { ok: true, list: await qqPlaylistSearch(kw, n) };
      if (platform === 'kg') return { ok: true, list: await kgPlaylistSearch(kw, n) };
      return { ok: false, list: [] };
    } catch (err) {
      return { ok: false, list: [], error: err.message };
    }
  });
  ipcMain.handle('playlist:detail', async (event, { id, platform }) => {
    try {
      if (!id) return { ok: false, songs: [] };
      if (platform === 'tx') return await qqPlaylistDetail(id);
      if (platform === 'kg') return await kgPlaylistDetail(id);
      return { ok: false, songs: [] };
    } catch (err) {
      return { ok: false, songs: [], error: err.message };
    }
  });

  ipcMain.handle('api:status', () => !!musicApi);

  // LX 音源接口
  ipcMain.handle('lx:status', () => {
    const act = readSourceSettings().activeSource || null;
    return {
      ready: !!lxSource && lxSource.ready(),
      meta: lxMeta || null,
      active: act
    };
  });
  ipcMain.handle('lx:call', async (event, { action, source, info }) => {
    if (!lxSource) return { error: 'LX 音源未加载' };
    const _t = Date.now();
    try {
      const result = await lxSource.call(action, source, info);
      console.log(`[perf] lx:call ${action}/${source} ${Date.now() - _t}ms ok=${result ? 'y' : 'n'}`);
      return { result };
    } catch (err) {
      console.log(`[perf] lx:call ${action}/${source} ${Date.now() - _t}ms err=${err.message}`);
      return { error: err.message };
    }
  });
  ipcMain.handle('lx:logs', () => lxSource ? lxSource.getLogs() : []);

  // 校验播放链接是否可用（网易 outer/url 对 VIP 歌曲常返回 404）
  ipcMain.handle('net:checkUrl', async (e, url) => {
    try {
      const { lxRequest } = require('./lx-sandbox');
      return await new Promise(resolve => {
        let settled = false;
        const done = r => { if (!settled) { settled = true; resolve(r); } };
        const check = (u, redirects) => {
          if (redirects > 4) return done({ ok: false, reason: 'too many redirects' });
          lxRequest(u, { method: 'GET', timeout: 8000 }, (err, resp) => {
            if (err) return done({ ok: false, reason: err.message });
            const loc = resp.headers && (resp.headers.location || resp.headers.Location);
            if (resp.statusCode >= 300 && resp.statusCode < 400 && loc) return check(loc.startsWith('http') ? loc : new URL(u).origin + loc, redirects + 1);
            const ct = ((resp.headers && resp.headers['content-type']) || '').toLowerCase();
            // 404 页面 / 空 body 视为无效
            const ok = resp.statusCode < 400 && (ct.includes('audio') || ct.includes('octet-stream') || ct.includes('video') || (resp.body && resp.body.length > 1000 && !ct.includes('text/html')));
            done({ ok, statusCode: resp.statusCode, contentType: ct });
          });
        };
        check(url, 0);
      });
    } catch (err) {
      return { ok: false, reason: err.message };
    }
  });

  // 音源管理：列表 / 导入 / 切换 / 移除 / 恢复（参考洛雪音乐音源管理）
  ipcMain.handle('lx:source:list', () => ({ list: listSources(), disabledCount: getDisabledList().length }));
  ipcMain.handle('lx:source:import', async () => {
    try {
      ensureSourceDirs();
      const res = await dialog.showOpenDialog(mainWindow, {
        title: '导入 LX 音源脚本',
        filters: [{ name: 'LX 音源脚本', extensions: ['js'] }],
        properties: ['openFile', 'multiSelections']
      });
      if (res.canceled || !res.filePaths.length) return { imported: 0, list: listSources() };
      let imported = 0;
      for (const src of res.filePaths) {
        try {
          fs.copyFileSync(src, path.join(USER_SOURCES_DIR, path.basename(src)));
          imported++;
        } catch (e) { console.error('[LXSource] 导入失败:', src, e.message); }
      }
      return { imported, list: listSources() };
    } catch (err) {
      return { imported: 0, list: listSources(), error: err.message };
    }
  });
  ipcMain.handle('lx:source:switch', (e, { dir, file }) => {
    try {
      const safeFile = path.basename(String(file || ''));
      if (!safeFile.endsWith('.js')) return { ok: false, error: '非法音源文件' };
      const ss = readSourceSettings();
      ss.activeSource = { dir: dir === 'user' ? 'user' : 'builtin', file: safeFile };
      writeSourceSettings(ss);
      startLxSource();
      return { ok: true, ready: !!lxSource && lxSource.ready(), meta: lxMeta, list: listSources() };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  ipcMain.handle('lx:source:delete', (e, { dir, file }) => {
    try {
      const safeFile = path.basename(String(file || ''));
      if (dir === 'user') {
        // 用户导入的音源：直接删除文件
        const p = path.join(USER_SOURCES_DIR, safeFile);
        if (fs.existsSync(p)) fs.unlinkSync(p);
      } else {
        // 内置音源：加入隐藏列表（应用文件不可删除，移除后可随时恢复）
        const ss = readSourceSettings();
        const list = Array.isArray(ss.disabledSources) ? ss.disabledSources : [];
        if (!list.some(d => d.dir === 'builtin' && d.file === safeFile)) list.push({ dir: 'builtin', file: safeFile });
        ss.disabledSources = list;
        writeSourceSettings(ss);
      }
      // 若删除的正是当前使用的音源：清空选择，startLxSource 会自动回退到下一个可用音源
      const ss = readSourceSettings();
      const act = ss.activeSource;
      const removedIsActive = act && act.dir === (dir === 'user' ? 'user' : 'builtin') && act.file === safeFile;
      if (removedIsActive) {
        ss.activeSource = null;
        writeSourceSettings(ss);
        startLxSource();
      } else if (dir === 'builtin' && !act && safeFile === 'KH-测试音源.js') {
        // 默认音源被移除：重载以选下一个可用音源
        startLxSource();
      }
      return { ok: true, list: listSources(), disabledCount: getDisabledList().length };
    } catch (err) {
      return { ok: false, error: err.message };
    }
  });
  // 恢复被移除的内置音源
  ipcMain.handle('lx:source:restore', () => {
    const ss = readSourceSettings();
    ss.disabledSources = [];
    writeSourceSettings(ss);
    startLxSource();
    return { ok: true, list: listSources(), disabledCount: 0 };
  });

  // 洛雪 renderer.js 内置搜索模块（1:1 移植）
  ipcMain.handle('lx:search', async (event, { keyword, source, limit }) => {
    const _t = Date.now();
    try {
      const LXR = require('./lx-renderer-search');
      const res = await LXR.search(keyword, source || 'all', limit || 30);
      console.log(`[perf] lx:search ${source || 'all'} ${Date.now() - _t}ms`);
      return res;
    } catch (err) {
      return { songs: [], results: {}, errors: { main: err.message } };
    }
  });

  // 网易云热歌榜/新歌榜（推荐候选池 + 发现页）
  ipcMain.handle('lx:charts', async () => {
    try {
      const LXR = require('./lx-renderer-search');
      return await LXR.getCharts(100);
    } catch (err) {
      return { hot: [], new: [], updateTime: '', error: err.message };
    }
  });

  // 搜索联想词（输入框下拉建议）
  ipcMain.handle('lx:suggest', async (event, { keyword, history }) => {
    try {
      const S = require('./lx-suggest');
      return { list: await S.getSuggest(keyword, history || []) };
    } catch (err) {
      return { list: [] };
    }
  });

  // 按平台获取歌词（洛雪内置歌词模块）与封面补全
  ipcMain.handle('lx:lyric', async (event, { song }) => {
    try {
      const E = require('./lx-enrich');
      return { lyric: await E.getLyric(song || {}) };
    } catch (err) {
      return { lyric: '' };
    }
  });
  ipcMain.handle('lx:cover', async (event, { song }) => {
    try {
      const E = require('./lx-enrich');
      return { cover: await E.getCover(song || {}) };
    } catch (err) {
      return { cover: '' };
    }
  });

  // 内置多平台搜索（绕过官方 API 风控）
  ipcMain.handle('search:multi', async (event, { keyword, source, limit }) => {
    try {
      const SA = require('./search-api');
      return await SA.search(keyword, source || 'all', limit || 20);
    } catch (err) {
      return { songs: [], results: {}, errors: { main: err.message } };
    }
  });
  ipcMain.handle('search:sources', () => {
    const SA = require('./search-api');
    return SA.SOURCE_NAMES;
  });

  // 把 URL 路径风格映射到 NeteaseCloudMusicApi 的函数名
  const PATH_MAP = {
    '/search': 'search',
    '/personalized': 'personalized',
    '/playlist/detail': 'playlist_detail',
    '/song/url/v1': 'song_url_v1',
    '/music/url': 'music_url',
    '/lyric': 'lyric',
    '/top/list': 'top_list'
  };

  ipcMain.handle('api:request', async (event, { path: p, query = {}, method = 'GET', body = null }) => {
    if (!musicApi) return { code: 503, error: '音源未加载' };
    const fnName = PATH_MAP[p] || p.replace(/^\//, '').replace(/\//g, '_');
    const fn = musicApi[fnName];
    if (typeof fn !== 'function') return { code: 404, error: '未知接口: ' + fnName };
    try {
      const params = { ...query };
      // song_url_v1 等接口要求特定参数格式
      if (fnName === 'song_url_v1' || fnName === 'music_url') {
        if (typeof params.id === 'string') params.id = params.id.split(',').map(x => Number(x) || x);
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
      // NeteaseCloudMusicApi 函数返回 { status, body }，业务数据在 body 中
      if (result && typeof result === 'object' && 'body' in result && 'status' in result) {
        return result.body;
      }
      return result;
    } catch (err) {
      console.error('[MusicAPI] request error', p, err.message);
      return { code: 500, error: err.message };
    }
  });

  ipcMain.handle('shell:openExternal', (e, url) => shell.openExternal(url));
}

/* ---------------- 生命周期 ---------------- */
app.whenReady().then(async () => {
  ensureDataDir();
  migrateSourceSettings();
  registerIPC();
  startMusicApi();
  startLxSource();
  createWindow();
  createTray();
  // 桌面歌词锁定/解锁快捷键（锁定后控制条仍可点，靠它或托盘菜单解锁）
  // 主快捷键被占用时自动回退备选键，避免出现「锁定后解不开」
  const lockToggle = () => {
    if (lyricWindow && !lyricWindow.isDestroyed()) setLyricLock(!lyricLocked);
    else createLyricWindow();
  };
  const candidates = ['CommandOrControl+Alt+L', 'CommandOrControl+Shift+L', 'CommandOrControl+Alt+K'];
  for (const key of candidates) {
    try {
      if (globalShortcut.register(key, lockToggle)) { lyricLockShortcut = key; break; }
      console.warn('[Shortcut] 注册失败（被占用）：', key);
    } catch (e) { console.warn('[Shortcut] 注册异常：', key); }
  }
  if (!lyricLockShortcut) console.warn('[Shortcut] 所有解锁快捷键均不可用，请用托盘菜单解锁');

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

/* 用户协议拒绝退出 */
ipcMain.handle('app:quit', () => {
  isQuitting = true;
  app.quit();
});

// 系统级退出（任务管理器/托盘菜单）时放行窗口关闭
app.on('before-quit', () => { isQuitting = true; });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  if (tray && !tray.isDestroyed()) tray.destroy();
});
