/**
 * S1 冒烟自检：模块加载 / 白名单 / 帧协议 / 高危词 / 遮罩 / 限频 / 人审门。
 * 运行：node scripts/smoke.js
 */
'use strict';

const assert = require('node:assert');

let pass = 0, fail = 0;
function t(name, fn) {
  try { fn(); pass++; console.log('  ✓ ' + name); }
  catch (e) { fail++; console.error('  ✗ ' + name + ' → ' + e.message); }
}

console.log('[1] shared 模块加载');
t('constants', () => {
  const c = require('../extension/shared/constants.js');
  assert.strictEqual(typeof c.HOST_NAME, 'string');
  assert.strictEqual(c.RATE_LIMIT.READ_PER_MIN, 30);
});

t('whitelist', () => {
  const { Whitelist } = require('../extension/shared/whitelist.js');
  const w = new Whitelist();
  assert.ok(w.isAllowed('http://127.0.0.1:5173'), '本地测试站应放行');
  assert.ok(w.isAllowed('https://example.com/path'), 'example.com 应放行');
  assert.ok(w.isAllowed('https://sub.example.com'), '子域应放行');
  assert.ok(!w.isAllowed('https://evil.com'), 'evil.com 应拒绝');
  assert.ok(!w.isAllowed('chrome://extensions'), 'chrome:// 应拒绝');
});

t('protocol 帧编解码', () => {
  const p = require('../extension/shared/protocol.js');
  const buf = p.encodeFrame({ type: 'ping' });
  assert.strictEqual(buf.readUInt32LE(0), Buffer.byteLength('{"type":"ping"}'));
  const frames = p.createFrameParser()(buf);
  assert.deepStrictEqual(frames, [{ type: 'ping' }]);
});

t('protocol 增量分帧', () => {
  const p = require('../extension/shared/protocol.js');
  const a = p.encodeFrame({ type: 'a' });
  const b = p.encodeFrame({ type: 'b' });
  const parser = p.createFrameParser();
  // 半帧喂入
  const frames = parser(Buffer.concat([a, b]).subarray(0, 3));
  assert.strictEqual(frames.length, 0);
  const rest = parser(Buffer.concat([a, b]).subarray(3));
  assert.strictEqual(rest.length, 2);
});

t('高危词', () => {
  const { hitHighRisk } = require('../extension/shared/high-risk-words.js');
  assert.ok(hitHighRisk('确认退款'), '退款应命中');
  assert.ok(hitHighRisk('批量改价'), '批量改价应命中');
  assert.strictEqual(hitHighRisk('正常昵称'), null);
});

t('遮罩', () => {
  const { maskText, maskObject } = require('../extension/shared/mask.js');
  assert.ok(!maskText('session=eyJhbGciOiJIUzI1NiJ9.abcdefgh.xyz').includes('eyJhbGciOiJIUzI1NiJ9'));
  const o = maskObject({ token: 'abcdefghijklmn', ok: 1 });
  assert.ok(!o.token.includes('abcdefghijklmn'));
});

console.log('[2] mcp-server 模块');
t('rate-limit 读限频', () => {
  const { RateLimiter } = require('../mcp-server/rate-limit.js');
  const rl = new RateLimiter();
  let blocked = 0;
  for (let i = 0; i < 40; i++) {
    const r = rl.check('read', 'https://example.com');
    if (!r.ok) blocked++;
  }
  assert.ok(blocked >= 5, '超 30 次/分应拦截，实际拦截 ' + blocked);
});

t('rate-limit 写间隔+抖动', () => {
  const { RateLimiter } = require('../mcp-server/rate-limit.js');
  const rl = new RateLimiter();
  const r1 = rl.check('write', 'https://example.com');
  assert.ok(r1.ok, '首次写应通过');
  const r2 = rl.check('write', 'https://example.com'); // 立即第二次
  assert.ok(!r2.ok, '间隔未到应拦截');
  assert.ok(r2.waitMs >= 3500 && r2.waitMs <= 6500, '抖动范围 5s±30%');
});

t('confirm-gate', () => {
  const { ConfirmGate } = require('../mcp-server/confirm-gate.js');
  const g = new ConfirmGate();
  const p = g.require('browser_click', { ref: 'e1' }, 'https://example.com');
  assert.strictEqual(p.status, 'PENDING_CONFIRM');
  const bad = g.resolve('nope', true);
  assert.ok(!bad.ok);
  const good = g.resolve(p.confirmToken, true);
  assert.ok(good.ok && good.entry.method === 'browser_click');
});

t('lockfile 写读', () => {
  const lf = require('../mcp-server/lockfile.js');
  const os = require('node:os');
  process.env.BOSIMAO_LOCKFILE = require('node:path').join(os.tmpdir(), 'smoke-bridge.lock');
  const lock = lf.writeLockfile(9999);
  const data = JSON.parse(require('node:fs').readFileSync(lock.path, 'utf8'));
  assert.strictEqual(data.port, 9999);
  assert.ok(data.secret.length === 64);
  lf.clearLockfile();
});

console.log(`\n结果: ${pass} 通过 / ${fail} 失败`);
process.exit(fail ? 1 : 0);
