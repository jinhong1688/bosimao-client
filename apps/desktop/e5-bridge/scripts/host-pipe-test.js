/** 模拟 Chrome/Edge 启动 native host（S32/S33 脚本层）：
 *  测试内启动 Bridge + 写 lockfile + spawn native-host.exe →
 *  收到 ready（protocol === 协议版本，协商一致放行）→ ping/pong 双向链路正常。
 *  ⚠️ 前置：先构建 host（构建产物不入库）——node native-host/build-exe.js（官方 node + postject）。
 * 运行：node scripts/host-pipe-test.js [native-host.exe 路径]
 */
'use strict';
const { spawn } = require('node:child_process');
const path = require('node:path');
const os = require('node:os');
const { Bridge } = require('../mcp-server/server.js');
const protocol = require('../extension/shared/protocol.js');
const lockfileMod = require('../mcp-server/lockfile.js');

const EXE = process.argv[2] || path.join(__dirname, '..', 'native-host', 'native-host.exe');
const LOCK_PATH = path.join(os.tmpdir(), `bosimao-host-pipe-test-${process.pid}.lock`);

function frame(obj) {
  const b = Buffer.from(JSON.stringify(obj), 'utf8');
  const h = Buffer.alloc(4);
  h.writeUInt32LE(b.length, 0);
  return Buffer.concat([h, b]);
}

(async () => {
  const log = (ev) => console.log('  [server-log]', JSON.stringify(ev));
  let SECRET = null;
  const bridge = new Bridge({
    log,
    secretManager: { verify: (s) => s === SECRET },
    onEvent: (name, data) => console.log('  [event]', name, JSON.stringify(data)),
  });
  const port = await bridge.start();
  process.env.BOSIMAO_LOCKFILE = LOCK_PATH;
  const lock = lockfileMod.writeLockfile(port);
  SECRET = lock.secret;
  console.log(`[TEST] bridge on 127.0.0.1:${port}, lockfile=${LOCK_PATH}`);

  const child = spawn(EXE, [], { stdio: ['pipe', 'pipe', 'pipe'], env: { ...process.env, BOSIMAO_LOCKFILE: LOCK_PATH } });
  let buf = Buffer.alloc(0);
  const start = Date.now();
  let gotReady = false;
  let pass = false;
  const fail = (msg) => { console.error('[TEST FAIL] ' + msg); child.kill(); cleanup(); process.exit(1); };

  function cleanup() {
    try { bridge.close(); } catch { /* ignore */ }
    try { lockfileMod.clearLockfile(); } catch { /* ignore */ }
  }

  child.stdout.on('data', (d) => {
    buf = Buffer.concat([buf, d]);
    while (buf.length >= 4) {
      const len = buf.readUInt32LE(0);
      if (buf.length < 4 + len) break;
      const payload = buf.subarray(4, 4 + len).toString('utf8');
      buf = buf.subarray(4 + len);
      let msg;
      try { msg = JSON.parse(payload); } catch { continue; }
      console.log(`[${Date.now() - start}ms] host→stdout:`, JSON.stringify(msg));
      if (msg.type === 'ready') {
        gotReady = true;
        // S33 版本协商一致放行：ready.protocol 必须等于协议版本
        if (msg.protocol !== protocol.EXTENSION_HOST_PROTOCOL_VERSION) {
          return fail(`ready 协议版本不符: got ${msg.protocol}, expected ${protocol.EXTENSION_HOST_PROTOCOL_VERSION}`);
        }
        console.log(`[TEST PASS] ready 收到且 protocol=${msg.protocol}（版本协商一致，S32 正常 client 未被拒）`);
        child.stdin.write(frame({ type: 'ping' }));
      } else if (msg.type === 'pong') {
        pass = true;
        console.log('[TEST PASS] 收到 pong，双向链路正常');
        child.kill();
        cleanup();
        process.exit(0);
      }
    }
  });

  child.stderr.on('data', (d) => process.stderr.write('[host-stderr] ' + d));

  child.on('exit', (code) => {
    console.log(`[TEST] host 退出 code=${code}`);
    if (!pass) fail(`host 提前退出 code=${code}（未完成握手，S32/S33 失败）`);
  });

  child.on('error', (e) => fail('spawn 失败: ' + e.message + '（请先构建：node native-host/build-exe.js）'));

  setTimeout(() => {
    if (!gotReady) fail(`超时 8s 未收到 ready（${gotReady ? '已 ready 但无 pong' : '握手失败'}）`);
    else fail('超时 8s 未收到 pong');
  }, 8000);
})();
