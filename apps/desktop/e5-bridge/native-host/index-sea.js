/**
 * native host（SEA 专用入口）——dumb forwarder。
 * 注意：SEA（Single Executable Application）中 require 相对路径会报
 * ERR_UNKNOWN_BUILTIN_MODULE，因此 protocol/mask 逻辑在此内联。
 *
 * 内联区（@@inline-start:protocol / @@inline-start:mask）由 native-host/build-exe.js
 * 在构建时从 extension/shared/protocol.js + mask.js 生成，勿手改（改动源文件后重跑构建）。
 *
 * 流程：Chrome 拉起 → 读 lockfile → 连 MCP server TCP → hello/secret 握手
 *       → 发 ready 帧给扩展 → 双向字节转发（stdin↔socket）。
 */
'use strict';

const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

// ---- 内联自 extension/shared/protocol.js（build-exe.js 生成，勿手改）----
// @@inline-start:protocol
const EXTENSION_HOST_PROTOCOL_VERSION = 2; // 扩展↔host（native messaging / ready 帧）协议版本
const HOST_SERVER_PROTOCOL_VERSION = 2;    // host↔server（TCP 帧 / hello_ack）协议版本
const CLIENT_ID = 'bosimao-native-host';   // host 连接方稳定标识（trusted-clients.json 白名单）

/** 连接方指纹：client_id + SHA-256(client_id)。host 发 hello 帧时携带，server 侧白名单校验。 */
function clientFingerprint() {
  const { createHash } = require('node:crypto');
  return {
    client_id: CLIENT_ID,
    client_sha256: createHash('sha256').update(CLIENT_ID).digest('hex'),
  };
}

/** 编码一帧：JSON → Buffer（4-byte LE length + utf8 payload） */
function encodeFrame(obj) {
  const buf = Buffer.from(JSON.stringify(obj), 'utf8');
  const header = Buffer.alloc(4);
  header.writeUInt32LE(buf.length, 0);
  return Buffer.concat([header, buf]);
}

/** 增量解析器：喂入字节流，产出完整帧数组 */
function createFrameParser() {
  let pending = Buffer.alloc(0);
  return function push(chunk) {
    pending = pending.length ? Buffer.concat([pending, chunk]) : chunk;
    const frames = [];
    while (pending.length >= 4) {
      const len = pending.readUInt32LE(0);
      if (4 + len > pending.length) break; // 不完整
      const payload = pending.subarray(4, 4 + len).toString('utf8');
      pending = pending.subarray(4 + len);
      let obj;
      try { obj = JSON.parse(payload); } catch { continue; }
      frames.push(obj);
    }
    return frames;
  };
}
// @@inline-end:protocol

// ---- 内联自 extension/shared/mask.js（build-exe.js 生成，勿手改）----
// @@inline-start:mask
function maskSecret(v) {
    if (v == null) return v;
    const s = String(v);
    if (s.length <= 8) return '****';
    return s.slice(0, 4) + '****' + s.slice(-2);
  }
// @@inline-end:mask

// maskSecret 为内联同步（build-exe 从 mask.js 生成），本文件未直接调用
void maskSecret;

function lockfilePath() {
  if (process.env.BOSIMAO_LOCKFILE) return process.env.BOSIMAO_LOCKFILE;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'bosimao', 'bridge.lock');
}

function fail(msg) {
  process.stderr.write(`[bosimao-native-host] FATAL: ${msg}\n`);
  try { process.exit(1); } catch { process.exit(1); }
}

process.stdin.resume();

process.stderr.write('[bosimao-native-host] boot: begin\n');

const lockPath = lockfilePath();
let lock;
try {
  lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
} catch (e) {
  fail(`无法读取 lockfile ${lockPath}（MCP server 未启动？）: ${e.message}`);
}

if (!lock.port || !lock.secret) fail('lockfile 缺少 port/secret');
if (lock.host && lock.host !== '127.0.0.1' && lock.host !== 'localhost') {
  fail(`lockfile host 非回环地址: ${lock.host}`);
}

const sock = net.connect({ host: '127.0.0.1', port: lock.port });

let handshaken = false;
const stdinBuffer = [];
let socketFrames = createFrameParser();

function forwardToSocket(frame) {
  if (!handshaken) { stdinBuffer.push(frame); return; }
  sock.write(frame);
}

function drainStdin() {
  if (handshaken && stdinBuffer.length) {
    for (const f of stdinBuffer.splice(0)) sock.write(f);
  }
}

sock.on('connect', () => {
  sock.write(encodeFrame({
    type: 'hello',
    secret: lock.secret,
    pid: process.pid,
    ts: Date.now(),
    // E5.2 身份校验：client_id + SHA-256 指纹（trusted-clients.json 白名单）+ host→server 协议版本
    ...clientFingerprint(),
    host_server_version: HOST_SERVER_PROTOCOL_VERSION,
  }));
});

sock.on('data', (chunk) => {
  let frames;
  try { frames = socketFrames(chunk); } catch (e) { fail('socket 帧解析失败: ' + e.message); return; }
  for (const f of frames) {
    if (f.type === 'hello_ack') {
      if (!f.ok) {
        process.stderr.write(`[bosimao-native-host] 握手被拒: ${f.error || 'bad secret'}\n`);
        sock.destroy();
        fail('MCP server 拒绝握手');
      }
      // E5.2 版本协商：hello_ack 返回协议版本必须与 host→server 版本一致，不符 → exit 1
      if (f.protocol !== HOST_SERVER_PROTOCOL_VERSION) {
        process.stderr.write(`[bosimao-native-host] 协议版本不匹配: server=${f.protocol} host=${HOST_SERVER_PROTOCOL_VERSION}\n`);
        sock.destroy();
        fail('MCP server 协议版本不匹配');
      }
      handshaken = true;
      process.stdout.write(encodeFrame({ type: 'ready', protocol: EXTENSION_HOST_PROTOCOL_VERSION }));
      process.stdout.on('error', (e) => fail('stdout 写入失败: ' + e.message));
      drainStdin();
      continue;
    }
    process.stdout.write(encodeFrame(f));
  }
});

sock.on('error', (e) => {
  process.stderr.write(`[bosimao-native-host] TCP 错误: ${e.message}\n`);
  process.exit(1);
});
sock.on('close', () => {
  process.stderr.write('[bosimao-native-host] TCP 连接关闭\n');
  process.exit(0);
});

let stdinParser = createFrameParser();
process.stdin.on('data', (chunk) => {
  let frames;
  try { frames = stdinParser(chunk); } catch (e) { fail('stdin 帧解析失败: ' + e.message); return; }
  for (const f of frames) forwardToSocket(encodeFrame(f));
});
process.stdin.on('end', () => process.exit(0));

process.stderr.write(`[bosimao-native-host] started pid=${process.pid} → 127.0.0.1:${lock.port}\n`);
