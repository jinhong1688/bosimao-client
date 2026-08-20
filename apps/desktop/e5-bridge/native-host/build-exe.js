/**
 * 用 Node SEA（Single Executable Application）把 native host 打包成 native-host.exe。
 * 前提：node >= 20（建议 22），已 npm install postject（node_modules 或 npx 可用）。
 * 用法：node native-host/build-exe.js
 *
 * E5.2（D6/D8）：构建前先从 extension/shared/protocol.js + mask.js 生成 index-sea.js
 * 的内联片段（替换 @@inline-start/@@inline-end 标记区），根除"改 protocol.js 忘同步
 * index-sea.js"的漂移。改动协议逻辑后只需重跑构建。
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

const dir = __dirname;
// 官方 Node 才有 postject sentinel（WorkBuddy 内置 node 无 sentinel，SEA 注入会失败）。
// 收编后定位顺序：BOSIMAO_NODE_EXE 环境变量（优先）→ 常见官方安装路径 → 当前进程 node。
function findOfficialNode() {
  if (process.env.BOSIMAO_NODE_EXE) return process.env.BOSIMAO_NODE_EXE;
  const candidates = [
    path.join(process.env.ProgramFiles || 'C:\\Program Files', 'nodejs', 'node.exe'),
    path.join(process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)', 'nodejs', 'node.exe'),
  ];
  for (const c of candidates) {
    if (fs.existsSync(c)) return c;
  }
  return process.execPath;
}
const NODE_EXE = findOfficialNode();
const OUT = path.join(dir, 'native-host.exe');
const BLOB = path.join(dir, 'sea-prep.blob');
const CONFIG = path.join(dir, 'sea-config.json');
const FUSE = 'NODE_SEA_FUSE_fce680ab2cc467b6e072b8b5df1996b2';

const PROTOCOL_SRC = path.join(dir, '..', 'extension', 'shared', 'protocol.js');
const MASK_SRC = path.join(dir, '..', 'extension', 'shared', 'mask.js');
const INDEX_SEA = path.join(dir, 'index-sea.js');

/** 读文件并归一化行尾为 LF（仓库 autocrlf=true，index 存 LF） */
function readNormalized(file) {
  return fs.readFileSync(file, 'utf8').replace(/\r\n/g, '\n');
}

/**
 * 从源文件中提取"需内联到 index-sea.js"的代码片段。
 * - protocol.js：@@inline-begin / @@inline-end 标记区间（源文件唯一来源）
 * - mask.js：maskSecret 函数体（正则提取，mask 逻辑不含标记）
 */
function extractInline(sourceFile, kind) {
  const src = readNormalized(sourceFile);
  if (kind === 'protocol') {
    const m = src.match(/^\/\/ @@inline-begin\n([\s\S]*?)\n\/\/ @@inline-end$/m);
    if (!m) throw new Error(`protocol.js 缺少 @@inline-begin/@@inline-end 标记，无法生成内联`);
    return m[1];
  }
  if (kind === 'mask') {
    const m = src.match(/function maskSecret[\s\S]*?\n {2}\}/);
    if (!m) throw new Error(`mask.js 中未找到 maskSecret 函数，无法生成内联`);
    return m[0];
  }
  throw new Error('未知内联类型: ' + kind);
}

/** 用内联内容替换 index-sea.js 的标记区（@@inline-start:<name> 至 @@inline-end:<name>，按行处理） */
function replaceInlineRegion(indexSeaSrc, name, content) {
  const lines = indexSeaSrc.split('\n');
  const start = lines.findIndex((l) => l === `// @@inline-start:${name}`);
  const end = lines.findIndex((l) => l === `// @@inline-end:${name}`);
  if (start === -1 || end === -1 || end <= start) {
    throw new Error(`index-sea.js 缺少 @@inline-start:${name}/@@inline-end:${name} 标记`);
  }
  return [
    ...lines.slice(0, start),
    `// @@inline-start:${name}`,
    ...content.split('\n'),
    `// @@inline-end:${name}`,
    ...lines.slice(end + 1),
  ].join('\n');
}

/** [0/4] 构建前生成 index-sea.js 内联区（根除协议漂移） */
function syncInline() {
  const protocolInline = extractInline(PROTOCOL_SRC, 'protocol');
  const maskInline = extractInline(MASK_SRC, 'mask');
  const indexSea = readNormalized(INDEX_SEA);
  let out = replaceInlineRegion(indexSea, 'protocol', protocolInline);
  out = replaceInlineRegion(out, 'mask', maskInline);
  if (out !== indexSea) {
    fs.writeFileSync(INDEX_SEA, out, 'utf8');
    console.log('[0/4] index-sea.js 内联区已从 protocol.js/mask.js 同步');
  } else {
    console.log('[0/4] index-sea.js 内联区已是最新，无需改动');
  }
}

syncInline();

const config = {
  main: 'index-sea.js',
  output: 'sea-prep.blob',
  disableExperimentalSEAWarning: true,
  useSnapshot: false,
  useCodeCache: false,
};
fs.writeFileSync(CONFIG, JSON.stringify(config, null, 2));

function run(cmd, args, opts) {
  const r = spawnSync(cmd, args, { stdio: 'inherit', ...opts });
  if (r.status !== 0) process.exit(r.status || 1);
  return r;
}

console.log('[1/4] 生成 SEA blob...（node=' + NODE_EXE + '）');
run(NODE_EXE, ['--experimental-sea-config', CONFIG], { cwd: dir });

console.log('[2/4] 复制 node.exe → native-host.exe...');
fs.copyFileSync(NODE_EXE, OUT);

console.log('[3/4] 注入 blob...');
const postject = require('postject');
(async () => {
  const blob = fs.readFileSync(BLOB);
  await postject.inject(OUT, 'NODE_SEA_BLOB', blob, { sentinelFuse: FUSE });
  console.log('[ok] native-host.exe 生成:', OUT, fs.statSync(OUT).size, 'bytes');
  console.log('接下来：node native-host/install.js 注册；然后重新加载/重启浏览器扩展。');
})().catch((e) => {
  console.error('注入失败:', e);
  process.exit(1);
});
