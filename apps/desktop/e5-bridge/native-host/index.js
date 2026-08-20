/**
 * 波斯猫 E5 Chrome 桥接 · native host（dumb forwarder）
 * 生命周期：Chrome 拉起 → 读 lockfile → 连 MCP server TCP → hello/secret 握手
 *           → 握手成功后发 ready 帧给扩展 → 双向字节转发（stdin↔socket）
 * 转发是纯字节级：stdin 帧(4-byte LE + JSON) → TCP socket；socket 帧 → stdout。
 * 握手失败（坏 secret）→ stderr 日志 + exit 1（Chrome 侧扩展 onDisconnect 触发）。
 */
'use strict';

const net = require('node:net');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const protocol = require('../extension/shared/protocol.js');

function lockfilePath() {
  if (process.env.BOSIMAO_LOCKFILE) return process.env.BOSIMAO_LOCKFILE;
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
  return path.join(base, 'bosimao', 'bridge.lock');
}

function fail(msg) {
  process.stderr.write(`[bosimao-native-host] FATAL: ${msg}\n`);
  try { process.exit(1); } catch { process.exit(1); }
}

// 标准输入/输出切到二进制安全
process.stdin.resume();

const lockPath = lockfilePath();
let lock;
try {
  lock = JSON.parse(fs.readFileSync(lockPath, 'utf8'));
} catch (e) {
  fail(`无法读取 lockfile ${lockPath}（MCP server 未启动？）: ${e.message}`);
}

if (!lock.port || !lock.secret) {
  fail('lockfile 缺少 port/secret');
}
if (lock.host && lock.host !== '127.0.0.1' && lock.host !== 'localhost') {
  fail(`lockfile host 非回环地址: ${lock.host}`);
}

const sock = net.connect({ host: '127.0.0.1', port: lock.port });

let handshaken = false;
const stdinBuffer = [];
let socketFrames = protocol.createFrameParser();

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
  sock.write(protocol.encodeFrame({
    type: 'hello',
    secret: lock.secret,
    pid: process.pid,
    ts: Date.now(),
    // E5.2 身份校验：client_id + SHA-256 指纹（trusted-clients.json 白名单）+ host→server 协议版本
    ...protocol.clientFingerprint(),
    host_server_version: protocol.HOST_SERVER_PROTOCOL_VERSION,
  }));
});

sock.on('data', (chunk) => {
  socketFrames = socketFrames || protocol.createFrameParser();
  let frames;
  try {
    frames = socketFrames(chunk);
  } catch (e) {
    fail('socket 帧解析失败: ' + e.message);
    return;
  }
  for (const f of frames) {
    if (f.type === 'hello_ack') {
      if (!f.ok) {
        process.stderr.write(`[bosimao-native-host] 握手被拒: ${f.error || 'bad secret'}\n`);
        sock.destroy();
        fail('MCP server 拒绝握手');
      }
      // E5.2 版本协商：hello_ack 返回协议版本必须与 host→server 版本一致，不符 → exit 1
      if (f.protocol !== protocol.HOST_SERVER_PROTOCOL_VERSION) {
        process.stderr.write(`[bosimao-native-host] 协议版本不匹配: server=${f.protocol} host=${protocol.HOST_SERVER_PROTOCOL_VERSION}\n`);
        sock.destroy();
        fail('MCP server 协议版本不匹配');
      }
      handshaken = true;
      // 通知扩展链路就绪（读常量，禁硬编码）
      process.stdout.write(protocol.encodeFrame({ type: 'ready', protocol: protocol.EXTENSION_HOST_PROTOCOL_VERSION }));
      process.stdout.on('error', (e) => fail('stdout 写入失败: ' + e.message));
      drainStdin();
      continue;
    }
    // 其他帧（response/event/ping/pong）→ 转发给扩展
    process.stdout.write(protocol.encodeFrame(f));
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

// Chrome 侧 native messaging 帧 → TCP
let stdinParser = protocol.createFrameParser();
process.stdin.on('data', (chunk) => {
  let frames;
  try {
    frames = stdinParser(chunk);
  } catch (e) {
    fail('stdin 帧解析失败: ' + e.message);
    return;
  }
  for (const f of frames) {
    forwardToSocket(protocol.encodeFrame(f));
  }
});
process.stdin.on('end', () => {
  // Chrome 关闭 → 退出（浏览器退出即进程退出，无常驻端口）
  process.exit(0);
});

process.stderr.write(`[bosimao-native-host] started pid=${process.pid} → 127.0.0.1:${lock.port}\n`);
