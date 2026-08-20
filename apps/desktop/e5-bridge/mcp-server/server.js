/**
 * 桥接层（TCP 面）：监听 127.0.0.1 ephemeral 端口，接受 native host 连接。
 *  - hello/secret 握手（坏 secret 拒绝并断开）
 *  - E5.2 身份校验：client_id + client_sha256 ∈ trusted-clients.json 白名单（不符拒绝）
 *  - E5.2 版本协商：host_server_version === HOST_SERVER_PROTOCOL_VERSION（不符拒绝）
 *  - request/response 按 id 匹配
 *  - event 事件转发（熔断 / 日志）
 */
'use strict';

const net = require('node:net');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const protocol = require('../extension/shared/protocol.js');

/** 读 trusted-clients.json → Map<client_id, client_sha256>（host→server 连接方白名单） */
function loadTrustedClients() {
  const file = path.join(__dirname, '..', 'extension', 'shared', 'trusted-clients.json');
  const raw = JSON.parse(fs.readFileSync(file, 'utf8'));
  const map = new Map();
  for (const c of raw.clients || []) map.set(c.client_id, c.client_sha256);
  return map;
}

/**
 * 默认连接方指纹校验：client_id ∈ 白名单 且 SHA-256(client_id) === client_sha256。
 * 两者都满足才放行（防"自造自洽指纹"绕过白名单）。
 */
function defaultVerifyClient(trusted) {
  return (f) => {
    const expected = trusted.get(f.client_id);
    if (!expected) return { ok: false, reason: 'untrusted client' };
    const sha = crypto.createHash('sha256').update(f.client_id).digest('hex');
    if (f.client_sha256 !== sha || f.client_sha256 !== expected) {
      return { ok: false, reason: 'untrusted client' };
    }
    return { ok: true };
  };
}

class Bridge {
  /**
   * @param {object} opts
   * @param {object} opts.log 日志函数
   * @param {object} opts.lockfile  lockfile 模块
   * @param {object} opts.secretManager { verify(secret) => boolean }
   * @param {object} opts.onEvent (name, data) => void
   */
  constructor(opts) {
    this.opts = opts;
    this.server = null;
    this.sockets = new Set();       // 已握手 socket
    this.pending = new Map();       // id → { resolve, reject, timer }
    this.reqTimeout = 30 * 1000;
    this.closed = false;
    // 连接方指纹校验（可注入，默认 trusted-clients.json 白名单）
    this.verifyClient = opts.verifyClient || defaultVerifyClient(loadTrustedClients());
  }

  start() {
    return new Promise((resolve, reject) => {
      const srv = net.createServer((sock) => {
        this.handleSocket(sock);
      });
      srv.on('error', (e) => {
        if (this.opts.log) this.opts.log({ op: 'tcp_error', error: e.message });
        if (!this.closed) reject(e);
      });
      srv.listen(0, '127.0.0.1', () => {
        this.server = srv;
        const port = srv.address().port;
        if (this.opts.log) this.opts.log({ op: 'tcp_listen', host: '127.0.0.1', port });
        resolve(port);
      });
    });
  }

  handleSocket(sock) {
    const parser = protocol.createFrameParser();
    let handshaken = false;
    sock.on('data', (chunk) => {
      let frames;
      try { frames = parser(chunk); } catch (e) {
        this.opts.log({ op: 'tcp_frame_error', error: e.message });
        sock.destroy();
        return;
      }
      for (const f of frames) {
        if (!handshaken) {
          if (f.type !== 'hello') {
            sock.write(protocol.encodeFrame({ type: 'hello_ack', ok: false, error: 'expect hello first' }));
            sock.destroy();
            return;
          }
          if (!this.opts.secretManager.verify(f.secret)) {
            this.opts.log({ op: 'hello_rejected', reason: 'bad secret', remote: sock.remoteAddress });
            sock.write(protocol.encodeFrame({ type: 'hello_ack', ok: false, error: 'invalid secret' }));
            sock.destroy();
            return;
          }
          // E5.2 身份校验：client_id + client_sha256 ∈ trusted-clients.json 白名单
          const vc = this.verifyClient(f);
          if (!vc.ok) {
            this.opts.log({ op: 'hello_rejected', reason: vc.reason, remote: sock.remoteAddress });
            sock.write(protocol.encodeFrame({ type: 'hello_ack', ok: false, error: vc.reason }));
            sock.destroy();
            return;
          }
          // E5.2 版本协商：host_server_version 必须与 host↔server 协议版本一致
          if (f.host_server_version !== protocol.HOST_SERVER_PROTOCOL_VERSION) {
            this.opts.log({ op: 'hello_rejected', reason: 'protocol version mismatch', remote: sock.remoteAddress });
            sock.write(protocol.encodeFrame({ type: 'hello_ack', ok: false, error: 'protocol version mismatch' }));
            sock.destroy();
            return;
          }
          handshaken = true;
          this.sockets.add(sock);
          sock.setNoDelay(true);
          this.opts.log({ op: 'hello_ok', remote: sock.remoteAddress });
          sock.write(protocol.encodeFrame({
            type: 'hello_ack',
            ok: true,
            protocol: protocol.HOST_SERVER_PROTOCOL_VERSION,
            client_verified: true,
          }));
          continue;
        }
        // 握手后
        if (f.type === 'response') {
          const p = this.pending.get(f.id);
          if (p) {
            clearTimeout(p.timer);
            this.pending.delete(f.id);
            if (f.ok) p.resolve(f.result);
            else p.reject(new Error(f.error && f.error.message || 'bridge error'));
          }
          continue;
        }
        if (f.type === 'event') {
          if (this.opts.onEvent) this.opts.onEvent(f.name, f.data || {});
          continue;
        }
        if (f.type === 'ping') {
          sock.write(protocol.encodeFrame({ type: 'pong' }));
          continue;
        }
        // 未知帧忽略
      }
    });
    sock.on('error', (e) => {
      this.opts.log({ op: 'tcp_socket_error', error: e.message });
    });
    sock.on('close', () => {
      this.sockets.delete(sock);
    });
  }

  /** 发 request 到扩展，等待 response（Promise）。无已握手连接则拒绝。 */
  request(method, params) {
    if (this.sockets.size === 0) {
      return Promise.reject(new Error('桥接未连接：请确认扩展已加载、native host 已注册（node native-host/install.js）'));
    }
    const id = protocol.nextId();
    const frame = protocol.encodeFrame({ type: 'request', id, method, params: params || {} });
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`桥接请求超时（${method}）`));
      }, this.reqTimeout);
      this.pending.set(id, { resolve, reject, timer, ts: Date.now() });
      for (const sock of this.sockets) {
        sock.write(frame);
      }
    });
  }

  connectedCount() {
    return this.sockets.size;
  }

  close() {
    this.closed = true;
    if (this.server) {
      try { this.server.close(); } catch { /* ignore */ }
      this.server = null;
    }
    for (const sock of this.sockets) {
      try { sock.destroy(); } catch { /* ignore */ }
    }
    this.sockets.clear();
    for (const p of this.pending.values()) clearTimeout(p.timer);
    this.pending.clear();
  }
}

module.exports = { Bridge };
