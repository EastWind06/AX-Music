/**
 * AXBuffer - Node Buffer 的浏览器兼容 shim
 * 提供 LX 音源脚本与移植模块所需的最小 API 面：
 *   from(str|array|buffer, enc), isBuffer, concat, byteLength, alloc
 *   实例: toString(enc), subarray, slice, length, 索引访问, set
 * 编码: utf8/utf-8, hex, base64, binary/latin1/ascii, ucs2/utf16le
 */
(function (root, factory) {
  const AXBuffer = factory(root);
  root.AXBuffer = AXBuffer;
  if (typeof module === 'object' && module.exports) module.exports = AXBuffer;
})(typeof self !== 'undefined' ? self : this, function (root) {
  const TE = new TextEncoder();
  const TD_UTF8 = new TextDecoder('utf-8');
  const TD_UTF16 = typeof TextDecoder !== 'undefined' ? new TextDecoder('utf-16le') : null;

  function bytesToBase64(bytes) {
    let bin = '';
    for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
    return (root.btoa || (typeof btoa === 'function' && btoa) ||
      (s => Buffer_btoa_fallback(s)))(bin);
  }
  function Buffer_btoa_fallback(bin) {
    const A = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
    let out = '';
    for (let i = 0; i < bin.length; i += 3) {
      const b0 = bin.charCodeAt(i), b1 = bin.charCodeAt(i + 1), b2 = bin.charCodeAt(i + 2);
      out += A[b0 >> 2] + A[((b0 & 3) << 4) | (b1 >> 4)];
      out += isNaN(b1) ? '=' : A[((b1 & 15) << 2) | (b2 >> 6)];
      out += isNaN(b2) ? '=' : A[b2 & 63];
    }
    return out;
  }
  function base64ToBytes(b64) {
    b64 = String(b64).replace(/[\r\n\s=]+$/g, '').replace(/-/g, '+').replace(/_/g, '/');
    // 补齐 padding
    while (b64.length % 4) b64 += '=';
    if (typeof atob === 'function') {
      const bin = atob(b64);
      const out = new Uint8Array(bin.length);
      for (let i = 0; i < bin.length; i++) out[i] = bin.charCodeAt(i);
      return out;
    }
    // Node 环境
    if (typeof require === 'function') {
      try { return new Uint8Array(Buffer.from(b64, 'base64')); } catch (e) { /* fallthrough */ }
    }
    return new Uint8Array(0);
  }

  function normalizeEnc(enc) {
    enc = String(enc || 'utf8').toLowerCase();
    if (enc === 'utf-8') enc = 'utf8';
    if (enc === 'latin1' || enc === 'ascii' || enc === 'binary') enc = 'binary';
    if (enc === 'ucs-2' || enc === 'ucs2' || enc === 'utf-16le' || enc === 'utf16-le') enc = 'utf16le';
    return enc;
  }

  class AXBuffer extends Uint8Array {
    constructor(...args) { super(...args); }

    toString(enc) {
      enc = normalizeEnc(enc);
      if (enc === 'utf8') return TD_UTF8.decode(this);
      if (enc === 'binary') { let s = ''; for (let i = 0; i < this.length; i++) s += String.fromCharCode(this[i]); return s; }
      if (enc === 'utf16le') return TD_UTF16 ? TD_UTF16.decode(this) : '';
      if (enc === 'hex') {
        let s = '';
        for (let i = 0; i < this.length; i++) s += this[i].toString(16).padStart(2, '0');
        return s;
      }
      if (enc === 'base64') return bytesToBase64(this);
      throw new Error('AXBuffer.toString: unsupported encoding ' + enc);
    }

    subarray(...a) { return super.subarray(...a); }
    slice(...a) { return super.slice(...a); }
    equals(other) {
      if (!other || other.length !== this.length) return false;
      for (let i = 0; i < this.length; i++) if (this[i] !== other[i]) return false;
      return true;
    }
    toJSON() { return { type: 'Buffer', data: Array.from(this) }; }
  }

  function fromStr(str, enc) {
    enc = normalizeEnc(enc || 'utf8');
    if (enc === 'utf8') return new AXBuffer(TE.encode(String(str)));
    if (enc === 'binary') {
      const s = String(str);
      const out = new AXBuffer(s.length);
      for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i) & 0xff;
      return out;
    }
    if (enc === 'utf16le') {
      const s = String(str);
      const out = new AXBuffer(s.length * 2);
      for (let i = 0; i < s.length; i++) {
        const c = s.charCodeAt(i);
        out[i * 2] = c & 0xff; out[i * 2 + 1] = (c >> 8) & 0xff;
      }
      return out;
    }
    if (enc === 'hex') {
      const s = String(str).replace(/[^0-9a-fA-F]/g, '');
      const out = new AXBuffer(Math.floor(s.length / 2));
      for (let i = 0; i < out.length; i++) out[i] = parseInt(s.substr(i * 2, 2), 16);
      return out;
    }
    if (enc === 'base64') return new AXBuffer(base64ToBytes(String(str)));
    throw new Error('AXBuffer.from: unsupported encoding ' + enc);
  }

  AXBuffer.from = function (arg, enc) {
    if (typeof arg === 'string') return fromStr(arg, enc);
    if (arg instanceof AXBuffer) return new AXBuffer(arg); // 拷贝
    if (arg instanceof Uint8Array || arg instanceof Int8Array || arg instanceof ArrayBuffer || Array.isArray(arg)) {
      const out = new AXBuffer(arg.byteLength !== undefined && !(Array.isArray(arg)) ? arg.byteLength : arg.length);
      const src = (arg.buffer !== undefined && !Array.isArray(arg)) ? new Uint8Array(arg.buffer, arg.byteOffset || 0, arg.byteLength) : arg;
      out.set(src);
      return out;
    }
    if (arg && typeof arg === 'object' && arg.type === 'Buffer' && Array.isArray(arg.data)) return new AXBuffer(arg.data);
    throw new TypeError('AXBuffer.from: invalid argument');
  };

  AXBuffer.isBuffer = b => b instanceof AXBuffer;
  AXBuffer.alloc = function (n, fill) {
    const out = new AXBuffer(n);
    if (fill !== undefined) out.fill(fill);
    return out;
  };
  AXBuffer.concat = function (list) {
    let total = 0;
    for (const it of list) total += it.length;
    const out = new AXBuffer(total);
    let off = 0;
    for (const it of list) { out.set(it, off); off += it.length; }
    return out;
  };
  AXBuffer.byteLength = function (str, enc) {
    if (AXBuffer.isBuffer(str)) return str.length;
    enc = normalizeEnc(enc || 'utf8');
    if (enc === 'utf8') return TE.encode(String(str)).length;
    if (enc === 'binary' || enc === 'ascii') return String(str).length;
    if (enc === 'utf16le') return String(str).length * 2;
    if (enc === 'hex') return Math.floor(String(str).replace(/[^0-9a-fA-F]/g, '').length / 2);
    if (enc === 'base64') {
      const s = String(str).replace(/[^A-Za-z0-9+/=_-]/g, '').replace(/=+$/g, '');
      return Math.floor(s.length * 3 / 4);
    }
    return String(str).length;
  };

  return AXBuffer;
});
