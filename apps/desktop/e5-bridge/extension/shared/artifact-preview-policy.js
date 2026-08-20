/**
 * 产物预览宿主策略（E5.4，D5=B 落案：宿主侧策略文档交付，扩展内零 iframe/CSP 代码）。
 * UMD：Node require / 浏览器 importScripts 双兼容。
 *
 * 交付给 MCP client / 桌面侧宿主的消费契约（C1-C5）：
 *   C1 渲染预览 iframe 必须带 sandbox="allow-scripts"（禁 allow-same-origin）
 *   C2 宿主必须应用 CSP：default-src 'none'; connect-src 'none'; frame-src 'none'; form-action 'none'
 *      （可经 CSP meta 或响应头注入）
 *   C3 产物文件必须落在 artifactPreviewAllowedFileRoot(userDataDir) 内（realpath 前缀校验）
 *   C4 白名单例外不开口子：img-src 例外仅限 fileRoot 前缀（'self'）+ 受控 data:，无 file:// 任意路径、无网络、无 unsafe-inline
 *   C5 宿主必须用 validatePreviewPath 校验（不得自行拼接字符串）
 *
 * fileRoot 语义对齐 Codex artifactPreviewAllowedFileRoot=composer-images：用户数据目录下 artifacts/ 专用根。
 * validatePreviewPath 复用 upload-whitelist.js 归一化链（T1-T8：normalizeWin32→拒 UNC/短名→realpath→小写→isUnder），
 * 防 .. / junction / 8.3 短名逃逸。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./upload-whitelist.js'));
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.artifactPreviewPolicy = factory(globalThis.BosimaoShared.uploadWhitelist);
  }
})(typeof self !== 'undefined' ? self : this, function (uw) {
  'use strict';

  /** C1：iframe sandbox 属性。禁 allow-same-origin（S 卡 §2 L48 实证） */
  const IFRAME_SANDBOX = 'allow-scripts';

  /**
   * C2/C4：CSP 指令表。四硬指令 default-src/connect-src/frame-src/form-action = 'none'；
   * 例外最小集：img-src 仅 'self'（fileRoot 同源）+ 受控 data:；script-src/style-src 默认 'none'（不含 unsafe-inline）。
   */
  const CSP = {
    'default-src': "'none'",
    'connect-src': "'none'",
    'frame-src': "'none'",
    'form-action': "'none'",
    'img-src': "'self' data:",
    'script-src': "'none'",
    'style-src': "'none'",
  };

  /** CSP 序列化（C2：供宿主直接注入 meta / 响应头） */
  function cspHeader() {
    return Object.entries(CSP).map(([k, v]) => `${k} ${v}`).join('; ');
  }

  /** C3：产物文件根 = 用户数据目录下 artifacts/（对齐 Codex composer-images 语义） */
  function artifactPreviewAllowedFileRoot(userDataDir) {
    return require('node:path').join(userDataDir, 'artifacts');
  }

  /** 是否运行在 Node（有 fs）——浏览器侧用字符串归一 + 前缀比对 */
  function hasFs() {
    return typeof process !== 'undefined' && process.versions && !!process.versions.node;
  }

  /**
   * C3/C5：产物预览路径校验（realpath 前缀校验，复用 upload-whitelist T1-T8 链）。
   * fileRoot：artifactPreviewAllowedFileRoot 返回值（需已归一：Node 侧 realpath+小写）。
   * 返回 bool：file:// 任意路径 = false；fileRoot 内 = true；.. / junction / 8.3 短名 = false。
   */
  function validatePreviewPath(filePath, fileRoot) {
    if (!filePath || !fileRoot) return false;
    const s = uw.normalizeWin32(filePath);
    if (!s) return false;
    if (s.startsWith('\\\\')) return false; // UNC/网络路径
    if (uw.containsShortName(s)) return false; // 8.3 短名
    const hit = uw.hitUploadSensitive(s);
    if (hit) return false; // 敏感词（凭证/系统敏感区）不进预览
    if (hasFs()) {
      const fs = require('node:fs');
      let real;
      try { real = fs.realpathSync.native(s); } catch (e) { return false; } // 不存在 → 拒绝
      return uw.isUnder(real, fileRoot);
    }
    // 浏览器侧（宿主多为 Node 进程；浏览器侧仅字符串前缀，供 SW 场景兜底）
    return uw.isUnder(s, fileRoot);
  }

  return {
    IFRAME_SANDBOX,
    CSP,
    cspHeader,
    artifactPreviewAllowedFileRoot,
    validatePreviewPath,
  };
});
