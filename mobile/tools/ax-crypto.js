/**
 * AXCrypto - Node crypto 的浏览器兼容 shim（纯 JS 同步实现）
 * 覆盖移植模块与 LX 音源脚本所需：
 *   createHash(md5/sha1/sha256).update().digest(hex/base64/buffer)
 *   createCipheriv/createDecipheriv: aes-{128,192,256}-{ecb,cbc}（PKCS7）
 *   randomBytes(n), publicEncrypt(RSA PKCS#1 v1.5, BigInt), constants
 */
(function (root, factory) {
  const AXCrypto = factory(root.AXBuffer);
  root.AXCrypto = AXCrypto;
  if (typeof module === 'object' && module.exports) module.exports = AXCrypto;
})(typeof self !== 'undefined' ? self : this, function (AXBuffer) {
  'use strict';
  const Buf = AXBuffer || (typeof require === 'function' ? require('./ax-buffer.js') : null);
  if (!Buf) throw new Error('AXCrypto requires AXBuffer');

  /* ============================= MD5 ============================= */
  const MD5_S = [7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22, 7, 12, 17, 22,
    5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20, 5, 9, 14, 20,
    4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23, 4, 11, 16, 23,
    6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21, 6, 10, 15, 21];
  const MD5_K = (() => {
    const K = new Int32Array(64);
    for (let i = 0; i < 64; i++) K[i] = (Math.floor(Math.abs(Math.sin(i + 1)) * 4294967296)) | 0;
    return K;
  })();

  function md5Bytes(bytes) {
    const len = bytes.length;
    const total = (((len + 8) >> 6) + 1) * 64;
    const msg = new Uint8Array(total);
    msg.set(bytes);
    msg[len] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(total - 8, (len * 8) >>> 0, true);
    dv.setUint32(total - 4, Math.floor(len / 536870912), true); // 高32位
    let a0 = 0x67452301 | 0, b0 = 0xefcdab89 | 0, c0 = 0x98badcfe | 0, d0 = 0x10325476 | 0;
    const M = new Int32Array(16);
    for (let i = 0; i < total; i += 64) {
      for (let j = 0; j < 16; j++) M[j] = dv.getInt32(i + j * 4, true);
      let A = a0, B = b0, C = c0, D = d0;
      for (let j = 0; j < 64; j++) {
        let F, g;
        if (j < 16) { F = (B & C) | (~B & D); g = j; }
        else if (j < 32) { F = (D & B) | (~D & C); g = (5 * j + 1) % 16; }
        else if (j < 48) { F = B ^ C ^ D; g = (3 * j + 5) % 16; }
        else { F = C ^ (B | ~D); g = (7 * j) % 16; }
        F = (F + A + MD5_K[j] + M[g]) | 0;
        A = D; D = C; C = B;
        B = (B + ((F << MD5_S[j]) | (F >>> (32 - MD5_S[j])))) | 0;
      }
      a0 = (a0 + A) | 0; b0 = (b0 + B) | 0; c0 = (c0 + C) | 0; d0 = (d0 + D) | 0;
    }
    const out = new Uint8Array(16);
    const odv = new DataView(out.buffer);
    odv.setInt32(0, a0, true); odv.setInt32(4, b0, true); odv.setInt32(8, c0, true); odv.setInt32(12, d0, true);
    return out;
  }

  /* ============================= SHA-1 ============================= */
  function sha1Bytes(bytes) {
    const len = bytes.length;
    const total = (((len + 8) >> 6) + 1) * 64;
    const msg = new Uint8Array(total);
    msg.set(bytes);
    msg[len] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(total - 8, 0);
    dv.setUint32(total - 4, (len * 8) >>> 0);
    let h0 = 0x67452301 | 0, h1 = 0xefcdab89 | 0, h2 = 0x98badcfe | 0, h3 = 0x10325476 | 0, h4 = 0xc3d2e1f0 | 0;
    const w = new Int32Array(80);
    for (let i = 0; i < total; i += 64) {
      for (let j = 0; j < 16; j++) w[j] = dv.getInt32(i + j * 4);
      for (let j = 16; j < 80; j++) {
        const x = w[j - 3] ^ w[j - 8] ^ w[j - 14] ^ w[j - 16];
        w[j] = ((x << 1) | (x >>> 31)) | 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4;
      for (let j = 0; j < 80; j++) {
        let f, k;
        if (j < 20) { f = (b & c) | (~b & d); k = 0x5a827999 | 0; }
        else if (j < 40) { f = b ^ c ^ d; k = 0x6ed9eba1 | 0; }
        else if (j < 60) { f = (b & c) | (b & d) | (c & d); k = 0x8f1bbcdc | 0; }
        else { f = b ^ c ^ d; k = 0xca62c1d6 | 0; }
        const t = (((f + e + k + w[j]) | 0) + (((a << 5) | (a >>> 27)) | 0)) | 0;
        e = d; d = c; c = ((b << 30) | (b >>> 2)) | 0; b = a; a = t;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0; h4 = (h4 + e) | 0;
    }
    const out = new Uint8Array(20);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, h0 >>> 0); odv.setUint32(4, h1 >>> 0); odv.setUint32(8, h2 >>> 0);
    odv.setUint32(12, h3 >>> 0); odv.setUint32(16, h4 >>> 0);
    return out;
  }

  /* ============================= SHA-256 ============================= */
  const SHA256_K = [
    0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
    0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
    0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
    0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
    0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
    0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
    0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
    0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2
  ];
  function sha256Bytes(bytes) {
    const len = bytes.length;
    const total = (((len + 8) >> 6) + 1) * 64;
    const msg = new Uint8Array(total);
    msg.set(bytes);
    msg[len] = 0x80;
    const dv = new DataView(msg.buffer);
    dv.setUint32(total - 8, 0);
    dv.setUint32(total - 4, (len * 8) >>> 0);
    let h0 = 0x6a09e667 | 0, h1 = 0xbb67ae85 | 0, h2 = 0x3c6ef372 | 0, h3 = 0xa54ff53a | 0;
    let h4 = 0x510e527f | 0, h5 = 0x9b05688c | 0, h6 = 0x1f83d9ab | 0, h7 = 0x5be0cd19 | 0;
    for (let i = 0; i < total; i += 64) {
      const w = new Int32Array(64);
      for (let j = 0; j < 16; j++) w[j] = dv.getInt32(i + j * 4);
      for (let j = 16; j < 64; j++) {
        const s0 = ((w[j - 15] >>> 7) | (w[j - 15] << 25)) ^ ((w[j - 15] >>> 18) | (w[j - 15] << 14)) ^ (w[j - 15] >>> 3);
        const s1 = ((w[j - 2] >>> 17) | (w[j - 2] << 15)) ^ ((w[j - 2] >>> 19) | (w[j - 2] << 13)) ^ (w[j - 2] >>> 10);
        w[j] = (w[j - 16] + s0 + w[j - 7] + s1) | 0;
      }
      let a = h0, b = h1, c = h2, d = h3, e = h4, f = h5, g = h6, h = h7;
      for (let j = 0; j < 64; j++) {
        const S1 = ((e >>> 6) | (e << 26)) ^ ((e >>> 11) | (e << 21)) ^ ((e >>> 25) | (e << 7));
        const ch = (e & f) ^ (~e & g);
        const t1 = (h + S1 + ch + SHA256_K[j] + w[j]) | 0;
        const S0 = ((a >>> 2) | (a << 30)) ^ ((a >>> 13) | (a << 19)) ^ ((a >>> 22) | (a << 10));
        const maj = (a & b) ^ (a & c) ^ (b & c);
        const t2 = (S0 + maj) | 0;
        h = g; g = f; f = e; e = (d + t1) | 0; d = c; c = b; b = a; a = (t1 + t2) | 0;
      }
      h0 = (h0 + a) | 0; h1 = (h1 + b) | 0; h2 = (h2 + c) | 0; h3 = (h3 + d) | 0;
      h4 = (h4 + e) | 0; h5 = (h5 + f) | 0; h6 = (h6 + g) | 0; h7 = (h7 + h) | 0;
    }
    const out = new Uint8Array(32);
    const odv = new DataView(out.buffer);
    odv.setUint32(0, h0 >>> 0); odv.setUint32(4, h1 >>> 0); odv.setUint32(8, h2 >>> 0); odv.setUint32(12, h3 >>> 0);
    odv.setUint32(16, h4 >>> 0); odv.setUint32(20, h5 >>> 0); odv.setUint32(24, h6 >>> 0); odv.setUint32(28, h7 >>> 0);
    return out;
  }

  /* ============================= AES ============================= */
  // S 盒用 GF(2^8) 逆元 + 仿射变换算法化生成，避免手工表错误
  const SBOX = new Uint8Array(256), INV_SBOX = new Uint8Array(256);
  (function buildSbox() {
    function gmul(a, b) {
      let p = 0;
      for (let i = 0; i < 8; i++) {
        if (b & 1) p ^= a;
        const hi = a & 0x80;
        a = (a << 1) & 0xff;
        if (hi) a ^= 0x1b;
        b >>= 1;
      }
      return p;
    }
    const rotl = (b, n) => ((b << n) | (b >>> (8 - n))) & 0xff;
    const inv = new Uint8Array(256);
    inv[0] = 0;
    for (let i = 1; i < 256; i++) {
      let x = 1;
      for (let j = 0; j < 254; j++) x = gmul(x, i); // x = i^254 = 逆元
      inv[i] = x;
    }
    for (let i = 0; i < 256; i++) {
      const b = inv[i];
      const s = (b ^ rotl(b, 1) ^ rotl(b, 2) ^ rotl(b, 3) ^ rotl(b, 4) ^ 0x63) & 0xff;
      SBOX[i] = s; INV_SBOX[s] = i;
    }
  })();

  const RCON = [0x01, 0x02, 0x04, 0x08, 0x10, 0x20, 0x40, 0x80, 0x1b, 0x36];

  function expandKey(keyBytes) {
    const Nk = keyBytes.length / 4;
    const Nr = Nk + 6;
    const w = new Int32Array(4 * (Nr + 1));
    for (let i = 0; i < Nk; i++) {
      w[i] = ((keyBytes[4 * i] << 24) | (keyBytes[4 * i + 1] << 16) | (keyBytes[4 * i + 2] << 8) | keyBytes[4 * i + 3]) | 0;
    }
    for (let i = Nk; i < 4 * (Nr + 1); i++) {
      let t = w[i - 1] | 0;
      if (i % Nk === 0) {
        t = ((t << 8) | (t >>> 24)) | 0;                       // RotWord: [a0,a1,a2,a3] -> [a1,a2,a3,a0]
        // SubWord: 此时 byte3=a1, byte2=a2, byte1=a3, byte0=a0（高到低）
        t = ((SBOX[(t >>> 24) & 0xff] << 24) | (SBOX[(t >>> 16) & 0xff] << 16) | (SBOX[(t >>> 8) & 0xff] << 8) | SBOX[t & 0xff]) | 0;
        t = (t ^ (RCON[i / Nk - 1] << 24)) | 0;
      } else if (Nk > 6 && i % Nk === 4) {
        t = ((SBOX[(t >>> 24) & 0xff] << 24) | (SBOX[(t >>> 16) & 0xff] << 16) | (SBOX[(t >>> 8) & 0xff] << 8) | SBOX[t & 0xff]) | 0;
      }
      w[i] = (w[i - Nk] ^ t) | 0;
    }
    return { w, Nr };
  }

  function gmul2(a) { const hi = a & 0x80; return ((a << 1) & 0xff) ^ (hi ? 0x1b : 0); }
  function gmulFixed(a, k) { // a * k in GF(2^8), k in 1..15
    let p = 0, x = a, b = k;
    while (b) {
      if (b & 1) p ^= x;
      const hi = x & 0x80;
      x = ((x << 1) & 0xff) ^ (hi ? 0x1b : 0);
      b >>= 1;
    }
    return p;
  }

  function aesEncryptBlock(state, keys) { // state: Uint8Array(16) 原地加密
    const { w, Nr } = keys;
    addRoundKey(state, w, 0);
    for (let round = 1; round < Nr; round++) {
      subBytes(state);
      shiftRows(state);
      mixColumns(state);
      addRoundKey(state, w, round);
    }
    subBytes(state);
    shiftRows(state);
    addRoundKey(state, w, Nr);
  }
  function aesDecryptBlock(state, keys) {
    const { w, Nr } = keys;
    addRoundKey(state, w, Nr);
    for (let round = Nr - 1; round >= 1; round--) {
      invShiftRows(state);
      invSubBytes(state);
      addRoundKey(state, w, round);
      invMixColumns(state);
    }
    invShiftRows(state);
    invSubBytes(state);
    addRoundKey(state, w, 0);
  }
  function addRoundKey(s, w, round) {
    for (let c = 0; c < 4; c++) {
      const k = w[round * 4 + c] | 0;
      s[c * 4 + 0] ^= (k >>> 24) & 0xff;
      s[c * 4 + 1] ^= (k >>> 16) & 0xff;
      s[c * 4 + 2] ^= (k >>> 8) & 0xff;
      s[c * 4 + 3] ^= k & 0xff;
    }
  }
  function subBytes(s) { for (let i = 0; i < 16; i++) s[i] = SBOX[s[i]]; }
  function invSubBytes(s) { for (let i = 0; i < 16; i++) s[i] = INV_SBOX[s[i]]; }
  function shiftRows(s) {
    let t;
    t = s[1]; s[1] = s[5]; s[5] = s[9]; s[9] = s[13]; s[13] = t;             // row1 左移1
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;    // row2 左移2
    t = s[15]; s[15] = s[11]; s[11] = s[7]; s[7] = s[3]; s[3] = t;           // row3 左移3
  }
  function invShiftRows(s) {
    let t;
    t = s[13]; s[13] = s[9]; s[9] = s[5]; s[5] = s[1]; s[1] = t;
    t = s[2]; s[2] = s[10]; s[10] = t; t = s[6]; s[6] = s[14]; s[14] = t;
    t = s[3]; s[3] = s[7]; s[7] = s[11]; s[11] = s[15]; s[15] = t;
  }
  function mixColumns(s) {
    for (let c = 0; c < 4; c++) {
      const i = c * 4;
      const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
      s[i] = gmulFixed(a0, 2) ^ gmulFixed(a1, 3) ^ a2 ^ a3;
      s[i + 1] = a0 ^ gmulFixed(a1, 2) ^ gmulFixed(a2, 3) ^ a3;
      s[i + 2] = a0 ^ a1 ^ gmulFixed(a2, 2) ^ gmulFixed(a3, 3);
      s[i + 3] = gmulFixed(a0, 3) ^ a1 ^ a2 ^ gmulFixed(a3, 2);
    }
  }
  function invMixColumns(s) {
    for (let c = 0; c < 4; c++) {
      const i = c * 4;
      const a0 = s[i], a1 = s[i + 1], a2 = s[i + 2], a3 = s[i + 3];
      s[i] = gmulFixed(a0, 14) ^ gmulFixed(a1, 11) ^ gmulFixed(a2, 13) ^ gmulFixed(a3, 9);
      s[i + 1] = gmulFixed(a0, 9) ^ gmulFixed(a1, 14) ^ gmulFixed(a2, 11) ^ gmulFixed(a3, 13);
      s[i + 2] = gmulFixed(a0, 13) ^ gmulFixed(a1, 9) ^ gmulFixed(a2, 14) ^ gmulFixed(a3, 11);
      s[i + 3] = gmulFixed(a0, 11) ^ gmulFixed(a1, 13) ^ gmulFixed(a2, 9) ^ gmulFixed(a3, 14);
    }
  }

  function parseAesMode(mode) {
    const m = /^aes-(\d+)-(ecb|cbc)$/i.exec(String(mode));
    if (!m) throw new Error('AXCrypto: unsupported cipher mode ' + mode);
    return { bits: parseInt(m[1], 10), op: m[2].toLowerCase() };
  }
  function pkcs7Pad(data) {
    const pad = 16 - (data.length % 16);
    const out = new Uint8Array(data.length + pad);
    out.set(data);
    out.fill(pad, data.length);
    return out;
  }
  function pkcs7Unpad(data) {
    if (!data.length || data.length % 16) throw new Error('AXCrypto: bad block length');
    const pad = data[data.length - 1];
    if (pad < 1 || pad > 16) throw new Error('AXCrypto: bad padding');
    for (let i = data.length - pad; i < data.length; i++) if (data[i] !== pad) throw new Error('AXCrypto: bad padding');
    return data.subarray(0, data.length - pad);
  }

  function createCipheriv(mode, key, iv) {
    const { bits, op } = parseAesMode(mode);
    const kb = toBytes(key);
    if (kb.length !== bits / 8) throw new Error('AXCrypto: key size ' + kb.length + ' != ' + bits / 8);
    const keys = expandKey(kb);
    const ivb = op === 'cbc' ? toBytes(iv) : null;
    if (op === 'cbc' && ivb.length !== 16) throw new Error('AXCrypto: iv size must be 16 for cbc');
    const chunks = [];
    return {
      update(data) { chunks.push(toBytes(data)); return Buf.alloc(0); },
      final() {
        const plain = pkcs7Pad(Buf.concat(chunks));
        const out = new Uint8Array(plain.length);
        const prev = op === 'cbc' ? new Uint8Array(ivb) : null;
        for (let off = 0; off < plain.length; off += 16) {
          const block = plain.slice(off, off + 16);
          if (op === 'cbc') for (let i = 0; i < 16; i++) block[i] ^= prev[i];
          aesEncryptBlock(block, keys);
          out.set(block, off);
          if (op === 'cbc') prev.set(block);
        }
        return new Buf(out);
      }
    };
  }
  function createDecipheriv(mode, key, iv) {
    const { bits, op } = parseAesMode(mode);
    const kb = toBytes(key);
    if (kb.length !== bits / 8) throw new Error('AXCrypto: key size ' + kb.length + ' != ' + bits / 8);
    const keys = expandKey(kb);
    const ivb = op === 'cbc' ? toBytes(iv) : null;
    if (op === 'cbc' && ivb.length !== 16) throw new Error('AXCrypto: iv size must be 16 for cbc');
    const chunks = [];
    return {
      update(data) { chunks.push(toBytes(data)); return Buf.alloc(0); },
      final() {
        const cipher = Buf.concat(chunks);
        if (!cipher.length || cipher.length % 16) throw new Error('AXCrypto: cipher length must be multiple of 16');
        const out = new Uint8Array(cipher.length);
        const prev = op === 'cbc' ? new Uint8Array(ivb) : null;
        for (let off = 0; off < cipher.length; off += 16) {
          const block = new Uint8Array(cipher.slice(off, off + 16));
          const thisBlock = new Uint8Array(block);
          aesDecryptBlock(block, keys);
          if (op === 'cbc') {
            for (let i = 0; i < 16; i++) block[i] ^= prev[i];
            prev.set(thisBlock);
          }
          out.set(block, off);
        }
        return new Buf(pkcs7Unpad(out));
      }
    };
  }

  function toBytes(v) {
    if (Buf.isBuffer(v)) return new Uint8Array(v);
    if (v instanceof Uint8Array) return v;
    if (typeof v === 'string') return new Uint8Array(Buf.from(v, 'utf8'));
    if (v && v.buffer instanceof ArrayBuffer) return new Uint8Array(v.buffer, v.byteOffset, v.byteLength);
    return new Uint8Array(Buf.from(String(v), 'utf8'));
  }

  /* Hash */
  function createHash(algo) {
    algo = String(algo).toLowerCase().replace('-', '');
    let chunks = [];
    return {
      update(data, enc) {
        if (typeof data === 'string') chunks.push(new Uint8Array(Buf.from(data, enc || 'utf8')));
        else chunks.push(toBytes(data));
        return this;
      },
      digest(enc) {
        const all = Buf.concat(chunks);
        let out;
        if (algo === 'md5') out = md5Bytes(all);
        else if (algo === 'sha1') out = sha1Bytes(all);
        else if (algo === 'sha256' || algo === 'sha2') out = sha256Bytes(all);
        else throw new Error('AXCrypto.createHash: unsupported algo ' + algo);
        if (enc === 'buffer' || enc === undefined && false) return new Buf(out);
        if (!enc || enc === 'hex') {
          let s = '';
          for (const b of out) s += b.toString(16).padStart(2, '0');
          return s;
        }
        if (enc === 'base64') return new Buf(out).toString('base64');
        if (enc === 'latin1' || enc === 'binary') return new Buf(out).toString('binary');
        return new Buf(out).toString(enc);
      }
    };
  }

  function randomBytes(n) {
    const out = new Uint8Array(n);
    if (typeof crypto !== 'undefined' && crypto.getRandomValues) crypto.getRandomValues(out);
    else for (let i = 0; i < n; i++) out[i] = Math.floor(Math.random() * 256);
    return new Buf(out);
  }

  /* RSA PKCS#1 v1.5 public encrypt（BigInt 实现，输入 SPKI PEM/裸 base64） */
  function bytesToBigInt(bytes) {
    let hex = '';
    for (const b of bytes) hex += b.toString(16).padStart(2, '0');
    return BigInt('0x' + (hex || '0'));
  }
  function bigIntToBytes(n, len) {
    let hex = n.toString(16);
    if (hex.length % 2) hex = '0' + hex;
    const out = new Uint8Array(len);
    const bytes = new Uint8Array(hex.length / 2);
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(hex.substr(i * 2, 2), 16);
    out.set(bytes, len - bytes.length);
    return out;
  }
  function modPow(base, exp, mod) {
    let result = 1n, b = base % mod, e = exp;
    while (e > 0n) {
      if (e & 1n) result = (result * b) % mod;
      b = (b * b) % mod;
      e >>= 1n;
    }
    return result;
  }
  function parseSpkiIntegers(der) {
    // 极简 DER 遍历：收集所有 INTEGER
    const ints = [];
    function walk(off, end) {
      while (off < end - 1) {
        const tag = der[off];
        let len = der[off + 1], hlen = 2;
        if (len & 0x80) { const n = len & 0x7f; if (n === 0 || n > 3) return; len = 0; for (let i = 0; i < n; i++) len = (len << 8) | der[off + 2 + i]; hlen = 2 + n; }
        const body = off + hlen;
        if (tag === 0x02) ints.push(der.slice(body, body + len));
        else if ((tag & 0x20) || tag === 0x30 || tag === 0x31 || tag === 0x03) walk(body, body + len);
        off = body + len;
        if (len === 0 && tag === 0x05) continue; // NULL
      }
    }
    walk(0, der.length);
    return ints;
  }
  function rsaEncryptPkcs1(data, pem) {
    let p = String(pem).trim();
    if (!p.includes('-----BEGIN')) p = '-----BEGIN PUBLIC KEY-----\n' + p.replace(/(.{64})/g, '$1\n').trim() + '\n-----END PUBLIC KEY-----';
    const b64 = p.replace(/-----[^-]+-----/g, '').replace(/\s+/g, '');
    const der = new Uint8Array(Buf.from(b64, 'base64'));
    const ints = parseSpkiIntegers(der);
    if (ints.length < 2) throw new Error('AXCrypto.rsaEncrypt: cannot parse public key');
    const n = bytesToBigInt(ints[0]);
    const e = bytesToBigInt(ints[1]);
    const msg = toBytes(data);
    const kBytes = (() => { let s = 0; while (s < ints[0].length - 1 && ints[0][s] === 0) s++; return ints[0].length - s; })();
    if (msg.length > kBytes - 11) throw new Error('AXCrypto.rsaEncrypt: message too long');
    const em = new Uint8Array(kBytes);
    em[0] = 0; em[1] = 2;
    for (let i = 2; i < kBytes - msg.length - 1; i++) {
      let r;
      do { r = Math.floor(Math.random() * 256); } while (r === 0);
      em[i] = r;
    }
    em.set(msg, kBytes - msg.length);
    const c = modPow(bytesToBigInt(em), e, n);
    return new Buf(bigIntToBytes(c, kBytes));
  }

  const AXCrypto = {
    createHash,
    randomBytes,
    createCipheriv,
    createDecipheriv,
    publicEncrypt: function (opts, data) { return rsaEncryptPkcs1(data, opts.key); },
    constants: { RSA_PKCS1_PADDING: 1, RSA_PKCS1_OAEP_PADDING: 4 },
    // 便捷方法（lx.utils.crypto 风格）
    md5: s => createHash('md5').update(String(s)).digest('hex'),
    sha1: s => createHash('sha1').update(String(s)).digest('hex'),
    sha256: s => createHash('sha256').update(String(s)).digest('hex'),
    _selfTest: function () {
      const t = (name, got, want) => {
        const ok = String(got) === String(want);
        console.log((ok ? 'PASS' : 'FAIL') + ' ' + name + (ok ? '' : '  got=' + got + ' want=' + want));
        return ok;
      };
      let ok = true;
      ok = t('md5("")', createHash('md5').update('').digest('hex'), 'd41d8cd98f00b204e9800998ecf8427e') && ok;
      ok = t('md5("abc")', createHash('md5').update('abc').digest('hex'), '900150983cd24fb0d6963f7d28e17f72') && ok;
      ok = t('sha1("abc")', createHash('sha1').update('abc').digest('hex'), 'a9993e364706816aba3e25717850c26c9cd0d89d') && ok;
      ok = t('sha256("abc")', createHash('sha256').update('abc').digest('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad') && ok;
      // FIPS-197 C.1 AES-128-ECB（PKCS7 会补一个整块，比对首块）
      const key = Buf.from('000102030405060708090a0b0c0d0e0f', 'hex');
      const pt = Buf.from('00112233445566778899aabbccddeeff', 'hex');
      const c = createCipheriv('aes-128-ecb', key, null);
      const ct = Buf.concat([c.update(pt), c.final()]).toString('hex');
      ok = t('aes-128-ecb encrypt', ct.slice(0, 32), '69c4e0d86a7b0430d8cdb78070b4c55a') && ok;
      const d = createDecipheriv('aes-128-ecb', key, null);
      const rt = Buf.concat([d.update(Buf.from(ct, 'hex')), d.final()]).toString('hex');
      ok = t('aes-128-ecb decrypt', rt, '00112233445566778899aabbccddeeff') && ok;
      // AES-256-ECB（FIPS-197 C.3，PKCS7 补块后比对首块）
      const key256 = Buf.from('000102030405060708090a0b0c0d0e0f101112131415161718191a1b1c1d1e1f', 'hex');
      const c3 = createCipheriv('aes-256-ecb', key256, null);
      const ct3 = Buf.concat([c3.update(pt), c3.final()]).toString('hex');
      ok = t('aes-256-ecb encrypt', ct3.slice(0, 32), '8ea2b7ca516745bfeafc49904b496089') && ok;
      // AES-128-CBC roundtrip
      const iv = Buf.from('0102030405060708090a0b0c0d0e0f10', 'hex');
      const msg = Buf.from('The quick brown fox jumps over the lazy dog!!', 'utf8');
      const cc = createCipheriv('aes-128-cbc', key, iv);
      const cbcCt = Buf.concat([cc.update(msg), cc.final()]);
      const dd = createDecipheriv('aes-128-cbc', key, iv);
      ok = t('aes-128-cbc roundtrip', Buf.concat([dd.update(cbcCt), dd.final()]).toString('utf8'), msg.toString('utf8')) && ok;
      // base64/hex
      ok = t('buffer hex', Buf.from('hello', 'utf8').toString('hex'), '68656c6c6f') && ok;
      ok = t('buffer base64', Buf.from('hello', 'utf8').toString('base64'), 'aGVsbG8=') && ok;
      return ok;
    }
  };
  return AXCrypto;
});
