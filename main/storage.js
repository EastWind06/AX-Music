/**
 * 主进程数据持久化模块
 * 负责 userdata.json 与独立 source-settings.json 的原子读写与旧版迁移
 */
const { app } = require('electron');
const path = require('path');
const fs = require('fs');

const USER_DATA_DIR = path.join(app.getPath('userData'), 'melody-data');
const DATA_FILE = path.join(USER_DATA_DIR, 'userdata.json');
const SOURCE_SETTINGS_FILE = path.join(app.getPath('userData'), 'source-settings.json');
const DEFAULT_USER_DATA = { events: [], favorites: [], playlists: [], settings: {} };

/** 原子写入 JSON，避免写入中途崩溃损坏文件 */
function writeJsonAtomic(filePath, data) {
  const json = JSON.stringify(data, null, 2);
  const tmp = filePath + '.tmp';
  fs.writeFileSync(tmp, json);
  try {
    fs.renameSync(tmp, filePath);
  } catch (e) {
    fs.writeFileSync(filePath, json);
    try { fs.unlinkSync(tmp); } catch (_) {}
  }
}

function readJsonSafe(filePath, fallback) {
  try {
    return JSON.parse(fs.readFileSync(filePath, 'utf8'));
  } catch (e) {
    return typeof fallback === 'function' ? fallback() : { ...fallback };
  }
}

function ensureDataDir() {
  if (!fs.existsSync(USER_DATA_DIR)) fs.mkdirSync(USER_DATA_DIR, { recursive: true });
  if (!fs.existsSync(DATA_FILE)) {
    fs.writeFileSync(DATA_FILE, JSON.stringify(DEFAULT_USER_DATA, null, 2));
  }
}

function readData() {
  return readJsonSafe(DATA_FILE, () => ({ ...DEFAULT_USER_DATA, events: [], favorites: [], playlists: [], settings: {} }));
}

function writeData(data) {
  writeJsonAtomic(DATA_FILE, data);
}

function readSourceSettings() {
  return readJsonSafe(SOURCE_SETTINGS_FILE, {});
}

function writeSourceSettings(settings) {
  writeJsonAtomic(SOURCE_SETTINGS_FILE, settings);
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

module.exports = {
  USER_DATA_DIR,
  DATA_FILE,
  ensureDataDir,
  readData,
  writeData,
  readSourceSettings,
  writeSourceSettings,
  migrateSourceSettings
};
