/**
 * AX Music - Electron 主进程入口
 * 职责：环境初始化、模块装配、全局快捷键与生命周期管理
 */
const { app, BrowserWindow, globalShortcut } = require('electron');
const path = require('path');

// 打包发行版使用独立数据目录 AX Music，与开发环境 (melody-music) 完全隔离
if (app.isPackaged) {
  app.setPath('userData', path.join(app.getPath('appData'), 'AX Music'));
}

const isDev = process.argv.includes('--dev');

const storage = require('./main/storage');
const lxManager = require('./main/lx-manager');
const lyricWin = require('./main/lyric-window');
const winMgr = require('./main/window');
const { registerIPC } = require('./main/ipc');

function registerLyricShortcut() {
  const lockToggle = () => {
    if (lyricWin.isOpen()) lyricWin.setLyricLock(!lyricWin.isLocked());
    else lyricWin.createLyricWindow();
  };
  const candidates = ['CommandOrControl+Alt+L', 'CommandOrControl+Shift+L', 'CommandOrControl+Alt+K'];
  for (const key of candidates) {
    try {
      if (globalShortcut.register(key, lockToggle)) return key;
      console.warn('[Shortcut] 注册失败（被占用）：', key);
    } catch (_) {
      console.warn('[Shortcut] 注册异常：', key);
    }
  }
  console.warn('[Shortcut] 所有解锁快捷键均不可用，请用托盘菜单解锁');
  return null;
}

app.whenReady().then(() => {
  storage.ensureDataDir();
  storage.migrateSourceSettings();

  lyricWin.init({
    getMainWindow: winMgr.getMainWindow,
    onStateChange: winMgr.refreshTrayMenu
  });

  lxManager.init({
    isDev,
    onSourceReady: () => {
      const mw = winMgr.getMainWindow();
      if (mw && !mw.isDestroyed()) mw.webContents.send('lx:source-ready');
    }
  });

  registerIPC();
  lxManager.startMusicApi();
  lxManager.startLxSource();
  winMgr.createWindow(isDev);
  winMgr.createTray();
  registerLyricShortcut();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) winMgr.createWindow(isDev);
  });
});

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

app.on('before-quit', () => { winMgr.setQuitting(true); });
app.on('will-quit', () => {
  globalShortcut.unregisterAll();
  winMgr.destroyTray();
});
