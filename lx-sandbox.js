/**
 * LX-Sandbox - 洛雪音乐(LX Music)音源脚本兼容沙箱
 *
 * 该模块模拟 LX Music 注入给音源脚本的 globalThis.lx 环境，
 * 使符合 LX 规范的音源脚本（如 K×H测试 v1.7.17）能在 Melody 的主进程中运行。
 *
 * 提供：
 *   - EVENT_NAMES: 事件名常量
 *   - request(url, opts, callback): HTTP 请求（http/https）
 *   - on(event, handler): 注册事件处理器
 *   - send(event, data): 脚本向宿主上报数据
 *   - env / version: 环境信息
 */
const vm = require('vm');
const http = require('http');
const https = require('https');
const { URL } = require('url');

const EVENT_NAMES = {
  inited: 'inited',
  request: 'request',
  lyric: 'lyric',
  musicUrl: 'musicUrl',
  pic: 'pic'
};

/**
 * 实现 LX 风格的 request(url, opts, callback)
 * 与洛雪主进程 needle + tunnel 的行为对齐：
 *   1. resp.body 返回【字符串】（脚本只对 string 做 JSON.parse，传 Buffer 会解析失败）
 *   2. 支持系统代理（HTTP_PROXY / HTTPS_PROXY / ALL_PROXY），与洛雪一致走系统代理
 *   3. 自动解压 gzip / deflate / br
 * opts: { method, headers, body, timeout }
 * callback(err, resp) resp: { statusCode, headers, body(string) }
 */
const zlib = require('zlib');

// 读取代理配置（与洛雪一致：优先环境变量，其次 Windows 系统代理）。
// 缓存 30 秒：代理软件随时可能被开/关，永久缓存会导致「软件启动后代理关了，
// 所有请求一直打到已关闭的代理端口」——这是「重启软件才恢复」的根因。
let _cachedProxy;
let _proxyReadAt = 0;
const PROXY_TTL = 30 * 1000;
function getProxy() {
  if (_cachedProxy !== undefined && Date.now() - _proxyReadAt < PROXY_TTL) return _cachedProxy;
  _proxyReadAt = Date.now();
  const raw = process.env.HTTPS_PROXY || process.env.https_proxy ||
              process.env.HTTP_PROXY || process.env.http_proxy || process.env.ALL_PROXY;
  if (raw) {
    try { return (_cachedProxy = new URL(raw.includes('://') ? raw : 'http://' + raw)); }
    catch (e) { /* ignore */ }
  }
  // Windows：读注册表 IE 代理设置（洛雪/Electron 默认遵循系统代理）
  if (process.platform === 'win32') {
    try {
      const { execFileSync } = require('child_process');
      const out = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyServer'], { encoding: 'utf8', timeout: 2000 });
      const m = out.match(/ProxyServer\s+REG_SZ\s+(\S+)/);
      const enableOut = execFileSync('reg', ['query', 'HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings', '/v', 'ProxyEnable'], { encoding: 'utf8', timeout: 2000 });
      const enabled = /ProxyEnable\s+REG_DWORD\s+0x1/.test(enableOut);
      if (m && enabled) {
        let addr = m[1];
        if (!addr.includes('://')) addr = 'http://' + addr;
        return (_cachedProxy = new URL(addr));
      }
    } catch (e) { /* 读不到注册表则用直连 */ }
  }
  return (_cachedProxy = null);
}

