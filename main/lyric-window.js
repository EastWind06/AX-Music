/**
 * 桌面歌词窗口管理模块
 * 负责透明置顶歌词窗的创建/关闭、位置记忆、鼠标穿透锁定、状态同步
 */
const { app, BrowserWindow, screen } = require('electron');
const path = require('path');
const fs = require('fs');

const ROOT_DIR = path.join(__dirname, '..');
const LYRIC_BOUNDS_FILE = path.join(app.getPath('userData'), 'lyric-window.json');

let lyricWindow = null;
let lastLyricState = null;
let lyricBoundsTimer = null;
let lyricLocked = false;
let _getMainWindow = () => null;
let _onStateChange = () => {};

function init(options = {}) {
  if (options.getMainWindow) _getMainWindow = options.getMainWindow;
  if (options.onStateChange) _onStateChange = options.onStateChange;
}

function readLyricBounds() {
  try {
    const b = JSON.parse(fs.readFileSync(LYRIC_BOUNDS_FILE, 'utf8'));
    if (b && Number.isFinite(b.x) && Number.isFinite(b.y)) return b;
  } catch (_) {}
  return null;
}

function boundsOnScreen(b) {
  try {
    return screen.getAllDisplays().some(d => {
      const a = d.workArea;
      return b.x >= a.x - 40 && b.x <= a.x + a.width - 200 && b.y >= a.y - 20 && b.y <= a.y + a.height - 60;
    });
  } catch (_) {
    return false;
  }
}

function saveLyricBounds() {
  if (!lyricWindow || lyricWindow.isDestroyed()) return;
  const b = lyricWindow.getBounds();
  try { fs.writeFileSync(LYRIC_BOUNDS_FILE, JSON.stringify({ x: b.x, y: b.y })); } catch (_) {}
}

function notifyMain(channel, payload) {
  const mainWindow = _getMainWindow();
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send(channel, payload);
  }
}

function createLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.showInactive();
    return lyricWindow;
  }
  const wa = screen.getPrimaryDisplay().workArea;
  const W = 900;
  const H = 178;
  const raw = readLyricBounds();
  const saved = raw && boundsOnScreen(raw) ? raw : null;
  const x = saved ? saved.x : Math.round(wa.x + (wa.width - W) / 2);
  const y = saved ? saved.y : Math.round(wa.y + wa.height - H - 92);

  lyricWindow = new BrowserWindow({
    width: W,
    height: H,
    x,
    y,
    frame: false,
    transparent: true,
    backgroundColor: '#00000000',
    resizable: false,
    maximizable: false,
    minimizable: false,
    fullscreenable: false,
    skipTaskbar: true,
    hasShadow: false,
    alwaysOnTop: true,
    show: false,
    webPreferences: {
      preload: path.join(ROOT_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false
    }
  });

  lyricWindow.setAlwaysOnTop(true, 'screen-saver');
  lyricWindow.loadFile(path.join(ROOT_DIR, 'src', 'lyric.html'));
  lyricWindow.once('ready-to-show', () => {
    if (!lyricWindow || lyricWindow.isDestroyed()) return;
    lyricWindow.showInactive();
    if (lastLyricState) lyricWindow.webContents.send('lyric:state', lastLyricState);
    notifyMain('lyric:opened');
  });
  lyricWindow.on('moved', () => {
    clearTimeout(lyricBoundsTimer);
    lyricBoundsTimer = setTimeout(saveLyricBounds, 400);
  });
  lyricWindow.on('closed', () => {
    lyricWindow = null;
    lyricLocked = false;
    _onStateChange();
    notifyMain('lyric:closed');
  });

  _onStateChange();
  return lyricWindow;
}

function closeLyricWindow() {
  if (lyricWindow && !lyricWindow.isDestroyed()) lyricWindow.destroy();
  lyricWindow = null;
  notifyMain('lyric:closed');
}

function setLyricLock(on) {
  lyricLocked = !!on;
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.setIgnoreMouseEvents(lyricLocked, { forward: true });
    lyricWindow.webContents.send('lyric:lock', lyricLocked);
  }
  notifyMain('lyric:lock', lyricLocked);
  _onStateChange();
}

function setLyricLockHover(ui) {
  if (process.env.AX_DEBUG_NET) console.log('[lyric] lock-hover', ui);
  if (!lyricLocked || !lyricWindow || lyricWindow.isDestroyed()) return;
  try { lyricWindow.setIgnoreMouseEvents(!ui, { forward: true }); } catch (_) {}
}

function syncLyricState(state) {
  lastLyricState = state;
  if (lyricWindow && !lyricWindow.isDestroyed()) {
    lyricWindow.webContents.send('lyric:state', state);
  }
}

function isOpen() {
  return !!(lyricWindow && !lyricWindow.isDestroyed());
}

function isLocked() {
  return lyricLocked;
}

module.exports = {
  init,
  createLyricWindow,
  closeLyricWindow,
  setLyricLock,
  setLyricLockHover,
  syncLyricState,
  isOpen,
  isLocked
};
