#!/usr/bin/env node
/**
 * AX Music 启动前自检
 * 用静态扫描抓出「调用了模块上不存在的方法」这类接口错配
 * （例如 batch-bar.js 调用 Player.playList，而 Player 实际只有 setQueue）
 * 纯 Node 内置模块实现，无需安装依赖。
 *
 * 用法：node scripts/selfcheck.js
 * 退出码：0 全部通过；1 发现问题
 */
const fs = require('fs');
const path = require('path');

const ROOT = path.join(__dirname, '..');
const JS_DIR = path.join(ROOT, 'src', 'js');
const PRELOAD = path.join(ROOT, 'preload.js');

const problems = [];
const notes = [];

function read(p) {
  try { return fs.readFileSync(p, 'utf8'); } catch (e) { return null; }
}

/** 从模块源码的 return { ... } 中提取导出的方法名（支持简写、键:值、get/set、单行/多行） */
function extractExports(src) {
  const keys = new Set();
  // 找最后一个 return {，用括号配对定位对应结束 }（兼容单行与多行导出块）
  const startRe = /return\s*\{/g;
  let m, start = -1;
  while ((m = startRe.exec(src))) start = m.index + m[0].length - 1; // 指向 {
  if (start < 0) return keys;
  let depth = 0, end = -1;
  for (let i = start; i < src.length; i++) {
    const c = src[i];
    if (c === '{') depth++;
    else if (c === '}') { depth--; if (depth === 0) { end = i; break; } }
  }
  if (end < 0) return keys;
  let block = src.slice(start + 1, end);
  // 去掉注释，避免把注释里的词当成键
  block = block.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  // 顶层键：位于块起始或逗号之后；形如 key, / key: / key() / get key()
  const keyRe = /(?:^|[,]\s*)\s*(?:get\s+|set\s+)?([A-Za-z_$][\w$]*)\s*(?=[,:}]|\()/g;
  let k;
  while ((k = keyRe.exec(block))) keys.add(k[1]);
  return keys;
}

/** 收集某模块文件里的全部 local function / const 名，作为导出键的补充来源 */
function extractLocalDefs(src) {
  const defs = new Set();
  const fnRe = /function\s+([A-Za-z_$][\w$]*)/g;
  let m;
  while ((m = fnRe.exec(src))) defs.add(m[1]);
  return defs;
}

// 模块全局名 -> 文件
const MODULES = {
  Player: 'player.js',
  Store: 'store.js',
  UIUtils: 'ui-utils.js',
  AmbientFX: 'ambient.js',
  BatchBar: 'batch-bar.js',
  DesktopLyric: 'desktop-lyric.js',
  Recommender: 'recommend.js',
  MusicAPI: 'api.js',
  Logger: 'logger.js'
};

// 1) 收集所有渲染层 js 源码
const files = fs.readdirSync(JS_DIR).filter(f => f.endsWith('.js'));
const allSrc = files.map(f => ({ f, src: read(path.join(JS_DIR, f)) || '' }));
const rendererSrc = allSrc.map(x => x.src).join('\n');

// 2) 每个模块的可用方法集合 = 导出键 ∪ 本地函数定义
const moduleApi = {};
for (const [name, file] of Object.entries(MODULES)) {
  const src = read(path.join(JS_DIR, file));
  if (src == null) {
    problems.push(`模块文件缺失：${file}（对应全局 ${name}）`);
    moduleApi[name] = new Set();
    continue;
  }
  const set = new Set([...extractExports(src), ...extractLocalDefs(src)]);
  moduleApi[name] = set;
  notes.push(`${name}: ${set.size} 个方法`);
}

// 3) 扫描所有 `Module.method(` 调用，验证方法存在
for (const { f, src } of allSrc) {
  // 去掉注释再扫描，避免注释中的示例调用误报
  const clean = src.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  for (const name of Object.keys(MODULES)) {
    const re = new RegExp('\\b' + name + '\\.([A-Za-z_$][\\w$]*)\\s*\\(', 'g');
    let m;
    while ((m = re.exec(clean))) {
      const method = m[1];
      if (!moduleApi[name].has(method)) {
        problems.push(`${f}: 调用 ${name}.${method}() 但该模块未定义此方法`);
      }
    }
  }
}

// 4) 扫描 window.melody.* / melody.* 调用，验证 preload 暴露
const preloadSrc = read(PRELOAD) || '';
const exposedBlock = (preloadSrc.match(/exposeInMainWorld\(\s*['"]melody['"]\s*,\s*\{([\s\S]*?)\n\s*\}\s*\)/) || [])[1] || '';
const exposed = new Set();
// 顶层键：行首空白 + key: （忽略 // 注释行）
exposedBlock.split('\n').forEach(line => {
  const t = line.replace(/\/\/[^\n]*/, '');
  const mm = t.match(/^\s{2,}([A-Za-z_$][\w$]*)\s*:/);
  if (mm) exposed.add(mm[1]);
});
if (!exposed.size) {
  problems.push('无法从 preload.js 解析出 melody 暴露的 API，请检查格式');
} else {
  notes.push(`melody: ${exposed.size} 个 IPC API`);
  const cleanRenderer = rendererSrc.replace(/\/\/[^\n]*/g, '').replace(/\/\*[\s\S]*?\*\//g, '');
  const melRe = /(?:window\.)?melody\.([A-Za-z_$][\w$]*)/g;
  let m;
  const seen = new Set();
  while ((m = melRe.exec(cleanRenderer))) {
    const key = m[1];
    if (seen.has(key)) continue;
    seen.add(key);
    if (!exposed.has(key)) problems.push(`渲染层调用 melody.${key} 但 preload 未暴露`);
  }
}

// 5) 语法检查（用 node --check 逐个文件）
const { execFileSync } = require('child_process');
for (const { f, src } of allSrc) {
  const full = path.join(JS_DIR, f);
  try {
    execFileSync(process.execPath, ['--check', full], { stdio: 'pipe' });
  } catch (e) {
    problems.push(`${f}: 语法错误 - ${String(e.stderr || e.message).split('\n')[0]}`);
  }
}
for (const p of [PRELOAD, path.join(ROOT, 'main.js')]) {
  try { execFileSync(process.execPath, ['--check', p], { stdio: 'pipe' }); }
  catch (e) { problems.push(`${path.basename(p)}: 语法错误 - ${String(e.stderr || e.message).split('\n')[0]}`); }
}

// 输出
console.log('=== AX Music 自检 ===');
notes.forEach(n => console.log('  · ' + n));
if (problems.length) {
  console.log('\n发现 ' + problems.length + ' 个问题：');
  problems.forEach(p => console.log('  ✗ ' + p));
  process.exit(1);
}
console.log('\n✓ 全部通过：模块接口、preload API、语法均正常');
process.exit(0);