function lxRequest(url, opts = {}, callback) {
  let target;
  try { target = new URL(url); }
  catch (e) { return callback(new Error('Invalid URL: ' + url)); }

  const isHttps = target.protocol === 'https:';
  const lib = isHttps ? https : http;
  const method = (opts.method || 'GET').toUpperCase();
  const headers = { ...(opts.headers || {}) };
  // 洛雪 needle 默认带 UA
  if (!headers['User-Agent']) headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

  let body = opts.body;
  if (body && typeof body === 'object' && !Buffer.isBuffer(body)) {
    body = JSON.stringify(body);
    if (!headers['Content-Type']) headers['Content-Type'] = 'application/json';
  }
  if (body) headers['Content-Length'] = Buffer.byteLength(body);

  const timeout = opts.timeout || 6000;
  const proxy = getProxy();

  function finish(err, res, chunks) {
    if (err) return callback(err);
    let buf = Buffer.concat(chunks);
    // 按 Content-Encoding 解压
    try {
      const enc = (res.headers['content-encoding'] || '').toLowerCase();
      if (enc === 'gzip') buf = zlib.gunzipSync(buf);
      else if (enc === 'deflate') buf = zlib.inflateSync(buf);
      else if (enc === 'br') buf = zlib.brotliDecompressSync(buf);
    } catch (e) { /* 解压失败则用原始内容 */ }
    // 关键：返回字符串，不是 Buffer（脚本依赖 typeof body === 'string' 做 JSON.parse）
    callback(null, {
      statusCode: res.statusCode,
      headers: res.headers,
      body: buf.toString('utf8')
    });
  }

  // ---- 直连 ----
  function tryDirect() {
    const reqOpts = {
      hostname: target.hostname,
      port: target.port || undefined,
      path: target.pathname + target.search,
      method,
      headers
    };
    const req = lib.request(reqOpts, res => {
      const chunks = [];
      res.on('data', c => chunks.push(c));
      res.on('end', () => finish(null, res, chunks));
    });
    req.on('error', err => callback(err));
    req.setTimeout(timeout, () => req.destroy(new Error('Request timeout')));
    if (body) req.write(body);
    req.end();
  }

  // ---- 走代理 ----
  function tryProxy(p) {
    const proxyLib = p.protocol === 'https:' ? https : http;
    const auth = (p.username || p.password)
      ? 'Basic ' + Buffer.from(decodeURIComponent(p.username) + ':' + decodeURIComponent(p.password)).toString('base64')
      : null;

    if (isHttps) {
      // HTTPS over HTTP proxy：先 CONNECT 建隧道，再在隧道内做 TLS 请求
      const connectReq = proxyLib.request({
        hostname: p.hostname,
        port: p.port || 80,
        method: 'CONNECT',
        path: target.hostname + ':' + (target.port || 443),
        headers: auth ? { 'Proxy-Authorization': auth } : {}
      });
      connectReq.on('connect', (res, socket) => {
        if (res.statusCode !== 200) {
          socket.destroy();
          return onProxyError(new Error('Proxy CONNECT failed: ' + res.statusCode));
        }
        const tls = require('tls');
        const tlsSocket = tls.connect({ socket, servername: target.hostname }, () => {
          const req = https.request({
            hostname: target.hostname,
            port: target.port || 443,
            path: target.pathname + target.search,
            method,
            headers,
            agent: false,
            createConnection: () => tlsSocket
          }, response => {
            const chunks = [];
            response.on('data', c => chunks.push(c));
            response.on('end', () => finish(null, response, chunks));
          });
          req.on('error', err => callback(err));
          if (body) req.write(body);
          req.end();
        });
        tlsSocket.on('error', err => callback(err));
        tlsSocket.setTimeout(timeout, () => tlsSocket.destroy(new Error('Request timeout')));
      });
      connectReq.on('error', err => onProxyError(err));
      connectReq.setTimeout(timeout, () => connectReq.destroy(new Error('Proxy timeout')));
      connectReq.end();
    } else {
      // HTTP over proxy：请求代理，path 用完整 URL
      const req = proxyLib.request({
        hostname: p.hostname,
        port: p.port || 80,
        path: url,
        method,
        headers: auth ? { ...headers, 'Proxy-Authorization': auth } : headers
      }, response => {
        const chunks = [];
        response.on('data', c => chunks.push(c));
        response.on('end', () => finish(null, response, chunks));
      });
      req.on('error', err => onProxyError(err));
      req.setTimeout(timeout, () => req.destroy(new Error('Request timeout')));
      if (body) req.write(body);
      req.end();
    }
  }

  // 代理请求失败且属于代理本身的问题（软件已关闭/节点切换/端口不通）：
  // 本次请求立即降级为直连，并强制下一轮重新读取代理配置
  function onProxyError(err) {
    const isProxyErr = /Proxy (CONNECT failed|timeout)|ECONNREFUSED|ECONNRESET|502|503/i.test(err && err.message || '');
    if (isProxyErr) {
      _proxyReadAt = 0; // 代理状态可能已变化，尽快重新读取
      tryDirect();
    } else {
      callback(err);
    }
  }

  if (proxy) tryProxy(proxy);
  else tryDirect();
}

/**
 * 加载并运行一个 LX 音源脚本
 * @param {string} scriptPath - 脚本文件路径
 * @param {function} logCallback - 日志回调
 * @returns {object} 沙箱实例，含 call(action, source, info)
 */
