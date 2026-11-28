#!/usr/bin/env node
/**
 * gen_ax_sources.js - 生成 app/js/standalone/ax-sources.js
 * 把 server/ 下四个纯逻辑模块的源码原样打包为字符串常量，
 * 由浏览器端 ax-runtime.js 通过 CommonJS 沙箱加载（与桌面版 1:1 同源）。
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const MODULES = [
  'lx-renderer-search.js',
  'search-api.js',
  'lx-enrich.js',
  'lx-suggest.js'
];

function esc(s) {
  // JSON.stringify 足够（保留换行转义）
  return JSON.stringify(s);
}

let out = `/**
 * ax-sources.js - 自动生成（tools/gen_ax_sources.js），请勿手改
 * 内容：server/ 端搜索/歌词/封面/联想模块的完整源码（字符串形式）
 * 生成时间: ${new Date().toISOString()}
 */
(function (root) {
  root.__AX_SOURCES = {};
`;
for (const f of MODULES) {
  const p = path.join(ROOT, 'server', f);
  const code = fs.readFileSync(p, 'utf8');
  out += `  root.__AX_SOURCES[${esc(f)}] = ${esc(code)};\n`;
  console.log('打包:', f, code.length, '字符');
}
out += `})(typeof self !== 'undefined' ? self : this);\n`;

const dst = path.join(ROOT, 'app', 'js', 'standalone', 'ax-sources.js');
fs.writeFileSync(dst, out, 'utf8');
console.log('写入:', dst, fs.statSync(dst).size, '字节');
