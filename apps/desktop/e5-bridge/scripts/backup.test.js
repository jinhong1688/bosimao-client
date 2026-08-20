/**
 * E5.4 修改备份五要素单测（方案 §3，验收 E 口径）：
 *   ① 位置 .modify_backup\ ② 命名 SHA256+时间戳+vN ③ 100MB LRU 淘汰 ④ 会话绑定（跨会话 needs_confirm）⑤ 恢复 hash 相等
 * 状态机：备份成功才允许变更；恢复后 hash 相等断言。
 * 机器断言，exit 0/1。纯 Node 单测。
 * 运行：node scripts/backup.test.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { ModifyBackup, sha256File } = require('../mcp-server/backup.js');

const RESULTS = [];
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}

(async () => {
  let base = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-backup-test-'));
  try { base = fs.realpathSync.native(base); } catch (e) { /* 保持原样 */ }
  const bak = new ModifyBackup(path.join(base, '.modify_backup'), 104857600);
  const target = path.join(base, 'docs', 'order.xlsx');
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, Buffer.from('订单数据 v1'));

  // ---------- 要素② 命名 + 要素① 位置 ----------
  {
    const r1 = bak.backupFile(target, 'session-A');
    const okName = r1 && /^[0-9a-f]{64}\.\d{8}T\d{6}\.v1\.bak$/.test(r1.backupId);
    record('B-naming-format', okName, `backupId=${r1 && r1.backupId}`);
    record('B-location', fs.existsSync(path.join(base, '.modify_backup', r1.backupId)) && fs.existsSync(path.join(base, '.modify_backup', 'meta', r1.backupId + '.json')),
      '备份文件 + meta 落在 .modify_backup\\');
    record('B-meta-content', r1.meta.sourcePath === target.toLowerCase() && r1.meta.sessionId === 'session-A' && r1.meta.contentHash === sha256File(target),
      'meta 记录 sourcePath/sessionId/contentHash');
  }

  // ---------- 覆盖 → v2 递增 ----------
  {
    fs.writeFileSync(target, Buffer.from('订单数据 v2（已改价）'));
    const r2 = bak.backupFile(target, 'session-A');
    record('B-version-increment', r2 && r2.meta.version === 2 && /\.v2\.bak$/.test(r2.backupId), `覆盖后新版本 backupId=${r2.backupId}`);
    const list = bak.listBackups(target);
    record('B-list-versions', list.length === 2 && list[0].version === 1 && list[1].version === 2, `同路径 2 份备份 v1/v2 可区分`);
  }

  // ---------- 删除 → 恢复 → hash 相等（状态机 ④ + 要素⑤）----------
  {
    const bakContent = fs.readFileSync(target); // 当前内容 = v2
    const hashBefore = sha256File(target);
    fs.unlinkSync(target); // 删除
    const list = bak.listBackups(target);
    const r = bak.restore({ backupId: list[1].backupId, targetPath: target, sessionId: 'session-A' });
    record('B-restore-ok', r.ok, r.ok ? `恢复成功 hash=${r.hash.slice(0, 16)}…` : `失败: ${r.reason}`);
    const hashAfter = sha256File(target);
    record('B-restore-hash-equal', r.ok && hashAfter === hashBefore, `删除后恢复 → hash 相等（${hashAfter.slice(0, 16)}…）`);
    record('B-restore-content-match', r.ok && hashAfter === r.meta.contentHash && hashAfter === r.hash,
      '恢复后 hash 与备份 meta.contentHash 相等断言');
  }

  // ---------- 覆盖回滚（恢复前自动备份当前内容）----------
  {
    const listBefore = bak.listBackups(target);
    // 当前文件存在（v2 内容）→ restore v1 → 恢复前自动备份当前（v3）
    const r = bak.restore({ backupId: listBefore[0].backupId, targetPath: target, sessionId: 'session-A' });
    const listAfter = bak.listBackups(target);
    record('B-overwrite-rollback', r.ok && listAfter.length === listBefore.length + 1 && listAfter[listAfter.length - 1].version === listBefore.length + 1,
      `恢复前自动备份当前内容（v${listBefore.length + 1}），覆盖可回滚`);
    record('B-restore-v1-content', r.ok && fs.readFileSync(target, 'utf8') === '订单数据 v1', '恢复 v1 → 内容为原始 v1');
  }

  // ---------- 要素④ 跨会话恢复 needs_confirm ----------
  {
    const list = bak.listBackups(target);
    const r = bak.restore({ backupId: list[0].backupId, targetPath: target, sessionId: 'session-B' });
    record('B-cross-session-needs-confirm', !r.ok && r.code === 'needs_confirm', `${r.code}: 跨会话（备份 session-A → 当前 session-B）强制人审`);
    const r2 = bak.restore({ backupId: list[0].backupId, targetPath: target, sessionId: 'session-B', allowCrossSession: true });
    record('B-cross-session-allowed-after-confirm', r2.ok, r2.ok ? '人审批准后（allowCrossSession）跨会话可恢复' : `失败: ${r2.reason}`);
  }

  // ---------- 负向：目标 ≠ 原路径 → outside ----------
  {
    const list = bak.listBackups(target);
    const other = path.join(base, 'other.txt');
    const r = bak.restore({ backupId: list[0].backupId, targetPath: other, sessionId: 'session-A' });
    record('B-target-mismatch-outside', !r.ok && r.code === 'outside', `${r.code}: 恢复目标必须等于原备份路径`);
  }

  // ---------- 要素③ 100MB LRU 淘汰 ----------
  {
    // 独立小配额 backup 实例：maxBytes=3000，装 3×1000B → 第 4 个进来淘汰最旧
    const mini = new ModifyBackup(path.join(base, 'mini_backup'), 3000);
    const files = [];
    for (let i = 1; i <= 4; i++) {
      const f = path.join(base, `lr${i}.txt`);
      fs.writeFileSync(f, Buffer.alloc(1000, i));
      const r = mini.backupFile(f, 'session-A');
      if (r) files.push(r.backupId);
      // 保持每个文件时间戳有差异（淘汰按 mtime；同毫秒可能并列）
      await new Promise((r) => setTimeout(r, 15));
    }
    const total = mini.currentBytes();
    const lr1Exists = fs.existsSync(path.join(mini.dir, files[0]));
    const lr4Exists = fs.existsSync(path.join(mini.dir, files[3]));
    record('B-lru-evict-oldest', !lr1Exists && lr4Exists, `超限后最旧（${files[0]}）被淘汰，最新（${files[3]}）保留`);
    record('B-lru-under-quota', total <= 3000, `淘汰后总字节 ${total} ≤ 3000`);
    // meta 同步删除
    const lr1Meta = fs.existsSync(path.join(mini.metaDir, files[0] + '.json'));
    record('B-lru-meta-synced', !lr1Meta, '被淘汰备份的 meta 同步删除');
  }

  // ---------- 状态机：备份失败阻断（源不存在 = 无需备份；非文件拒绝）----------
  {
    const r1 = bak.backupFile(path.join(base, 'no-such-file.txt'), 'session-A');
    record('B-missing-source-null', r1 === null, '源不存在 → 返回 null（不产生备份）');
    const r2 = bak.backupFile(path.join(base, 'docs'), 'session-A'); // 目录
    record('B-dir-source-null', r2 === null, '非文件源 → 返回 null');
  }

  // ---------- 汇总 ----------
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  console.log(`\n结果: ${passN}/${RESULTS.length} 通过${failN ? '，失败 ' + failN : ''}`);
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  process.exit(failN > 0 ? 1 : 0);
})().catch((e) => {
  console.error('backup.test 异常:', e);
  process.exit(1);
});
