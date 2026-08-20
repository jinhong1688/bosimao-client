/**
 * e5-bridge 测试聚合入口（E5.3 P2-3：e5-bridge 质量门 test 脚本）。
 *
 * 聚合 8 项：
 *   1. scripts/upload-whitelist.test.js  —— 上传白名单双端归一化单测（纯 node）
 *   2. scripts/sandbox-gate.test.js       —— E5.4 deny-write 四步链单测（纯 node）
 *   3. scripts/backup.test.js             —— E5.4 修改备份五要素单测（纯 node）
 *   4. scripts/session.test.js            —— E5.4 会话权限单测（纯 node）
 *   5. scripts/artifact-preview-policy.test.js —— E5.4 产物预览 CSP 策略单测（纯 node）
 *   6. scripts/version-check.js           —— schema/工具数/版本一致性校验（纯 node）
 *   7. scripts/e2e.js                     —— P1-P7 全流程（live：test-site + 浏览器）
 *   8. scripts/security-regression.js     —— 安全层回归 SR-11~20（live：test-site + 浏览器）
 *
 * 用法：node scripts/run-tests.js [--unit] [--chrome=<path>]
 *   --unit     只跑纯 node 单测（upload-whitelist + sandbox-gate + backup + session + artifact-preview + version-check），不依赖浏览器
 *   --chrome=  指定浏览器路径（缺省自动探测：Edge → 仓库 .cft Chrome）
 * 任一子测试失败 → 整体 exit 1。
 *
 * live 前置（与 e2e.js 一致）：native host exe（node native-host/build-exe.js）、
 * test-site（node test-site/server.js，127.0.0.1:5173）。前置缺失时如实执行并报失败，
 * 不静默跳过（避免把环境问题伪装成通过）。
 */
'use strict';

const { spawnSync } = require('node:child_process');
const fs = require('node:fs');
const http = require('node:http');
const path = require('node:path');

const ROOT = path.join(__dirname, '..');
const args = process.argv.slice(2);
const ONLY_UNIT = args.includes('--unit');
const CHROME = (() => {
  const m = args.find((a) => a.startsWith('--chrome='));
  if (m) return m.slice(9);
  const edge = 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (fs.existsSync(edge)) return edge;
  const chrome = 'C:/Program Files/Google/Chrome/Application/chrome.exe';
  if (fs.existsSync(chrome)) return chrome;
  const cft = path.join(ROOT, '.cft', 'chrome-win64', 'chrome.exe');
  if (fs.existsSync(cft)) return cft;
  return null;
})();

function checkTestSite() {
  return new Promise((resolve) => {
    const req = http.get({ host: '127.0.0.1', port: 5173, path: '/', timeout: 2500 }, (res) => {
      res.resume();
      resolve(res.statusCode === 200);
    });
    req.on('timeout', () => { req.destroy(); resolve(false); });
    req.on('error', () => resolve(false));
  });
}

function run(script, label, extraArgs = []) {
  const r = spawnSync(process.execPath, [path.join(ROOT, 'scripts', script), ...extraArgs], {
    stdio: 'inherit',
    env: { ...process.env },
  });
  const ok = r.status === 0;
  console.log(`\n==== [${ok ? 'PASS' : 'FAIL'}] ${label}（exit=${r.status}）====`);
  return ok;
}

(async () => {
  const unit1 = run('upload-whitelist.test.js', 'upload-whitelist 单测');
  const unit2 = run('sandbox-gate.test.js', 'sandbox-gate deny-write 单测');
  const unit3 = run('backup.test.js', 'backup 修改备份单测');
  const unit4 = run('session.test.js', 'session 会话权限单测');
  const unit5 = run('artifact-preview-policy.test.js', 'artifact-preview 策略单测');
  const unit6 = run('version-check.js', 'version/schema 一致性');
  let live1 = true;
  let live2 = true;

  if (!ONLY_UNIT) {
    if (!CHROME) {
      console.error('[run-tests] 未找到浏览器（Edge 或仓库 .cft Chrome）。live 测试无法运行。');
      process.exit(1);
    }
    const siteUp = await checkTestSite();
    console.log(`[run-tests] test-site 127.0.0.1:5173: ${siteUp ? 'UP' : 'DOWN'}；浏览器: ${CHROME}`);
    if (!siteUp) {
      console.error('[run-tests] test-site 未运行（node test-site/server.js）。live 测试将失败，属环境问题。');
    }
    live1 = run('e2e.js', 'e2e P1-P7 全流程', [`--chrome=${CHROME}`]);
    live2 = run('security-regression.js', 'security-regression SR 回归', [`--chrome=${CHROME}`]);
  }

  const allOk = unit1 && unit2 && unit3 && unit4 && unit5 && unit6 && live1 && live2;
  console.log(`\n========== 聚合结果：${allOk ? 'ALL PASS' : 'HAS FAILURE'} ==========`);
  process.exit(allOk ? 0 : 1);
})().catch((e) => {
  console.error('run-tests 异常:', e);
  process.exit(1);
});