function loadSource(scriptPath, logCallback = () => {}) {
  const fs = require('fs');
  const code = fs.readFileSync(scriptPath, 'utf8');

  let requestHandler = null;   // on('request') 注册的处理器
  let initMeta = null;         // send('inited') 上报的元数据
  const logs = [];

  function safeLog(...args) {
    const line = args.map(a => {
      if (typeof a === 'object') { try { return JSON.stringify(a); } catch (e) { return String(a); } }
      return String(a);
    }).join(' ');
    logs.push(line);
    if (logs.length > 200) logs.shift();
    logCallback(line);
  }

  // 解析脚本元信息，供 lx.currentScriptInfo 使用（部分混淆音源依赖）
  let scriptName = 'unknown', scriptVersion = '1.0.0', scriptAuthor = '';
  const nameMatch = code.match(/@name\s+(\S+)/);
  const verMatch = code.match(/@version\s+(\S+)/);
  const authorMatch = code.match(/@author\s+(\S+)/);
  if (nameMatch) scriptName = nameMatch[1];
  if (verMatch) scriptVersion = verMatch[1];
  if (authorMatch) scriptAuthor = authorMatch[1];

  const crypto = require('crypto');
  const toBuf = v => Buffer.isBuffer(v) ? v : Buffer.from(String(v), typeof v === 'string' && /^[0-9a-fA-F]+$/.test(v) && v.length % 2 === 0 ? 'hex' : 'utf8');
  const lxEnv = {
    EVENT_NAMES: { ...EVENT_NAMES, updateAlert: 'updateAlert', musicSearch: 'musicSearch' },
    request: lxRequest,
    on: (event, handler) => {
      if (event === EVENT_NAMES.request || event === 'request') requestHandler = handler;
    },
    send: (event, data) => {
      if (event === EVENT_NAMES.inited || event === 'inited') initMeta = data;
    },
    env: {
      name: 'lx-music-desktop',
      version: '2.12.6',
      isDev: false,
      os: process.platform,
      platform: 'desktop'
    },
    version: '2.12.6',
    // 洛雪提供给音源脚本的工具库（混淆脚本依赖）
    utils: {
      crypto: {
        // lx.utils.crypto 与洛雪主进程对齐：aesEncrypt/aesDecrypt/rsaEncrypt/md5/randomBytes
        md5: s => crypto.createHash('md5').update(String(s)).digest('hex'),
        sha1: s => crypto.createHash('sha1').update(String(s)).digest('hex'),
        sha256: s => crypto.createHash('sha256').update(String(s)).digest('hex'),
        randomBytes: n => crypto.randomBytes(n),
        aesEncrypt: (data, mode, key, iv) => {
          const cipher = crypto.createCipheriv(mode, toBuf(key), toBuf(iv));
          return Buffer.concat([cipher.update(toBuf(data)), cipher.final()]);
        },
        aesDecrypt: (data, mode, key, iv) => {
          const decipher = crypto.createDecipheriv(mode, toBuf(key), toBuf(iv));
          return Buffer.concat([decipher.update(toBuf(data)), decipher.final()]);
        },
        rsaEncrypt: (data, key) => {
          let pem = String(key).trim();
          if (!pem.includes('-----BEGIN')) {
            pem = '-----BEGIN PUBLIC KEY-----\n' + pem.replace(/(.{64})/g, '$1\n').trim() + '\n-----END PUBLIC KEY-----';
          }
          return crypto.publicEncrypt({ key: pem, padding: crypto.constants.RSA_PKCS1_PADDING }, toBuf(data));
        }
      },
      buffer: Buffer,
      zlib,
      base64encode: s => Buffer.from(String(s)).toString('base64'),
      base64decode: s => Buffer.from(String(s), 'base64').toString('utf8')
    },
    currentScriptInfo: { name: scriptName, version: scriptVersion, author: scriptAuthor }
  };

  const sandbox = {
    console: { log: safeLog, error: safeLog, warn: safeLog, debug: safeLog, info: safeLog },
    setTimeout, clearTimeout, setInterval, clearInterval,
    URL, URLSearchParams, encodeURIComponent, decodeURIComponent,
    encodeURI, decodeURI, Date, Math, JSON, Promise, Error,
    Buffer, String, Number, Boolean, Object, Array,
    TextEncoder, TextDecoder,
    atob: s => Buffer.from(s, 'base64').toString('binary'),
    btoa: s => Buffer.from(s, 'binary').toString('base64'),
    fetch: (...args) => {
      // 脚本主要用 request，这里提供 fetch 兜底
      return import('node-fetch').catch(() => null).then(() => global.fetch(...args));
    }
  };
  sandbox.globalThis = sandbox;
  sandbox.lx = lxEnv;
  sandbox.globalThis.lx = lxEnv;

  const context = vm.createContext(sandbox);
  try {
    vm.runInContext(code, context, { timeout: 10000, filename: scriptPath });
  } catch (e) {
    safeLog('[Sandbox] 脚本加载失败:', e.message);
    throw e;
  }

  /**
   * 调用音源脚本
   * @param {string} action - musicUrl | lyric | pic
   * @param {string} source - wy | tx | kw | kg | mg
   * @param {object} info - 包含 musicInfo 和 type(音质)
   */
  async function call(action, source, info) {
    if (!requestHandler) throw new Error('音源脚本未注册 request 处理器');
    return Promise.resolve(requestHandler({
      source,
      action,
      info: {
        ...info,
        musicInfo: info.musicInfo || info
      }
    }));
  }

  return {
    call,
    getMeta: () => initMeta,
    getLogs: () => logs.slice(),
    ready: () => !!requestHandler
  };
}

module.exports = { loadSource, EVENT_NAMES, lxRequest };
