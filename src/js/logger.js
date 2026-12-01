/**
 * Logger - 轻量统一日志
 * 渲染层错误同时写 console 与 localStorage 环形缓冲（最多 200 条），
 * 便于用户报障时导出查看；主进程另通过 IPC 落盘到 app.log。
 */
const Logger = (() => {
  const KEY = 'ax-error-log';
  const MAX = 200;
  let buf = [];
  try {
    const raw = localStorage.getItem(KEY);
    const arr = raw ? JSON.parse(raw) : [];
    if (Array.isArray(arr)) buf = arr.slice(-MAX);
  } catch (e) { /* 损坏则重置 */ }

  function flush() {
    try { localStorage.setItem(KEY, JSON.stringify(buf)); } catch (e) { /* 存储满则忽略 */ }
  }
  function entry(level, scope, msg, err) {
    const rec = {
      t: new Date().toISOString(),
      level,
      scope: scope || '',
      msg: String(msg || ''),
      err: err ? String(err && err.stack || err.message || err) : ''
    };
    buf.push(rec);
    if (buf.length > MAX) buf = buf.slice(-MAX);
    flush();
    const line = `[${rec.t}] ${level.toUpperCase()} ${rec.scope ? '(' + rec.scope + ') ' : ''}${rec.msg}${rec.err ? ' | ' + rec.err : ''}`;
    if (level === 'error') console.error(line); else console.warn(line);
    // 主进程落盘（preload 暴露时）
    try { if (window.melody && window.melody.logWrite) window.melody.logWrite(level, rec.scope, line); } catch (e) {}
  }
  return {
    warn: (scope, msg, err) => entry('warn', scope, msg, err),
    error: (scope, msg, err) => entry('error', scope, msg, err),
    getEntries: () => buf.slice(),
    clear: () => { buf = []; flush(); }
  };
})();
