/**
 * MCP server 全程 JSONL 日志（P5-⑥）。落盘前统一遮罩敏感字段。
 * 路径：%LOCALAPPDATA%/bosimao/logs/mcp-server-YYYY-MM-DD.jsonl
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { maskObject, maskText } = require('../extension/shared/mask.js');

function logDir() {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  const dir = path.join(base, 'bosimao', 'logs');
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

const dir = logDir();
let stream = null;

function rotate() {
  const date = new Date().toISOString().slice(0, 10);
  const file = path.join(dir, `mcp-server-${date}.jsonl`);
  if (stream) {
    stream.end();
    stream = null;
  }
  stream = fs.createWriteStream(file, { flags: 'a' });
}

rotate();
setInterval(rotate, 60 * 1000).unref();

/** 写一条日志（自动遮罩 + 加 ts） */
function log(ev) {
  const entry = { ts: new Date().toISOString(), ...maskObject(ev) };
  const line = JSON.stringify(entry);
  try { stream.write(line + '\n'); } catch (e) { /* 日志写失败不阻断主流程 */ }
  if (process.env.BOSIMAO_DEBUG) console.log('[mcp-server]', maskText(line));
  return entry;
}

module.exports = { log, logDir };
