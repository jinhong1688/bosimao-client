/**
 * MCP stdio client 测试脚本：spawn mcp-server，发 JSON-RPC 消息，输出结果。
 * 用法：node scripts/mcp-client-test.js [工具名] [JSON参数]
 *   node scripts/mcp-client-test.js browser_status
 *   node scripts/mcp-client-test.js browser_snapshot '{"paged":false}'
 *   node scripts/mcp-client-test.js browser_screenshot '{"format":"jpeg","quality":70}'
 * 不带参数 = 跑 initialize + tools/list + browser_status 冒烟。
 */
'use strict';

const { spawn } = require('node:child_process');
const path = require('node:path');

const serverPath = path.join(__dirname, '..', 'mcp-server', 'index.js');
const child = spawn(process.execPath, [serverPath], { stdio: ['pipe', 'pipe', 'pipe'] });

let buf = '';
const pending = new Map();
let idSeq = 0;

function request(method, params) {
  const id = ++idSeq;
  return new Promise((resolve) => {
    pending.set(id, resolve);
    child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
  });
}

child.stdout.on('data', (d) => {
  buf += d.toString();
  let idx;
  while ((idx = buf.indexOf('\n')) >= 0) {
    const line = buf.slice(0, idx);
    buf = buf.slice(idx + 1);
    let msg;
    try { msg = JSON.parse(line); } catch (e) { continue; }
    if (msg.id && pending.has(msg.id)) {
      const resolve = pending.get(msg.id);
      pending.delete(msg.id);
      resolve(msg);
    }
  }
});
child.stderr.on('data', (d) => process.stderr.write(d));
child.on('exit', (c) => { console.log('\n[mcp-server exit]', c); process.exit(c || 0); });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

(async () => {
  const args = process.argv.slice(2);
  const tool = args[0];
  const params = args[1] ? JSON.parse(args[1]) : {};

  console.log('== initialize ==');
  const init = await request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e5-test', version: '0.1' } });
  console.log(JSON.stringify(init.result.serverInfo));

  console.log('== tools/list ==');
  const tools = await request('tools/list', {});
  console.log('工具数:', tools.result.tools.length, '→', tools.result.tools.map((t) => t.name).join(', '));

  if (tool === 'status-only') {
    process.exit(0);
  }
  await sleep(300);

  const method = tool || 'browser_status';
  console.log(`\n== tools/call ${method} ==`);
  const res = await request('tools/call', { name: method, arguments: params });
  const content = res.result && res.result.content;
  const text = content && content[0] && content[0].text;
  const isError = res.result && res.result.isError;
  if (isError) {
    console.log('[ERROR]', text);
  } else {
    try { console.log(JSON.stringify(JSON.parse(text), null, 2)); }
    catch (e) { console.log(text); }
  }
  process.exit(0);
})();
