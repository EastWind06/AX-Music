/**
 * 主窗口与系统托盘管理模块
 */
const { app, BrowserWindow, Menu, Tray } = require('electron');
const path = require('path');
const fs = require('fs');
const lyricWin = require('./lyric-window');

const ROOT_DIR = path.join(__dirname, '..');

let mainWindow = null;
let tray = null;
let isQuitting = false;

function getMainWindow() {
  return mainWindow;
}

function setQuitting(val) {
  isQuitting = !!val;
}

function createWindow(isDev) {
  mainWindow = new BrowserWindow({
    width: 1320,
    height: 840,
    minWidth: 1024,
    minHeight: 680,
    frame: false,
    backgroundColor: '#f5f6f8',
    show: false,
    icon: fs.existsSync(path.join(ROOT_DIR, 'build', 'icon.png'))
      ? path.join(ROOT_DIR, 'build', 'icon.png')
      : undefined,
    webPreferences: {
      preload: path.join(ROOT_DIR, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      webSecurity: false
    }
  });

  mainWindow.loadFile(path.join(ROOT_DIR, 'src', 'index.html'));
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
  return mainWindow;
}

function refreshTrayMenu() {
  if (!tray || tray.isDestroyed()) return;
  const hasLyric = lyricWin.isOpen();
  const locked = lyricWin.isLocked();
  tray.setContextMenu(Menu.buildFromTemplate([
    {
      label: '显示主界面',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
      }
    },
    { type: 'separator' },
    {
      label: hasLyric ? (locked ? '解锁桌面歌词（可拖动）' : '锁定桌面歌词（鼠标穿透）') : '打开桌面歌词',
      click: () => {
        if (!hasLyric) { lyricWin.createLyricWindow(); return; }
        lyricWin.setLyricLock(!locked);
      }
    },
    { label: '关闭桌面歌词', enabled: hasLyric, click: () => lyricWin.closeLyricWindow() },
    { type: 'separator' },
    { label: '退出 AX Music', click: () => { isQuitting = true; app.quit(); } }
  ]));
}

function createTray() {
  const icon = [path.join(ROOT_DIR, 'src', 'icon.png'), path.join(ROOT_DIR, 'build', 'icon.png')]
    .find(p => fs.existsSync(p));
  if (!icon) {
    console.error('[Tray] 找不到托盘图标，托盘未创建');
    return;
  }
  try {
    tray = new Tray(icon);
    tray.setToolTip('AX Music');
    refreshTrayMenu();
    tray.on('click', () => {
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.show();
        mainWindow.focus();
      }
    });
  } catch (e) {
    console.error('[Tray] 初始化失败:', e.message);
  }
}

function destroyTray() {
  if (tray && !tray.isDestroyed()) tray.destroy();
}

module.exports = {
  getMainWindow,
  setQuitting,
  createWindow,
  refreshTrayMenu,
  createTray,
  destroyTray
};
