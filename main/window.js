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

// 托盘显示的播放状态（渲染层通过 tray:state 推送，这里缓存 + 防抖刷新菜单）
let trayState = { title: '', artist: '', playing: false, volume: null, muted: false, fx: 'none' };
let trayRefreshTimer = null;

const FX_LABELS = [
  ['none', '⚪ 无'],
  ['rain', '🌧 下雨'],
  ['snow', '❄ 下雪'],
  ['sakura', '🌸 樱花'],
  ['leaf', '🍂 落叶']
];

function getMainWindow() {
  return mainWindow;
}

function setQuitting(val) {
  isQuitting = !!val;
}

/** 渲染层推送播放状态：变化才防抖刷新托盘菜单 */
function setTrayState(s) {
  if (!s || typeof s !== 'object') return;
  const next = { ...trayState, ...s };
  if (JSON.stringify(next) === JSON.stringify(trayState)) return;
  trayState = next;
  clearTimeout(trayRefreshTimer);
  trayRefreshTimer = setTimeout(refreshTrayMenu, 150);
}

/** 托盘 → 渲染层控制指令 */
function sendTrayCmd(cmd) {
  if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('tray:cmd', cmd);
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
  const s = trayState;
  const hasSong = !!(s.title || s.artist);
  const songLabel = hasSong
    ? `${s.playing ? '▶' : '⏸'} ${s.title}${s.artist ? ' - ' + s.artist : ''}`
    : '♪ 暂无播放歌曲';
  const vol = (typeof s.volume === 'number') ? Math.max(0, Math.min(100, Math.round(s.volume))) : null;
  const volLabel = vol === null ? '音量' : (s.muted || vol === 0 ? `音量：静音` : `音量：${vol}%`);

  tray.setContextMenu(Menu.buildFromTemplate([
    { label: songLabel, enabled: false },
    { label: '⏮ 上一首', enabled: hasSong, click: () => sendTrayCmd('prev') },
    { label: s.playing ? '⏸ 暂停' : '⏵ 播放', enabled: hasSong, click: () => sendTrayCmd('playpause') },
    { label: '⏭ 下一首', enabled: hasSong, click: () => sendTrayCmd('next') },
    { type: 'separator' },
    {
      label: volLabel,
      submenu: [
        { label: '音量 +10%', click: () => sendTrayCmd('volume:+10') },
        { label: '音量 -10%', click: () => sendTrayCmd('volume:-10') },
        { label: s.muted ? '取消静音' : '静音', click: () => sendTrayCmd('volume:mute') }
      ]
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
    {
      label: '动态效果',
      submenu: FX_LABELS.map(([id, label]) => ({
        label,
        type: 'radio',
        checked: (s.fx || 'none') === id,
        click: () => sendTrayCmd('fx:' + id)
      }))
    },
    { type: 'separator' },
    {
      label: '设置',
      click: () => {
        if (mainWindow && !mainWindow.isDestroyed()) {
          mainWindow.show();
          mainWindow.focus();
        }
        sendTrayCmd('nav:settings');
      }
    },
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
  setTrayState,
  sendTrayCmd,
  createWindow,
  refreshTrayMenu,
  createTray,
  destroyTray
};
