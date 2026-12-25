/**
 * 音源与 NeteaseCloudMusicApi 管理模块
 * 负责在线 API 加载、LX 音源沙箱加载、自动重试、导入/切换/移除/恢复
 */
const { app, dialog } = require('electron');
const path = require('path');
const fs = require('fs');
const { readSourceSettings, writeSourceSettings } = require('./storage');

const ROOT_DIR = path.join(__dirname, '..');
const BUILTIN_SOURCES_DIR = path.join(ROOT_DIR, 'sources');
const USER_SOURCES_DIR = path.join(app.getPath('userData'), 'melody-sources');

let musicApi = null;
let lxSource = null;
let lxMeta = null;
let _backupSources = new Map(); // 备用音源懒加载缓存（"dir:file" -> sandbox | null）
let _backupFailStats = new Map(); // 备用音源熔断状态（"dir:file" -> { fails, cooldownUntil }）
let _sourceReloadTimers = [];
let _sourceFailCount = 0;
let _onSourceReady = null;
let _isDev = false;

function init(options = {}) {
  _onSourceReady = options.onSourceReady || null;
  _isDev = !!options.isDev;
}

function startMusicApi() {
  try {
    musicApi = require('NeteaseCloudMusicApi');
    console.log('[MusicAPI] loaded, functions:', Object.keys(musicApi).length);
  } catch (e) {
    console.error('[MusicAPI] failed to load:', e.message);
    musicApi = null;
  }
}

function getMusicApi() {
  return musicApi;
}

function ensureSourceDirs() {
  if (!fs.existsSync(USER_SOURCES_DIR)) fs.mkdirSync(USER_SOURCES_DIR, { recursive: true });
}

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

function getDisabledList() {
  const s = readSourceSettings().disabledSources;
  return Array.isArray(s) ? s : [];
}

function isSourceDisabled(disabled, dir, file) {
  return disabled.some(d => d.dir === dir && d.file === file);
}

function getDefaultSource() {
  const disabled = getDisabledList();
  if (!isSourceDisabled(disabled, 'builtin', 'KH-测试音源.js') && fs.existsSync(path.join(BUILTIN_SOURCES_DIR, 'KH-测试音源.js'))) {
    return { dir: 'builtin', file: 'KH-测试音源.js' };
  }
  const dirs = [[BUILTIN_SOURCES_DIR, 'builtin'], [USER_SOURCES_DIR, 'user']];
  for (const [d, t] of dirs) {
    if (!fs.existsSync(d)) continue;
    for (const f of fs.readdirSync(d)) {
      if (f.toLowerCase().endsWith('.js') && !isSourceDisabled(disabled, t, f)) return { dir: t, file: f };
    }
  }
  return null;
}

