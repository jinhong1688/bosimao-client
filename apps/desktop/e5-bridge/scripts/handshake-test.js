/**
 * S2 握手集成测试（E5.2 扩展）：模拟 native host 连接 Bridge。
 *  - 正确 secret + 正确指纹 + 正确版本 → hello_ack ok + client_verified
 *  - 错误 secret → hello_ack ok=false 'invalid secret' + socket 关闭
 *  - 验收 A 身份伪造拒绝：持正确 secret 但 client_id/哈希不在白名单 → 'untrusted client'
 *  - 验收 B 版本不匹配拒绝：host_server_version ≠ 协议版本 → 'protocol version mismatch'
 *  - 请求/响应按 id 匹配（假扩展响应）
 * 运行：node scripts/handshake-test.js
 */
'use strict';

const net = require('node:net');
const crypto = require('node:crypto');
const { Bridge } = require('../mcp-server/server.js');
const protocol = require('../extension/shared/protocol.js');

const SECRET = crypto.randomBytes(32).toString('hex');
const log = (ev) => console.log('  [server-log]', JSON.stringify(ev));

const fp = protocol.clientFingerprint();
const sha256 = (s) => crypto.createHash('sha256').update(s).digest('hex');

/** 模拟 host 连接并发送 hello（extra 可覆盖/追加字段） */
async function connectAndHello(port, secret, extra = {}) {
  return new Promise((resolve, reject) => {
    const sock = net.connect({ host: '127.0.0.1', port });
    const parser = protocol.createFrameParser();
    let ack = null;
    sock.on('connect', () => {
      sock.write(protocol.encodeFrame({
        type: 'hello', secret, pid: 123, ts: Date.now(), ...extra,
      }));
    });
    sock.on('data', (chunk) => {
      for (const f of parser(chunk)) {
        if (f.type === 'hello_ack') {
          ack = f;
          sock.end();
          resolve(f);
        }
      }
    });
    sock.on('error', reject);
    sock.on('close', () => {
      if (!ack) resolve({ ok: false, closed: true });
    });
  });
}

/** 正常 host 的 hello 附加字段（正确指纹 + 版本） */
const goodExtra = {
  client_id: fp.client_id,
  client_sha256: fp.client_sha256,
  host_server_version: protocol.HOST_SERVER_PROTOCOL_VERSION,
};

(async () => {
  let pass = 0, fail = 0;
  const t = (name, ok, extra) => {
    if (ok) { pass++; console.log('  ✓ ' + name + (extra ? ' → ' + extra : '')); }
    else { fail++; console.error('  ✗ ' + name + (extra ? ' → ' + extra : '')); }
  };

  console.log('[握手测试]');
  const bridge = new Bridge({
    log,
    secretManager: { verify: (s) => s === SECRET },
    onEvent: (name, data) => console.log('  [event]', name, JSON.stringify(data)),
  });
  const port = await bridge.start();

  const good = await connectAndHello(port, SECRET, goodExtra);
  t('正常 client 握手成功（指纹+版本）', good.ok === true && good.protocol === protocol.HOST_SERVER_PROTOCOL_VERSION && good.client_verified === true,
    JSON.stringify(good));

  const bad = await connectAndHello(port, 'wrong-secret', goodExtra);
  t('错误 secret 被拒绝', bad.ok === false && bad.error === 'invalid secret', JSON.stringify(bad));

  // 验收 A：伪造 client（持正确 secret，但 client_id 不在白名单，哈希自洽）→ 拒绝
  const forgedId = await connectAndHello(port, SECRET, {
    client_id: 'evil-client',
    client_sha256: sha256('evil-client'),
    host_server_version: protocol.HOST_SERVER_PROTOCOL_VERSION,
  });
  t('A 伪造 client（client_id 不在白名单）被拒绝', forgedId.ok === false && forgedId.error === 'untrusted client',
    JSON.stringify(forgedId));

  // 验收 A：伪造 client（client_id 在白名单但 sha256 伪造）→ 拒绝
  const forgedHash = await connectAndHello(port, SECRET, {
    client_id: fp.client_id,
    client_sha256: 'f'.repeat(64),
    host_server_version: protocol.HOST_SERVER_PROTOCOL_VERSION,
  });
  t('A 伪造 client（client_sha256 不符）被拒绝', forgedHash.ok === false && forgedHash.error === 'untrusted client',
    JSON.stringify(forgedHash));

  // 验收 B：版本不匹配（正确指纹 + 错误 host_server_version）→ 拒绝
  const mismatch = await connectAndHello(port, SECRET, {
    ...goodExtra,
    host_server_version: protocol.HOST_SERVER_PROTOCOL_VERSION + 1,
  });
  t('B 版本不匹配被拒绝', mismatch.ok === false && mismatch.error === 'protocol version mismatch',
    JSON.stringify(mismatch));

  // 验收 B：缺 host_server_version（旧 host）→ 拒绝
  const noVersion = await connectAndHello(port, SECRET, {
    client_id: fp.client_id,
    client_sha256: fp.client_sha256,
  });
  t('B 旧 host（缺 host_server_version）被拒绝', noVersion.ok === false && noVersion.error === 'protocol version mismatch',
    JSON.stringify(noVersion));

  // 请求/响应匹配测试：用已握手 socket 模拟扩展
  console.log('[请求/响应测试]');
  const sock = net.connect({ host: '127.0.0.1', port });
  const parser = protocol.createFrameParser();
  await new Promise((resolve) => {
    sock.on('connect', () => {
      sock.write(protocol.encodeFrame({ type: 'hello', secret: SECRET, pid: 456, ts: Date.now(), ...goodExtra }));
    });
    sock.on('data', (chunk) => {
      for (const f of parser(chunk)) {
        if (f.type === 'hello_ack' && f.ok) {
          // 发起一个 request，模拟扩展收到后回 response
          const res = bridge.request('browser_snapshot', { url: 'http://127.0.0.1:5173' });
          res.then((r) => {
            t('request→response 匹配', r && r.done === true, JSON.stringify(r));
            sock.end();
            resolve();
          });
        } else if (f.type === 'request') {
          sock.write(protocol.encodeFrame({ type: 'response', id: f.id, ok: true, result: { done: true, method: f.method } }));
        }
      }
    });
    sock.on('error', (e) => { console.error(e); resolve(); });
  });

  // 无连接时 request 报错
  bridge.close();
  const err = await bridge.request('browser_snapshot', {}).then(() => null, (e) => e);
  t('无连接时 request 报错', err && /未连接/.test(err.message));

  console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
  process.exit(fail ? 1 : 0);
})();
