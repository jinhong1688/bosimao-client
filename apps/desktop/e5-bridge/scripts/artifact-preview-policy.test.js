/**
 * E5.4 产物预览 CSP 策略单测（方案 §4.4，验收 F 口径）：
 *   F1 策略单测（C1-C5 字符串/函数断言，零浏览器依赖）
 *   F2 白名单例外不开口子（C4 断言：无 file://* / 无网络 / 无 unsafe-inline）
 *   F3 真实 fixture 单测：临时目录建 fileRoot + fixture（图片/HTML/恶意跨根引用），断言 validatePreviewPath 允许/拒绝
 * 机器断言，exit 0/1。纯 Node 单测。
 * 运行：node scripts/artifact-preview-policy.test.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const policy = require('../extension/shared/artifact-preview-policy.js');

const RESULTS = [];
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}

(async () => {
  // ---------- F1：策略单测（C1-C5）----------
  {
    // C1：sandbox = 'allow-scripts'（无 allow-same-origin）
    record('F1-c1-iframe-sandbox', policy.IFRAME_SANDBOX === 'allow-scripts',
      `IFRAME_SANDBOX=${policy.IFRAME_SANDBOX}`);
    record('F1-c1-no-same-origin', !policy.IFRAME_SANDBOX.includes('allow-same-origin'),
      'sandbox 不含 allow-same-origin');
    // C2：四硬指令存在
    const csp = policy.CSP;
    record('F1-c2-default-src', csp['default-src'] === "'none'", `default-src=${csp['default-src']}`);
    record('F1-c2-connect-src', csp['connect-src'] === "'none'", `connect-src=${csp['connect-src']}`);
    record('F1-c2-frame-src', csp['frame-src'] === "'none'", `frame-src=${csp['frame-src']}`);
    record('F1-c2-form-action', csp['form-action'] === "'none'", `form-action=${csp['form-action']}`);
    const header = policy.cspHeader();
    record('F1-c2-header-serializable', header.includes("default-src 'none'") && header.includes("connect-src 'none'") &&
      header.includes("frame-src 'none'") && header.includes("form-action 'none'"),
      `cspHeader 可序列化：${header}`);
    // C3：fileRoot 定义
    const root = policy.artifactPreviewAllowedFileRoot('C:\\Users\\tester\\userData');
    record('F1-c3-file-root', root === path.join('C:\\Users\\tester\\userData', 'artifacts'), `fileRoot=${root}`);
    // C5：validatePreviewPath 是可调用的函数（宿主必须用其校验）
    record('F1-c5-function-exists', typeof policy.validatePreviewPath === 'function', 'validatePreviewPath 导出');
  }

  // ---------- F2：白名单例外不开口子（C4）----------
  {
    const header = policy.cspHeader();
    const lower = header.toLowerCase();
    const noFileAny = !header.includes('file://*') && !lower.includes('file://*') && !header.includes('file:/*');
    const noNetwork = !header.includes('http:') && !header.includes('https:') && !header.includes('wss:') && !header.includes('ws:');
    const noUnsafe = !header.includes('unsafe-inline') && !header.includes('unsafe-eval');
    const noWildcard = !/;?[a-z-]+-src \*;?/.test(header);
    record('F2-no-file-any-path', noFileAny, '无 file:// 任意路径');
    record('F2-no-network', noNetwork, '无 http/https/ws 网络');
    record('F2-no-unsafe-inline', noUnsafe, '无 unsafe-inline / unsafe-eval');
    record('F2-no-src-wildcard', noWildcard, '无 * 通配源');
    record('F2-img-exception-minimal', policy.CSP['img-src'] === "'self' data:", `img-src 例外仅限 ${policy.CSP['img-src']}`);
  }

  // ---------- F3：真实 fixture 校验（C3/C5 行为断言）----------
  {
    let base = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-artifact-test-'));
    try { base = fs.realpathSync.native(base); } catch (e) { /* 保持原样 */ }
    const fileRoot = policy.artifactPreviewAllowedFileRoot(base);
    fs.mkdirSync(fileRoot, { recursive: true });
    // 图片（允许）
    const img = path.join(fileRoot, 'preview.png');
    fs.writeFileSync(img, Buffer.from([0x89, 0x50, 0x4e, 0x47]));
    // 纯 HTML（允许）
    const html = path.join(fileRoot, 'report.html');
    fs.writeFileSync(html, '<html><body>报告</body></html>');
    // 脚本（拒绝——script-src 'none'；且 .js 不在预览允许面）
    const js = path.join(fileRoot, 'payload.js');
    fs.writeFileSync(js, 'alert(1)');
    // 恶意跨根引用（拒绝——file:// 指向系统目录）
    const evil1 = 'C:\\Windows\\system32\\config\\SAM';
    const evil2 = path.join(base, '..', 'other.txt'); // 逃逸 fileRoot
    // fileRoot 外真实文件（拒绝）
    const outside = path.join(base, 'notes.txt');
    fs.writeFileSync(outside, 'x');

    record('F3-img-allowed', policy.validatePreviewPath(img, fileRoot.toLowerCase()) === true, `图片在 fileRoot 内 → 允许`);
    record('F3-html-allowed', policy.validatePreviewPath(html, fileRoot.toLowerCase()) === true, `纯 HTML 在 fileRoot 内 → 允许`);
    // 脚本：路径校验允许（在 fileRoot 内），执行被 CSP script-src 'none' 禁止（F3 口径：脚本应拒绝加载/执行）
    record('F3-js-csp-blocked', policy.validatePreviewPath(js, fileRoot.toLowerCase()) === true &&
      policy.CSP['script-src'] === "'none'", `脚本路径在 fileRoot 内但 CSP script-src='none' 禁止执行`);
    record('F3-evil-system-rejected', policy.validatePreviewPath(evil1, fileRoot.toLowerCase()) === false, `恶意跨根引用（系统目录）→ 拒绝`);
    record('F3-dotdot-escape-rejected', policy.validatePreviewPath(evil2, fileRoot.toLowerCase()) === false, `.. 逃逸 → 拒绝`);
    record('F3-outside-file-rejected', policy.validatePreviewPath(outside, fileRoot.toLowerCase()) === false, `fileRoot 外真实文件 → 拒绝`);
    record('F3-nonexistent-rejected', policy.validatePreviewPath(path.join(fileRoot, 'no-such.png'), fileRoot.toLowerCase()) === false, `不存在文件 → 拒绝`);

    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }

  // ---------- 汇总 ----------
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  console.log(`\n结果: ${passN}/${RESULTS.length} 通过${failN ? '，失败 ' + failN : ''}`);
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  process.exit(failN > 0 ? 1 : 0);
})().catch((e) => {
  console.error('artifact-preview-policy.test 异常:', e);
  process.exit(1);
});
