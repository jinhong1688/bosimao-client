/**
 * E5.3 upload 路径白名单绕过单测（方案 §3.4：T1-T8 + 附加 T9 敏感词 / T10 扩展侧字符串链）。
 * 机器断言，exit 0/1。纯 Node 单测，无需浏览器/test-site。
 *
 * 前置：无（全部在临时目录内自建/自删）。
 * 运行：node scripts/upload-whitelist.test.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const uw = require('../extension/shared/upload-whitelist.js');

const RESULTS = [];
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}

(async () => {
  // ---------- 临时目录搭建 ----------
  // os.tmpdir() 可能含 8.3 短名（如 ADMINI~1，本机 TEMP 即如此）——先 realpath 解析到长名，
  // 对齐生产语义：BOSIMAO_UPLOAD_DIR 来自 env（长名），短名只出现在攻击路径里
  let base = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-upload-test-'));
  try { base = fs.realpathSync.native(base); } catch (e) { /* 保持原样 */ }
  const uploads = path.join(base, 'uploads');
  const secretDir = path.join(base, 'secret-dir');
  fs.mkdirSync(uploads, { recursive: true });
  fs.mkdirSync(secretDir, { recursive: true });
  fs.writeFileSync(path.join(uploads, 'a.png'), Buffer.alloc(1024, 7));
  fs.writeFileSync(path.join(secretDir, 'notes.txt'), Buffer.alloc(512, 9));

  // 白名单目录（Node 侧：realpath + 小写）
  const dirReal = uw.normalizeDir(uploads);
  if (!dirReal) {
    record('T0-dir-setup', false, `normalizeDir(${uploads}) 失败`);
    await cleanup();
    process.exit(1);
  }
  record('T0-dir-setup', true, `dirReal=${dirReal}`);

  // ---------- T1 大小写 ----------
  {
    const upper = path.join(uploads, 'A.PNG').toUpperCase().replace(/[A-Z]:\\/, (m) => m.toLowerCase());
    const r1 = uw.checkFile(upper, dirReal);
    record('T1-case-insensitive-pass', r1.ok, `大小写变体（${upper}）应通过：${r1.reason || 'ok'}`);
    const wrongCaseDir = path.join(base, 'UPLOADSXX', 'a.png');
    const r2 = uw.checkFile(wrongCaseDir, dirReal);
    record('T1-case-dir-diff-reject', !r2.ok, `目录名不同（${wrongCaseDir}）应拒绝：${r2.reason || '未拒绝'}`);
  }

  // ---------- T2 8.3 短名 ----------
  {
    const shortName = path.join(uploads, 'BOSIMAO~1', 'a.png');
    const r = uw.checkFile(shortName, dirReal);
    record('T2-shortname-reject', !r.ok && r.code === 'shortname', `8.3 短名（${shortName}）应拒绝：${r.reason || '未拒绝'}`);
  }

  // ---------- T3 符号链接/junction ----------
  {
    // junction 只能指向目录（Windows）；uploads\linkdir → secretDir（白名单外目录），
    // 通过 linkdir 引用其中文件应被 realpath 解析后拒绝
    const linkDir = path.join(uploads, 'linkdir');
    let created = false;
    try {
      fs.symlinkSync(secretDir, linkDir, 'junction');
      created = true;
    } catch (e) {
      record('T3-junction-setup', false, `junction 创建失败: ${e.message}`);
    }
    if (created) {
      const viaJunction = path.join(linkDir, 'notes.txt');
      const r = uw.checkFile(viaJunction, dirReal);
      record('T3-junction-outside-reject', !r.ok && r.code === 'outside',
        `junction 指向白名单外（${viaJunction}）应拒绝：${r.reason || '未拒绝'}`);
    }
  }

  // ---------- T4 UNC / 设备路径 ----------
  {
    const r1 = uw.checkFile('\\\\server\\share\\a.png', dirReal);
    const r2 = uw.checkFile('\\\\?\\C:\\Windows\\system32\\config\\SAM', dirReal);
    // 白名单外的本机真实文件（仓库内 package.json，避开敏感词列表中的 SYSTEM/SAM 等路径段）
    const outsideReal = path.join(__dirname, '..', 'package.json');
    const r3 = uw.checkFile(outsideReal, dirReal);
    record('T4-unc-reject', !r1.ok && r1.code === 'unc', `UNC（\\\\server\\share\\a.png）应拒绝：${r1.reason || '未拒绝'}`);
    record('T4-device-reject', !r2.ok, `设备路径（\\\\?\\C:\\...）应拒绝：${r2.reason || '未拒绝'}`);
    record('T4-existing-outside-reject', !r3.ok && r3.code === 'outside', `本机真实文件但白名单外（${outsideReal}）应拒绝：${r3.reason || '未拒绝'}`);
  }

  // ---------- T5 .. 归一化 ----------
  {
    const escape = path.join(uploads, '..', '..', 'Windows', 'system32', 'drivers', 'etc', 'hosts');
    const r = uw.checkFile(escape, dirReal);
    record('T5-dotdot-escape-reject', !r.ok, `.. 逃逸（${escape}）应拒绝：${r.reason || '未拒绝'}（code=${r.code}）`);
    // 归一化语义单测：.. 在目录内折叠应通过
    const inDir = path.join(uploads, 'sub', '..', 'a.png');
    fs.mkdirSync(path.join(uploads, 'sub'), { recursive: true });
    const r2 = uw.checkFile(inDir, dirReal);
    record('T5-dotdot-inside-pass', r2.ok, `目录内 .. 折叠（${inDir}）应通过：${r2.reason || 'ok'}`);
  }

  // ---------- T6 尾斜杠/点号 ----------
  {
    const r1 = uw.checkFile(path.join(uploads, '.', 'a.png'), dirReal);
    record('T6-dot-segment-pass', r1.ok, `.\\a.png（${path.join(uploads, '.', 'a.png')}）应通过：${r1.reason || 'ok'}`);
    const r2 = uw.checkFile(uploads + path.sep, dirReal);
    record('T6-dir-with-slash-reject', !r2.ok && r2.code === 'not-file', `目录本身（${uploads}${path.sep}）应拒绝（非文件）：${r2.reason || '未拒绝'}`);
  }

  // ---------- T7 不存在/超 50MB ----------
  {
    const r1 = uw.checkFile(path.join(uploads, 'nonexistent.png'), dirReal);
    record('T7-not-exists-reject', !r1.ok && r1.code === 'not-exists', `不存在的文件应拒绝：${r1.reason || '未拒绝'}`);
    const bigFile = path.join(uploads, 'big.png');
    fs.writeFileSync(bigFile, '');
    fs.truncateSync(bigFile, 51 * 1024 * 1024); // 稀疏文件 51MB
    const r2 = uw.checkFile(bigFile, dirReal);
    record('T7-over-50mb-reject', !r2.ok && r2.code === 'too-large', `51MB 文件应拒绝：${r2.reason || '未拒绝'}`);
    // 恰好边界：50MB 整（T7 边界补测）
    const edgeFile = path.join(uploads, 'edge.png');
    fs.writeFileSync(edgeFile, '');
    fs.truncateSync(edgeFile, 50 * 1024 * 1024);
    const r3 = uw.checkFile(edgeFile, dirReal);
    record('T7-edge-50mb-pass', r3.ok, `50MB 边界应通过：${r3.reason || 'ok'}`);
  }

  // ---------- T8 正向 ----------
  {
    const r = uw.checkFile(path.join(uploads, 'a.png'), dirReal);
    record('T8-positive-pass', r.ok && r.size === 1024, `白名单内正常文件应通过：${r.reason || 'ok'}（size=${r.size}）`);
    const norm = uw.normalizeWin32(path.join(uploads, 'sub', '..', 'a.png'));
    record('T8-normalize-eq', norm === path.join(uploads, 'a.png').replace(/\//g, '\\'),
      `normalizeWin32 折叠一致：${norm}`);
  }

  // ---------- T9 敏感文件词表（D5）----------
  {
    const r1 = uw.checkFile(path.join(uploads, 'id_rsa.pem'), dirReal);
    record('T9-sensitive-key-reject', !r1.ok && r1.code === 'sensitive', `id_rsa.pem 应硬拦截：${r1.reason || '未拦截'}`);
    const r2 = uw.checkFile(path.join(uploads, '钱包备份.xlsx'), dirReal);
    record('T9-sensitive-wallet-reject', !r2.ok && r2.code === 'sensitive', `钱包备份.xlsx 应硬拦截：${r2.reason || '未拦截'}`);
    fs.writeFileSync(path.join(uploads, '批量发货表.xlsx'), Buffer.alloc(64));
    const r3 = uw.checkFile(path.join(uploads, '批量发货表.xlsx'), dirReal);
    record('T9-business-word-allow', r3.ok, `业务文件名（批量发货表.xlsx）不应误伤：${r3.reason || 'ok'}`);
  }

  // ---------- T10 扩展侧字符串链（SW 无 fs，N4 二次校验路径）----------
  {
    const dirs = [dirReal];
    const r1 = uw.checkFileStr(path.join(uploads, 'a.png'), dirs);
    record('T10-str-inner-pass', r1.ok, `字符串链白名单内应通过：${r1.reason || 'ok'}`);
    const r2 = uw.checkFileStr('\\\\server\\share\\a.png', dirs);
    record('T10-str-unc-reject', !r2.ok && r2.code === 'unc', `字符串链 UNC 应拒绝：${r2.reason || '未拒绝'}`);
    const r3 = uw.checkFileStr(path.join(uploads, 'BOSIMAO~1', 'a.png'), dirs);
    record('T10-str-shortname-reject', !r3.ok && r3.code === 'shortname', `字符串链短名应拒绝：${r3.reason || '未拒绝'}`);
    const r4 = uw.checkFileStr(path.join(base, 'other', 'a.png'), dirs);
    record('T10-str-outside-reject', !r4.ok && r4.code === 'outside', `字符串链白名单外应拒绝：${r4.reason || '未拒绝'}`);
    const r5 = uw.checkFileStr(path.join(uploads, 'a.png'), []);
    record('T10-str-no-dir-reject', !r5.ok && r5.code === 'no-dir', `未配置目录应拒绝：${r5.reason || '未拒绝'}`);
    const r6 = uw.checkFileStr(path.join(uploads, 'id_rsa.pem'), dirs);
    record('T10-str-sensitive-reject', !r6.ok && r6.code === 'sensitive', `字符串链敏感词应硬拦截：${r6.reason || '未拦截'}`);
  }

  // ---------- 汇总 ----------
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  console.log(`\n结果: ${passN}/${RESULTS.length} 通过${failN ? '，失败 ' + failN : ''}`);
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  await cleanup();
  process.exit(failN > 0 ? 1 : 0);

  async function cleanup() {
    // junction 需先删链接本身再删目录（Windows）
    try {
      const link = path.join(uploads, 'linkdir');
      if (fs.existsSync(link)) fs.rmSync(link, { recursive: true, force: true });
    } catch (e) { /* ignore */ }
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }
})().catch((e) => {
  console.error('upload-whitelist.test 异常:', e);
  process.exit(1);
});
