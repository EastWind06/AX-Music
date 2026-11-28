/**
 * AX Music - Electron 主进程
 * 负责：窗口管理、在线音源服务、用户数据持久化、IPC 桥接
 */
const { app, BrowserWindow, ipcMain, Menu, shell, Tray, dialog } = require('electron');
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

/* ---------------- 系统托盘 ---------------- */
function createTray() {
  const icon = path.join(__dirname, 'build', 'icon.png');
  if (!fs.existsSync(icon)) return;
  try {
    tray = new Tray(icon);
    tray.setToolTip('AX Music');
    tray.setContextMenu(Menu.buildFromTemplate([
      { label: '显示主界面', click: () => { if (mainWindow && !mainWindow.isDestroyed()) { mainWindow.show(); mainWindow.focus(); } } },
      { type: 'separator' },
      { label: '退出 AX Music', click: () => { isQuitting = true; app.quit(); } }
    ]));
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
  ipcMain.handle('window:close', () => mainWindow && mainWindow.close());
  ipcMain.handle('window:hide-to-tray', () => { if (mainWindow && !mainWindow.isDestroyed()) mainWindow.hide(); return true; });
  ipcMain.handle('window:quit', () => { isQuitting = true; app.quit(); return true; });
  ipcMain.handle('window:isMaximized', () => !!mainWindow && mainWindow.isMaximized());

  ipcMain.handle('data:get', () => readData());
  ipcMain.handle('data:save', (e, data) => { writeData(data); return true; });
  // 同步保存：窗口关闭瞬间使用，保证退出前数据落盘
  ipcMain.on('data:save-sync', (e, data) => { try { writeData(data); } catch (err) {} e.returnValue = true; });
  ipcMain.handle('data:path', () => DATA_FILE);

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

  /* 听歌识曲：录音上传识别（主进程发起，自动走系统代理，无跨域问题） */
  ipcMain.handle('audio:recognize', async (event, { base64, mime, token }) => {
    const tk = String(token || process.env.AX_AUDD_TOKEN || '').trim();
    if (!tk) return { ok: false, code: 'no-token', error: '未配置识别服务 Token' };
    if (!base64) return { ok: false, code: 'no-audio', error: '没有录音数据' };
    let buf;
    try { buf = Buffer.from(String(base64).replace(/^data:[^,]+,/, ''), 'base64'); }
    catch (e) { return { ok: false, code: 'bad-audio', error: '录音数据异常' }; }
    if (buf.length < 2000) return { ok: false, code: 'too-short', error: '录音太短，请重新录制' };

    const boundary = '----AXMusicBoundary' + Date.now().toString(16);
    const head = (name, val) => Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="${name}"\r\n\r\n${val}\r\n`);
    const parts = [
      head('api_token', tk),
      head('return', 'apple_music,spotify'),
      Buffer.from(`--${boundary}\r\nContent-Disposition: form-data; name="audio"; filename="ax-sample.webm"\r\nContent-Type: ${mime || 'audio/webm'}\r\n\r\n`),
      buf,
      Buffer.from(`\r\n--${boundary}--\r\n`)
    ];
    const bodyBuf = Buffer.concat(parts);

    return await new Promise(resolve => {
      let done = false;
      const finish = v => { if (!done) { done = true; resolve(v); } };
      try {
        const { net } = require('electron');
        const req = net.request({ method: 'POST', url: 'https://api.audd.io/', redirect: 'follow' });
        req.setHeader('Content-Type', `multipart/form-data; boundary=${boundary}`);
        // Content-Length 交给 Chromium 自动计算，手动设置会触发 ERR_INVALID_ARGUMENT
        const timer = setTimeout(() => { try { req.abort(); } catch (e) {} finish({ ok: false, code: 'timeout', error: '识别超时，请检查网络或代理' }); }, 30000);
        req.on('response', res => {
          let data = '';
          res.on('data', chunk => { data += chunk.toString('utf8'); });
          res.on('end', () => {
            clearTimeout(timer);
            let j = null;
            try { j = JSON.parse(data); } catch (e) {}
            if (!j) return finish({ ok: false, code: 'bad-response', error: '识别服务返回异常' });
            if (j.status === 'success' && j.result) {
              const r = j.result;
              return finish({
                ok: true,
                result: {
                  title: r.title || '', artist: r.artist || '', album: r.album || '',
                  cover: (r.apple_music && r.apple_music.artwork && r.apple_music.artwork.url) || '',
                  timecode: r.timecode || '', songLink: r.song_link || ''
                }
              });
            }
            if (j.status === 'success') return finish({ ok: false, code: 'no-match', error: '没有听出来是哪首歌' });
            finish({ ok: false, code: 'service', error: (j.error && (j.error.error_message || j.error.message)) || '识别失败' });
          });
        });
        req.on('error', e => { clearTimeout(timer); finish({ ok: false, code: 'network', error: e.message }); });
        req.write(bodyBuf);
        req.end();
      } catch (e) {
        finish({ ok: false, code: 'exception', error: e.message });
      }
    });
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
  // 听歌识曲需要麦克风：放行 media 权限
  try {
    const { session } = require('electron');
    session.defaultSession.setPermissionRequestHandler((wc, permission, callback) => callback(true));
    session.defaultSession.setPermissionCheckHandler(() => true);
  } catch (e) {}
  registerIPC();
  startMusicApi();
  startLxSource();
  createWindow();
  createTray();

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
app.on('will-quit', () => { if (tray && !tray.isDestroyed()) tray.destroy(); });
