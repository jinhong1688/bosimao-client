/**
 * E5.4 会话权限单测（方案 §5）：permission.json 生成 + 跨会话隔离断言。
 * 机器断言，exit 0/1。纯 Node 单测。
 * 运行：node scripts/session.test.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sessionMod = require('../mcp-server/session.js');

const RESULTS = [];
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}

(async () => {
  // 独立数据目录（防污染真实 %LOCALAPPDATA%\bosimao\e5）
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-session-test-'));
  process.env.BOSIMAO_DATA_DIR = dataDir;
  // 清理缓存——dataDir 在模块加载时计算，需先设 env 再 require？已在顶部 require。
  // 注意：require 在 env 设置前已执行，sessionMod.dataDir() 每次调用实时读 env → OK。

  // D1：permission.json 生成（2 次创建 = 2 个不同 sessionId）
  const s1 = sessionMod.createSession({ uploadDirs: ['c:\\tmp\\uploads'], sandboxRulesVersion: 1, maxBytes: 104857600 });
  const s2 = sessionMod.createSession({ uploadDirs: ['c:\\tmp\\uploads'], sandboxRulesVersion: 1, maxBytes: 104857600 });
  record('D-session-generated', fs.existsSync(s1.file) && fs.existsSync(s2.file), `permission.json ×2 已生成`);
  record('D-session-id-16hex', /^[0-9a-f]{16}$/.test(s1.sessionId) && /^[0-9a-f]{16}$/.test(s2.sessionId),
    `sessionId=${s1.sessionId} / ${s2.sessionId}`);
  record('D-session-unique', s1.sessionId !== s2.sessionId, '2 次启动 2 个不同 sessionId（跨会话隔离基础）');

  // D2：permission.json 内容契约
  const p1 = JSON.parse(fs.readFileSync(s1.file, 'utf8'));
  record('D-permission-content', p1.sessionId === s1.sessionId && p1.createdAt &&
    p1.sandboxRulesVersion === 1 &&
    Array.isArray(p1.writeScope.uploadDirs) && p1.writeScope.uploadDirs.length === 1 &&
    Array.isArray(p1.writeScope.restoreSessions) && p1.writeScope.restoreSessions.length === 0,
    `sessionId 绑定 + writeScope + restoreSessions 默认空（跨会话必人审）`);
  record('D-permission-backup', p1.backup && p1.backup.maxBytes === 104857600 && p1.backup.dir,
    `backup 配额声明 maxBytes=${p1.backup && p1.backup.maxBytes}`);

  // D3：跨会话隔离（readSession 审计 + 旧会话文件保留）
  const readBack = sessionMod.readSession(s1.sessionId);
  record('D-cross-session-audit', readBack && readBack.sessionId === s1.sessionId, '旧会话 permission 可审计读取（保留不删除）');
  record('D-cross-session-isolation', readBack && readBack.sessionId !== s2.sessionId, '会话 ID 互不共享');

  // D4：数据目录布局（sessions/<id>/permission.json + .modify_backup 由 backup 模块管理）
  record('D-layout', fs.existsSync(path.join(dataDir, 'sessions', s1.sessionId, 'permission.json')),
    `sessions/${s1.sessionId}/permission.json 落位正确`);

  // 清理
  try { fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }

  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  console.log(`\n结果: ${passN}/${RESULTS.length} 通过${failN ? '，失败 ' + failN : ''}`);
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  process.exit(failN > 0 ? 1 : 0);
})().catch((e) => {
  console.error('session.test 异常:', e);
  process.exit(1);
});
