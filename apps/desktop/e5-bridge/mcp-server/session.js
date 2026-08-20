/**
 * 会话权限（E5.4，§5 落案）：每会话生成 permission.json，写集范围随会话。
 * - sessionId = sha256(hostname + pid + startTime + random) 前 16 位
 * - 位置：BOSIMAO_DATA_DIR/sessions/<sessionId>/permission.json（BOSIMAO_DATA_DIR 缺省 = %LOCALAPPDATA%\bosimao\e5）
 * - 跨会话隔离铁律：permission.json 不跨会话共享；旧会话文件保留（审计）不删除；
 *   restoreSessions 默认空 = 跨会话恢复必人审（backup.js 会话绑定判定）
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

/** 用户数据目录（备份/会话落点）。env BOSIMAO_DATA_DIR 覆盖；缺省对齐 lockfile/log 的 %LOCALAPPDATA%\bosimao 模式 */
function dataDir() {
  const base = process.env.BOSIMAO_DATA_DIR ||
    path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'bosimao', 'e5');
  fs.mkdirSync(base, { recursive: true });
  return base;
}

/** 生成会话 ID：sha256(hostname|pid|startTime|random) 前 16 位（每进程启动唯一） */
function createSessionId() {
  const seed = `${os.hostname()}|${process.pid}|${Date.now()}|${crypto.randomBytes(16).toString('hex')}`;
  return crypto.createHash('sha256').update(seed).digest('hex').slice(0, 16);
}

/**
 * 创建本会话 permission.json。返回 { sessionId, permission, file }。
 * opts.uploadDirs：本会话有效上传目录（BOSIMAO_UPLOAD_DIR 归一化结果）
 * opts.sandboxRulesVersion：sandbox-rules.json version（缺省 1）
 * opts.maxBytes：备份配额（缺省 104857600 = 100MB）
 */
function createSession(opts) {
  opts = opts || {};
  const sessionId = createSessionId();
  const sessionsRoot = path.join(dataDir(), 'sessions');
  const dir = path.join(sessionsRoot, sessionId);
  fs.mkdirSync(dir, { recursive: true });
  const backupDir = path.join(dataDir(), '.modify_backup');
  const permission = {
    sessionId,
    createdAt: new Date().toISOString(),
    sandboxRulesVersion: opts.sandboxRulesVersion || 1,
    writeScope: {
      uploadDirs: opts.uploadDirs || [],
      fileRulesHit: [],       // 本会话实际命中的白名单路径（审计用）
      restoreSessions: [],    // 允许免人审恢复的会话 ID（默认空 = 跨会话必人审）
    },
    backup: {
      dir: backupDir,
      maxBytes: opts.maxBytes || 104857600,
      currentBytes: 0,
    },
  };
  const file = path.join(dir, 'permission.json');
  fs.writeFileSync(file, JSON.stringify(permission, null, 2));
  return { sessionId, permission, file };
}

/** 读指定会话 permission（跨会话审计用；不存在返回 null） */
function readSession(sessionId) {
  if (!sessionId) return null;
  try {
    const f = path.join(dataDir(), 'sessions', sessionId, 'permission.json');
    return JSON.parse(fs.readFileSync(f, 'utf8'));
  } catch (e) {
    return null;
  }
}

module.exports = { createSession, createSessionId, dataDir, readSession };
