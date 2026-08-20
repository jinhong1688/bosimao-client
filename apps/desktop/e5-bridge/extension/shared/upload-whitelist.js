/**
 * upload 路径白名单（E5.3，D5/D6/Q6 落案：双端 realpath 归一化，防大小写/8.3 短名/junction/UNC/.. 绕过）。
 * UMD：Node require（MCP 侧完整 fs 链）/ 浏览器 importScripts（扩展侧 SW 无 fs → 字符串归一化 + 前缀比对，N4）双兼容。
 *
 * 归一化链（方案 §3.1，双端同源实现，防语义漂移）：
 *   1. 拒空 / 拒相对路径（不以盘符 C:\ 开头）                → relative
 *   2. win32.normalize 展开 ./..（自定义实现，跨端一致）     → normalize（防 .. 逃逸）
 *   3. 拒 UNC / 设备路径（normalize 后以 \\ 开头，含 \\?\）  → unc
 *   4. 拒 8.3 短名（任一路径段含 ~，T2）                    → shortname
 *   5. fs.realpathSync.native 解析符号链接/junction（Node 侧）→ realpath（防 junction 指向目录外）
 *   6. toLowerCase()（Windows 大小写不敏感）                → case
 *   7. 白名单目录前缀比对（real 路径以 UPLOAD_DIR_REAL 开头）→ prefix
 *   8. fs.statSync：存在 + 是文件 + size ≤ 50MB（N3）        → stat
 *
 * 扩展侧（SW 无 fs）：复用 1-4 + 6-7（前缀比对），stat 结果由 MCP 侧透传（N4：MCP realpath 透传 + 扩展前缀二次校验）。
 * UPLOAD_SENSITIVE_WORDS（D5 定案：敏感文件子集，非业务动作词）：文件名命中即硬拦截，不进人审。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.uploadWhitelist = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /** N3：上传大小上限 50MB */
  const MAX_UPLOAD_BYTES = 50 * 1024 * 1024;

  /** D5：敏感文件子集词表（凭证/密钥/钱包/系统敏感区）。匹配：文件名+路径 toLowerCase().includes(词)。 */
  const UPLOAD_SENSITIVE_WORDS = [
    // 凭证/密钥类（文件名命中即硬拦截，不进人审）
    '证书', '密钥', '私钥', 'keystore', '证书请求', 'crl',
    'password', 'passwd', 'secret', 'credential', 'credentials',
    'id_rsa', 'id_dsa', '.pem', '.pfx', '.p12', '.cer', '.crt', '.key',
    'api.key', 'apikey', 'api_secret', 'token', 'access_token', 'bearer',
    // 钱包/助记词类
    '助记词', '钱包', 'wallet', 'seed', 'mnemonic', 'keystore.json',
    // 系统敏感区
    '.ssh', '.gnupg', 'ntuser.dat', 'SAM', 'SYSTEM', 'pagefile',
  ];

  /** 是否运行在 Node（有 fs）——扩展侧 SW 无 process/fs */
  function hasFs() {
    return typeof process !== 'undefined' && process.versions && !!process.versions.node;
  }

  /**
   * 纯字符串 win32 归一化（双端同源；语义对齐 path.win32.normalize 的 ./.. 展开）。
   * 返回归一化绝对路径（保持原大小写）或 null（空/相对/设备路径/.. 逃逸根目录）。
   */
  function normalizeWin32(p) {
    if (typeof p !== 'string' || !p.trim()) return null;
    p = p.trim();
    const isDrive = /^[a-zA-Z]:[\\/]/.test(p);
    const isUnc = p.startsWith('\\\\') || p.startsWith('//');
    if (!isDrive && !isUnc) return null; // 相对路径 → 拒
    if (p.startsWith('\\\\?\\') || p.startsWith('\\\\.\\') || p.startsWith('//?/')) return null; // 设备路径 → 拒
    const s = p.replace(/\//g, '\\');
    const root = isDrive ? s.slice(0, 3) : '\\\\';
    const parts = s.slice(isDrive ? 3 : 2).split('\\');
    const stack = [];
    for (let i = 0; i < parts.length; i++) {
      const part = parts[i];
      if (!part || part === '.') continue;
      if (part === '..') {
        if (stack.length === 0) return null; // .. 逃逸根目录 → 拒
        stack.pop();
      } else {
        stack.push(part);
      }
    }
    return root + stack.join('\\');
  }

  /** 8.3 短名检测（T2）：任一路径段含 ~（如 BOSIMAO~1）→ 拒 */
  function containsShortName(p) {
    return p.split('\\').some((seg) => seg.includes('~'));
  }

  /** 前缀比对（白名单目录/文件，大小写不敏感）：f === d 或 f 以 d\ 开头 */
  function isUnder(f, d) {
    const dir = String(d).replace(/\\+$/, '').toLowerCase();
    const file = String(f).toLowerCase();
    if (file === dir) return true;
    return file.startsWith(dir + '\\');
  }

  /** 敏感词检测：返回命中的词或 null */
  function hitUploadSensitive(text) {
    if (!text) return null;
    const t = String(text).toLowerCase();
    for (let i = 0; i < UPLOAD_SENSITIVE_WORDS.length; i++) {
      if (t.includes(UPLOAD_SENSITIVE_WORDS[i].toLowerCase())) return UPLOAD_SENSITIVE_WORDS[i];
    }
    return null;
  }

  /** 字符串侧校验（Node 与 SW 共用前半链；Node 侧再补 realpath/stat） */
  function strCheck(p) {
    const norm = normalizeWin32(p);
    if (!norm) return { ok: false, reason: '仅支持本机绝对路径（盘符 C:\\ 开头），相对路径/设备路径（\\\\?\\）拒绝', code: 'relative' };
    if (norm.startsWith('\\\\')) return { ok: false, reason: '不支持 UNC/网络路径', code: 'unc' };
    if (containsShortName(norm)) return { ok: false, reason: '路径包含 8.3 短名（~），请使用完整路径', code: 'shortname' };
    const hit = hitUploadSensitive(norm);
    if (hit) return { ok: false, reason: `上传敏感文件已硬拦截（命中「${hit}」），不允许自动执行。`, code: 'sensitive' };
    return { ok: true, path: norm, code: 'ok' };
  }

  /** Node 侧完整链：文件路径校验（realpath + 前缀 + stat） */
  function checkFileNode(filePath, dirReal) {
    const fs = require('node:fs');
    const s = strCheck(filePath);
    if (!s.ok) return s;
    if (!isUnder(s.path, dirReal)) return { ok: false, reason: '文件不在上传白名单目录内', code: 'outside' };
    let real;
    try {
      real = fs.realpathSync.native(s.path);
    } catch (e) {
      return { ok: false, reason: '文件不存在或不可访问', code: 'not-exists' };
    }
    // realpath 后可能把大小写/短名解析成真实路径；前缀比对基于小写
    if (!isUnder(real, dirReal)) return { ok: false, reason: '文件不在上传白名单目录内（realpath 后越界）', code: 'outside' };
    // 符号链接目标文件名同样过敏感词表
    const realHit = hitUploadSensitive(real);
    if (realHit) return { ok: false, reason: `上传敏感文件已硬拦截（命中「${realHit}」），不允许自动执行。`, code: 'sensitive' };
    let st;
    try {
      st = fs.statSync(real);
    } catch (e) {
      return { ok: false, reason: '文件不存在或不可访问', code: 'not-exists' };
    }
    if (!st.isFile()) return { ok: false, reason: '目标不是文件（目录/设备）', code: 'not-file' };
    if (st.size > MAX_UPLOAD_BYTES) {
      return { ok: false, reason: `文件超过大小上限（${MAX_UPLOAD_BYTES / 1024 / 1024}MB）`, code: 'too-large' };
    }
    return { ok: true, path: real, size: st.size, code: 'ok' };
  }

  /**
   * 扩展侧（SW，无 fs）校验：字符串归一化 + 前缀比对 + 敏感词。
   * dirs：MCP 经 bridge_set_upload_dir 下发的白名单目录数组（realpath+小写）。
   * stat 大小校验由调用方用 _uploadStat（MCP 透传）处理。
   */
  function checkFileStr(filePath, dirs) {
    const s = strCheck(filePath);
    if (!s.ok) return s;
    if (!Array.isArray(dirs) || !dirs.length) return { ok: false, reason: '未配置上传白名单目录', code: 'no-dir' };
    if (!dirs.some((d) => isUnder(s.path, d))) return { ok: false, reason: '文件不在上传白名单目录内（扩展侧二次校验）', code: 'outside' };
    return { ok: true, path: s.path, size: null, code: 'ok' };
  }

  /**
   * 统一入口（Node 侧自动走完整链；SW 侧走字符串链）。
   * dirArg：Node 侧=白名单目录 realpath+小写字符串；SW 侧=目录数组。
   */
  function checkFile(filePath, dirArg) {
    if (!filePath || typeof filePath !== 'string' || !filePath.trim()) {
      return { ok: false, reason: '路径为空', code: 'empty' };
    }
    if (hasFs()) {
      if (typeof dirArg !== 'string' || !dirArg) return { ok: false, reason: '未配置上传白名单目录', code: 'no-dir' };
      return checkFileNode(filePath, dirArg);
    }
    return checkFileStr(filePath, dirArg);
  }

  /** 白名单目录归一化（Node 侧）：realpath + 小写，返回目录字符串；SW 侧直接字符串归一化+小写 */
  function normalizeDir(dirPath) {
    if (!dirPath || typeof dirPath !== 'string' || !dirPath.trim()) return null;
    if (!hasFs()) {
      const s = strCheck(dirPath);
      return s.ok ? s.path.toLowerCase().replace(/\\+$/, '') : null;
    }
    const fs = require('node:fs');
    const s = strCheck(dirPath);
    if (!s.ok) return null;
    let real;
    try {
      real = fs.realpathSync.native(s.path);
    } catch (e) {
      return null;
    }
    return real.toLowerCase().replace(/\\+$/, '');
  }

  return {
    MAX_UPLOAD_BYTES,
    UPLOAD_SENSITIVE_WORDS,
    normalizeWin32,
    containsShortName,
    isUnder,
    hitUploadSensitive,
    checkFile,
    checkFileStr,
    normalizeDir,
  };
});
