/**
 * 帧协议：4-byte little-endian 长度前缀 + UTF-8 JSON（与 Chrome native messaging 同格式）。
 * 用于 native host ↔ MCP server 的 TCP 链路，使 native host 保持 "dumb forwarder"。
 *
 * 消息类型（type 字段）：
 *  - hello        host → server：连接握手 { type, secret, pid, ts, client_id, client_sha256, host_server_version }
 *  - hello_ack    server → host：{ type, ok, error?, protocol, client_verified? }
 *  - request      server → extension：{ type, id, method, params }（经 host 转发）
 *  - response     extension → server：{ type, id, ok, result?, error? }
 *  - event        extension → server：{ type, name, data }（熔断/导航/生命周期事件）
 *  - ping/pong    保活
 *
 * 双字段协议版本（E5.2，对齐 Codex chrome-native-hosts-v2.json）：
 *  - EXTENSION_HOST_PROTOCOL_VERSION：扩展↔host（native messaging / ready 帧）
 *  - HOST_SERVER_PROTOCOL_VERSION：   host↔server（TCP 帧 / hello_ack）
 *
 * 注意：`@@inline-begin`/`@@inline-end` 标记区间的内容会被 native-host/build-exe.js
 * 提取并写入 index-sea.js 的内联区（SEA 版无 require 相对路径能力）。
 * 改动协议逻辑时，修改本文件即可，构建时自动同步（勿手改 index-sea.js 内联区）。
 */
'use strict';

const PROTO = 'bosimao-bridge';

// ---- 内联区（@@inline-begin 至 @@inline-end 由 build-exe.js 提取到 index-sea.js）----
// @@inline-begin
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
// @@inline-end

/** 解码一帧：Buffer → JSON（校验魔数与长度） */
function decodeFrame(buf) {
  if (buf.length < 4) throw new Error('frame too short');
  const len = buf.readUInt32LE(0);
  if (buf.length < 4 + len) throw new Error('frame truncated');
  const payload = buf.subarray(4, 4 + len).toString('utf8');
  return JSON.parse(payload);
}

let seq = 0;
function nextId() { return `m${++seq}`; }

module.exports = {
  PROTO,
  EXTENSION_HOST_PROTOCOL_VERSION,
  HOST_SERVER_PROTOCOL_VERSION,
  CLIENT_ID,
  clientFingerprint,
  encodeFrame,
  decodeFrame,
  createFrameParser,
  nextId,
};
