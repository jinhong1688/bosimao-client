/**
 * lockfile：每次启动生成随机 secret + ephemeral 端口，写 0600 lockfile。
 * native host 启动时读取并连接。Windows 上 0600 不完全生效，依赖 %LOCALAPPDATA% 用户私有目录。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { LOCKFILE_NAME } = require('../extension/shared/constants.js');

function lockDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dir = path.join(base, 'bosimao');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

function lockfilePath() {
  if (process.env.BOSIMAO_LOCKFILE) return process.env.BOSIMAO_LOCKFILE;
  return path.join(lockDir(), LOCKFILE_NAME);
}

/**
 * 写 lockfile（含随机 secret）。返回 { path, port, secret }。
 * 注意：host 绑定 127.0.0.1 由 mcp-server 保证，此处仅记录。
 */
function writeLockfile(port) {
  const secret = crypto.randomBytes(32).toString('hex');
  const data = {
    proto: 'bosimao-bridge',
    host: '127.0.0.1',
    port,
    secret,
    pid: process.pid,
    ts: new Date().toISOString(),
  };
  const file = lockfilePath();
  fs.writeFileSync(file, JSON.stringify(data), { encoding: 'utf8', mode: 0o600 });
  return { path: file, port, secret };
}

function clearLockfile() {
  try { fs.unlinkSync(lockfilePath()); } catch (e) { /* 忽略 */ }
}

module.exports = { writeLockfile, clearLockfile, lockfilePath };
