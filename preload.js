const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('melody', {
  // 窗口控制
  minimize: () => ipcRenderer.invoke('window:minimize'),
  maximize: () => ipcRenderer.invoke('window:maximize'),
  close: () => ipcRenderer.invoke('window:close'),
  isMaximized: () => ipcRenderer.invoke('window:isMaximized'),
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

  // 听歌识曲：把录音（base64）交给主进程上传识别，绕过页面跨域限制
  recognizeAudio: (base64, mime, token) => ipcRenderer.invoke('audio:recognize', { base64, mime, token }),

  // 外部链接
  openExternal: (url) => ipcRenderer.invoke('shell:openExternal', url)
});