function listSources() {
  const ss = readSourceSettings();
  const disabled = getDisabledList();
  const active = ss.activeSource || getDefaultSource();
  const out = [];
  const scan = (dir, dirType) => {
    if (!fs.existsSync(dir)) return;
    for (const f of fs.readdirSync(dir)) {
      if (!f.toLowerCase().endsWith('.js')) continue;
      if (isSourceDisabled(disabled, dirType, f)) continue;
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

function scheduleSourceReload() {
  _sourceReloadTimers.forEach(clearTimeout);
  _sourceReloadTimers = [];
  if (_sourceFailCount >= 3) {
    console.error('[LXSource] 自动重载 3 次仍未就绪，停止重试');
    return;
  }
  _sourceFailCount++;
  const n = _sourceFailCount;
  const timer = setTimeout(() => {
    if (lxSource && lxSource.ready()) { _sourceFailCount = 0; return; }
    console.log(`[LXSource] 音源未就绪，自动重载（第 ${n}/3 次）`);
    startLxSource();
  }, 6000 * n);
  _sourceReloadTimers.push(timer);
}

function startLxSource() {
  const result = { ok: false, ready: false, meta: null, error: '' };
  _backupSources.clear();
  try {
    ensureSourceDirs();
    const { loadSource } = require(path.join(ROOT_DIR, 'lx-sandbox'));
    let scriptPath = null;
    const act = readSourceSettings().activeSource;
    if (act && act.file) {
      const dir = act.dir === 'user' ? USER_SOURCES_DIR : BUILTIN_SOURCES_DIR;
      const p = path.join(dir, path.basename(act.file));
      if (fs.existsSync(p)) scriptPath = p;
    }
    if (!scriptPath) {
      const def = getDefaultSource();
      if (def) {
        scriptPath = path.join(def.dir === 'user' ? USER_SOURCES_DIR : BUILTIN_SOURCES_DIR, def.file);
        try {
          const ss = readSourceSettings();
          ss.activeSource = def;
          writeSourceSettings(ss);
        } catch (_) {}
      }
    }
    if (!scriptPath) {
      console.log('[LXSource] 未找到任何音源脚本');
      lxSource = null;
      lxMeta = null;
      result.error = '未找到任何音源脚本';
      return result;
    }
    lxSource = loadSource(scriptPath, line => {
      if (_isDev) console.log('[LX]', line);
    });
    const meta = lxSource.getMeta();
    lxMeta = meta && meta.meta;
    result.ok = true;
    result.ready = lxSource.ready();
    result.meta = lxMeta;
    console.log('[LXSource] 已加载:', lxMeta && lxMeta.name, 'v' + (lxMeta && lxMeta.version),
      '平台:', Object.keys((meta && meta.sources) || {}).join(','),
      '脚本:', path.basename(scriptPath));
    scheduleSourceReload();
    if (_onSourceReady) _onSourceReady();
  } catch (e) {
    console.error('[LXSource] 加载失败:', e.message);
    lxSource = null;
    lxMeta = null;
    result.error = e.message;
    scheduleSourceReload();
  }
  return result;
}

function getStatus() {
  const act = readSourceSettings().activeSource || null;
  return {
    ready: !!lxSource && lxSource.ready(),
    meta: lxMeta || null,
    active: act
  };
}

/** 懒加载备用音源沙箱（仅在主音源取流失败时触发） */
function getBackupSource(dirType, file) {
  const key = `${dirType}:${file}`;
  if (_backupSources.has(key)) return _backupSources.get(key);
  try {
    const { loadSource } = require(path.join(ROOT_DIR, 'lx-sandbox'));
    const dir = dirType === 'user' ? USER_SOURCES_DIR : BUILTIN_SOURCES_DIR;
    const scriptPath = path.join(dir, path.basename(file));
    if (!fs.existsSync(scriptPath)) {
      _backupSources.set(key, null);
      return null;
    }
    const inst = loadSource(scriptPath, line => {
      if (_isDev) console.log(`[LX-Backup:${file}]`, line);
    });
    _backupSources.set(key, inst);
    return inst;
  } catch (e) {
    console.warn('[LXSource] 备用音源加载失败:', file, e.message);
    _backupSources.set(key, null);
    return null;
  }
}

/** 等待异步初始化的备用音源就绪（最多等待 maxMs） */
async function waitBackupReady(inst, maxMs = 1200) {
  if (!inst) return false;
  if (inst.ready()) return true;
  const deadline = Date.now() + maxMs;
  while (Date.now() < deadline) {
    await new Promise(r => setTimeout(r, 120));
    if (inst.ready()) return true;
  }
  return inst.ready();
}

function normalizeAudioUrl(res) {
  if (typeof res !== 'string') return '';
  const u = res.trim();
  if (u.startsWith('http://') || u.startsWith('https://')) return u;
  if (u.startsWith('//')) return 'https:' + u;
  return '';
}

async function callLx(action, source, info) {
  if (!lxSource) return { error: 'LX 音源未加载' };
  const t = Date.now();
  let lastErr = '';
  try {
    const result = await lxSource.call(action, source, info);
    if (action !== 'musicUrl') {
      console.log(`[perf] lx:call ${action}/${source} ${Date.now() - t}ms ok=y`);
      return { result };
    }
    const norm = normalizeAudioUrl(result);
    console.log(`[perf] lx:call ${action}/${source} ${Date.now() - t}ms ok=${norm ? 'y' : 'n'}`);
    if (norm) return { result: norm };
  } catch (err) {
    lastErr = err.message;
    console.log(`[perf] lx:call ${action}/${source} ${Date.now() - t}ms err=${err.message}`);
  }

  // 主音源取播放链接失败时，并发竞速所有已导入的可用备用音源（带熔断防慢源拖累）
  if (action === 'musicUrl') {
    const now = Date.now();
    const backups = listSources().filter(s => {
      if (s.active) return false;
      const st = _backupFailStats.get(`${s.dir}:${s.file}`);
      return !st || now >= st.cooldownUntil;
    });
    if (backups.length) {
      const winner = await new Promise(resolve => {
        let settled = false;
        let remaining = backups.length;
        const finish = val => {
          if (!settled) {
            settled = true;
            clearTimeout(timer);
            resolve(val);
          }
        };
        const timer = setTimeout(() => finish(null), 3500);
        backups.forEach(async b => {
          const bKey = `${b.dir}:${b.file}`;
          try {
            const inst = getBackupSource(b.dir, b.file);
            const ready = await waitBackupReady(inst, 900);
            if (!ready || settled) return;
            const bt = Date.now();
            const res = await inst.call(action, source, info);
            const norm = normalizeAudioUrl(res);
            if (norm) {
              _backupFailStats.delete(bKey);
              console.log(`[perf] lx:backup ${b.file} ${action}/${source} ${Date.now() - bt}ms ok=y`);
              finish(norm);
              return;
            }
          } catch (e) {
            lastErr = e.message;
            const prev = _backupFailStats.get(bKey) || { fails: 0, cooldownUntil: 0 };
            prev.fails += 1;
            if (prev.fails >= 3) prev.cooldownUntil = Date.now() + 3 * 60 * 1000;
            _backupFailStats.set(bKey, prev);
            console.log(`[perf] lx:backup ${b.file} ${action}/${source} err=${e.message}`);
          } finally {
            remaining--;
            if (remaining <= 0) finish(null);
          }
        });
      });
      if (winner) return { result: winner };
    }
  }
  return lastErr ? { error: lastErr } : { result: null };
}

function getLogs() {
  return lxSource ? lxSource.getLogs() : [];
}

async function importSources(parentWindow) {
  try {
    ensureSourceDirs();
    const res = await dialog.showOpenDialog(parentWindow, {
      title: '导入 LX 音源脚本',
      filters: [{ name: 'LX 音源脚本', extensions: ['js'] }],
      properties: ['openFile', 'multiSelections']
    });
    if (res.canceled || !res.filePaths.length) return { imported: 0, list: listSources() };
    let imported = 0;
    let firstImported = null;
    for (const src of res.filePaths) {
      try {
        const dest = path.join(USER_SOURCES_DIR, path.basename(src));
        fs.copyFileSync(src, dest);
        if (!firstImported) firstImported = path.basename(src);
        imported++;
      } catch (e) {
        console.error('[LXSource] 导入失败:', src, e.message);
      }
    }
    let activated = null;
    if (imported && firstImported) {
      try {
        const ss = readSourceSettings();
        const prev = ss.activeSource;
        ss.activeSource = { dir: 'user', file: firstImported };
        writeSourceSettings(ss);
        _sourceFailCount = 0;
        const r = startLxSource();
        if (r.error) {
          ss.activeSource = prev || null;
          writeSourceSettings(ss);
          startLxSource();
          activated = {
            dir: 'user', file: firstImported,
            name: firstImported.replace(/\.js$/i, ''),
            ready: false, error: r.error
          };
        } else {
          activated = {
            dir: 'user', file: firstImported,
            name: (r.meta && r.meta.name) || firstImported.replace(/\.js$/i, ''),
            ready: r.ready
          };
          if (_onSourceReady) _onSourceReady();
        }
      } catch (e) {
        console.error('[LXSource] 导入后激活失败:', e.message);
      }
    }
    return { imported, list: listSources(), activated };
  } catch (err) {
    return { imported: 0, list: listSources(), error: err.message };
  }
}

function switchSource(dir, file) {
  try {
    const safeFile = path.basename(String(file || ''));
    if (!safeFile.endsWith('.js')) return { ok: false, error: '非法音源文件' };
    const targetDir = dir === 'user' ? 'user' : 'builtin';
    const ss = readSourceSettings();
    const prev = ss.activeSource;
    ss.activeSource = { dir: targetDir, file: safeFile };
    writeSourceSettings(ss);
    _sourceFailCount = 0;
    const r = startLxSource();
    if (r.error && prev && !(prev.dir === targetDir && prev.file === safeFile)) {
      ss.activeSource = prev;
      writeSourceSettings(ss);
      startLxSource();
      return { ok: true, ready: false, meta: lxMeta, list: listSources(), loadError: r.error };
    }
    return { ok: true, ready: r.ready, meta: r.meta, list: listSources(), loadError: r.error || '' };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function deleteSource(dir, file) {
  try {
    const safeFile = path.basename(String(file || ''));
    const targetDir = dir === 'user' ? 'user' : 'builtin';
    if (targetDir === 'user') {
      const p = path.join(USER_SOURCES_DIR, safeFile);
      if (fs.existsSync(p)) fs.unlinkSync(p);
    } else {
      const ss = readSourceSettings();
      const list = Array.isArray(ss.disabledSources) ? ss.disabledSources : [];
      if (!list.some(d => d.dir === 'builtin' && d.file === safeFile)) list.push({ dir: 'builtin', file: safeFile });
      ss.disabledSources = list;
      writeSourceSettings(ss);
    }
    const ss = readSourceSettings();
    const act = ss.activeSource;
    const removedIsActive = act && act.dir === targetDir && act.file === safeFile;
    if (removedIsActive) {
      ss.activeSource = null;
      writeSourceSettings(ss);
      startLxSource();
    } else if (targetDir === 'builtin' && !act && safeFile === 'KH-测试音源.js') {
      startLxSource();
    }
    return { ok: true, list: listSources(), disabledCount: getDisabledList().length };
  } catch (err) {
    return { ok: false, error: err.message };
  }
}

function restoreSources() {
  const ss = readSourceSettings();
  ss.disabledSources = [];
  writeSourceSettings(ss);
  startLxSource();
  return { ok: true, list: listSources(), disabledCount: 0 };
}

module.exports = {
  init,
  startMusicApi,
  getMusicApi,
  startLxSource,
  listSources,
  getDisabledList,
  getStatus,
  callLx,
  getLogs,
  importSources,
  switchSource,
  deleteSource,
  restoreSources
};
