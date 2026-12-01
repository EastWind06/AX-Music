const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('melody', {
  // 窗口控制
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
  // 应用版本号（设置页「关于软件」用，避免每次发版手改）
  appVersion: ipcRenderer.sendSync('app:version'),
  hideToTray: () => ipcRenderer.invoke('window:hide-to-tray'),
  quit: () => ipcRenderer.invoke('window:quit'),
  /** 主进程通知：用户点了窗口 ×（含 Alt+F4），弹出退出/托盘选择 */
  onCloseRequest: (cb) => ipcRenderer.on('window:close-request', () => cb()),

  // 数据
  getData: () => ipcRenderer.invoke('data:get'),
  saveData: (data) => ipcRenderer.invoke('data:save', data),
  saveDataSync: (data) => ipcRenderer.sendSync('data:save-sync', data),
  getDataPath: () => ipcRenderer.invoke('data:path'),

  // 音源
  apiStatus: () => ipcRenderer.invoke('api:status'),
  api: (path, query, method, body) => ipcRenderer.invoke('api:request', { path, query, method, body }),

  // LX 音源沙箱
  lxStatus: () => ipcRenderer.invoke('lx:status'),
  lxCall: (action, source, info) => ipcRenderer.invoke('lx:call', { action, source, info }),
  lxLogs: () => ipcRenderer.invoke('lx:logs'),

  // 洛雪内置搜索（renderer.js 模块）
  lxSearch: (keyword, source, limit) => ipcRenderer.invoke('lx:search', { keyword, source, limit }),
  lxLyric: (song) => ipcRenderer.invoke('lx:lyric', { song }),
  lxCover: (song) => ipcRenderer.invoke('lx:cover', { song }),
  lxSuggest: (keyword, history) => ipcRenderer.invoke('lx:suggest', { keyword, history }),
  lxCharts: () => ipcRenderer.invoke('lx:charts'),

  // 音源管理（导入 / 切换 / 移除 / 恢复）
  lxSourceList: () => ipcRenderer.invoke('lx:source:list'),
  lxSourceImport: () => ipcRenderer.invoke('lx:source:import'),
  lxSourceSwitch: (dir, file) => ipcRenderer.invoke('lx:source:switch', { dir, file }),
  lxSourceDelete: (dir, file) => ipcRenderer.invoke('lx:source:delete', { dir, file }),
  lxSourceRestore: () => ipcRenderer.invoke('lx:source:restore'),
  quitApp: () => ipcRenderer.invoke('app:quit'),
  checkUrl: (url) => ipcRenderer.invoke('net:checkUrl', url),
  /** 主进程通知：音源加载/切换完成后刷新界面状态 */
  onSourceReady: (cb) => ipcRenderer.on('lx:source-ready', () => cb()),

  // 内置多平台搜索
  searchMulti: (keyword, source, limit) => ipcRenderer.invoke('search:multi', { keyword, source, limit }),
  searchSources: () => ipcRenderer.invoke('search:sources'),

  // 歌单多平台（QQ 音乐 / 酷狗音乐）
  playlistSearch: (keyword, platform, limit) => ipcRenderer.invoke('playlist:search', { keyword, platform, limit }),
  playlistDetail: (id, platform) => ipcRenderer.invoke('playlist:detail', { id, platform }),
  /** 按 QQ 号拉取公开歌单（导入 QQ 音乐歌单用） */
  qqUserPlaylists: (uin) => ipcRenderer.invoke('playlist:qq-user', { uin }),

  // 歌手多平台（QQ 音乐 / 酷狗音乐）
  artistSearch: (keyword, platform, limit) => ipcRenderer.invoke('artist:search', { keyword, platform, limit }),
  artistSongs: (id, name, platform, limit) => ipcRenderer.invoke('artist:songs', { id, name, platform, limit }),
  artistAlbums: (id, platform, limit) => ipcRenderer.invoke('artist:albums', { id, platform, limit }),
  albumDetail: (id, platform) => ipcRenderer.invoke('album:detail', { id, platform }),

  // 桌面歌词窗口
  lyricOpen: () => ipcRenderer.invoke('lyric:open'),
  lyricClose: () => ipcRenderer.invoke('lyric:close'),
  lyricStatus: () => ipcRenderer.invoke('lyric:status'),
  /** 主界面 → 歌词窗口：歌词行、进度、歌曲信息 */
  lyricSync: (state) => ipcRenderer.send('lyric:sync', state),
  /** 歌词窗口 → 主界面：播放控制指令 */
  lyricCmd: (cmd) => ipcRenderer.send('lyric:cmd', cmd),
  // 锁定状态下把「鼠标正悬停在控制条上」告诉主进程，放开点击
  lyricLockHover: (ui) => ipcRenderer.send('lyric:lock-hover', ui),
  onLyricState: (cb) => ipcRenderer.on('lyric:state', (e, s) => cb(s)),
  onLyricCmd: (cb) => ipcRenderer.on('lyric:cmd', (e, c) => cb(c)),
  onLyricLock: (cb) => ipcRenderer.on('lyric:lock', (e, on) => cb(on)),
  onLyricOpened: (cb) => ipcRenderer.on('lyric:opened', () => cb()),
  onLyricClosed: (cb) => ipcRenderer.on('lyric:closed', () => cb()),

  // 托盘：渲染层推送播放状态（歌曲/播放中/音量/动态效果），主进程下发控制指令
  trayState: (s) => ipcRenderer.send('tray:state', s),
  onTrayCmd: (cb) => ipcRenderer.on('tray:cmd', (e, cmd) => cb(cmd)),

  // 日志：渲染层错误落盘到 app.log
  logWrite: (level, scope, line) => ipcRenderer.send('log:write', { level, scope, line }),

  // 外部链接
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url)
});
