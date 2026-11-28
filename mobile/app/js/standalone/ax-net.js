/**
 * AXNet - 浏览器版 lxRequest（与 server/lx-sandbox.js 的 HTTP 层语义对齐）
 *   request(url, { method, headers, body, timeout }, callback(err, resp))
 *   resp: { statusCode, headers(小写键), body(string) }
 * 传输层：
 *   1. APK: window.AXNet.http(id, optsJson)（Java HttpURLConnection，无 CORS，不跟随重定向）
 *      回调 window.__AXNetDone(id, resultJson)
 *   2. 测试/桌面: fetch（需 --disable-web-security；跟随重定向）
 */
(function (root) {
  'use strict';
  const AXBuffer = root.AXBuffer;
  const DEFAULT_UA = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)';

  const pending = new Map();
  let seq = 0;

  // 原生桥：Android WebView 注入 window.AXNative.http(id, optsJson)
  // （单独命名避免向 Java 注入对象挂属性失败）；测试工具可能直接注入 AXNet.http
  const nativeBridge = (root.AXNative && typeof root.AXNative.http === 'function')
    ? root.AXNative
    : ((root.AXNet && typeof root.AXNet.http === 'function') ? root.AXNet : null);

  root.__AXNetDone = function (id, json) {
    const p = pending.get(id);
    if (!p) return;
    pending.delete(id);
    clearTimeout(p.timer);
    try { if (typeof json === 'string') json = JSON.parse(json); } catch (e) { /* 兼容两种传参 */ }
    if (json && json.error) return p.reject(new Error(json.error));
    p.resolve({
      statusCode: (json && json.status) || 0,
      headers: (json && json.headers) || {},
      body: (json && typeof json.body === 'string') ? json.body : ''
    });
  };

  function bridgeRequest(url, method, headers, body, timeout) {
    return new Promise((resolve, reject) => {
      const id = 'r' + (++seq) + '_' + Date.now();
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error('Request timeout'));
      }, timeout + 1000);
      pending.set(id, { resolve, reject, timer });
      try {
        nativeBridge.http(id, JSON.stringify({ url, method, headers, body: body || '', timeout }));
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      }
    });
  }

  function fetchRequest(url, method, headers, body, timeout) {
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), timeout);
    const hdrs = {};
    for (const [k, v] of Object.entries(headers)) {
      if (k.toLowerCase() === 'content-length') continue; // fetch 禁止手动设置
      hdrs[k] = v;
    }
    return fetch(url, {
      method,
      headers: hdrs,
      body: method === 'GET' || method === 'HEAD' ? undefined : (body || undefined),
      signal: ctrl.signal,
      redirect: 'follow'
    }).then(async res => {
      clearTimeout(timer);
      const h = {};
      res.headers.forEach((v, k) => { h[k.toLowerCase()] = v; });
      return { statusCode: res.status, headers: h, body: await res.text() };
    }).catch(e => {
      clearTimeout(timer);
      throw new Error(e && e.name === 'AbortError' ? 'Request timeout' : (e && e.message) || String(e));
    });
  }

  /**
   * 与 Node 版 lxRequest 同签名：lxRequest(url, opts, callback)
   * opts.body: string | object(自动 JSON.stringify) | Buffer
   */
  function lxRequest(url, opts = {}, callback) {
    let target;
    try { target = new URL(url); }
    catch (e) { return callback(new Error('Invalid URL: ' + url)); }
    if (target.protocol !== 'http:' && target.protocol !== 'https:') {
      return callback(new Error('Unsupported protocol: ' + target.protocol));
    }

    const method = (opts.method || 'GET').toUpperCase();
    const headers = { ...(opts.headers || {}) };
    if (!headers['User-Agent'] && !headers['user-agent']) headers['User-Agent'] = DEFAULT_UA;
    if (!headers['Accept-Encoding'] && !headers['accept-encoding']) headers['Accept-Encoding'] = 'identity';

    let body = opts.body;
    if (body && typeof body === 'object' && !AXBuffer.isBuffer(body)) {
      body = JSON.stringify(body);
      if (!headers['Content-Type'] && !headers['content-type']) headers['Content-Type'] = 'application/json';
    } else if (AXBuffer.isBuffer(body)) {
      body = body.toString('utf8');
    }
    body = body == null ? '' : String(body);
    if (body && method !== 'GET' && method !== 'HEAD') {
      headers['Content-Length'] = String(AXBuffer.byteLength(body));
    }

    const timeout = opts.timeout || 6000;
    const p = nativeBridge
      ? bridgeRequest(url, method, headers, body, timeout)
      : fetchRequest(url, method, headers, body, timeout);
    p.then(r => callback(null, r)).catch(e => callback(e));
  }

  // AXNet 恒为纯 JS 对象，暴露 http 代理让 api-mobile.isStandalone() 能识别原生桥
  root.AXNet = {
    http: nativeBridge ? function (id, optsJson) { nativeBridge.http(id, optsJson); } : undefined,
    lxRequest: lxRequest,
    _pending: pending
  };
})(typeof self !== 'undefined' ? self : this);
