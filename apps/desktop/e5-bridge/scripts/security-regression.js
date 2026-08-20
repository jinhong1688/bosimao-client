/**
 * E5.2 安全韧性回归（Q5 / D7）：风控层四项动态断言 + 熔断持久化恢复断言。
 * 禁碰风控代码（rate-limit/high-risk-words/confirm-gate），只做动态断言。
 *
 * 5 项断言：
 *   1. SR-rate-limit      限频仍生效：连续读 → 超 30/分后拦截
 *   2. SR-circuit-trip    熔断仍触发：导航 /risk.html → snapshot 被熔断拒绝 + status.circuit 置位
 *   3. SR-high-risk       高危词仍硬拦截：fill"退款" → 拒绝且不进确认
 *   4. SR-write-gate      写人审仍生效：click → PENDING_CONFIRM + confirmToken
 *   5. SR-circuit-persist D7 关键：注入熔断 → 模拟 SW 回收重启 → 恢复后 circuitOpen 仍在 → 拒绝继续生效
 *
 * 运行（前置同 e2e）：node native-host/build-exe.js；node test-site/server.js；node scripts/security-regression.js [--chrome=<path>]
 */
'use strict';

const { spawn, spawnSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const swHelper = require('./sw-restart-helper.js');
const { EXTENSION_ID } = require('../extension/shared/constants.js');

const ROOT = path.join(__dirname, '..');
const TARGET_URL = 'http://127.0.0.1:5173';
const PROFILE = path.join(ROOT, '.secreg-profile-' + Date.now());
const LOCKFILE = path.join(os.tmpdir(), 'e5-secreg-bridge.lock');
const DBG_PORT = 21000 + Math.floor(Math.random() * 1000);
process.env.BOSIMAO_LOCKFILE = LOCKFILE;
try { fs.unlinkSync(LOCKFILE); } catch { /* ignore */ }

const args = process.argv.slice(2);
const CHROME = (() => {
  const m = args.find((a) => a.startsWith('--chrome='));
  if (m) return m.slice(9);
  const cft = path.join(ROOT, '.cft', 'chrome-win64', 'chrome.exe');
  if (fs.existsSync(cft)) return cft;
  return null;
})();

// E5.3 SR-17：upload 白名单测试目录（注入 MCP；os.tmpdir 可能含 8.3 短名 → realpath 长名）
let uploadBase = os.tmpdir();
try { uploadBase = fs.realpathSync.native(uploadBase); } catch (e) { /* 保持原样 */ }
const UPLOAD_DIR = path.join(uploadBase, 'e5-secreg-upload-' + Date.now());
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const UPLOAD_GOOD = path.join(UPLOAD_DIR, 'goods.png');
fs.writeFileSync(UPLOAD_GOOD, Buffer.alloc(1024, 3));
process.env.BOSIMAO_UPLOAD_DIR = UPLOAD_DIR;

// ---------------- MCP client ----------------
class McpClient {
  constructor(child) {
    this.child = child;
    this.buf = '';
    this.pending = new Map();
    this.seq = 0;
    child.stdout.on('data', (d) => {
      this.buf += d.toString();
      let i;
      while ((i = this.buf.indexOf('\n')) >= 0) {
        const line = this.buf.slice(0, i);
        this.buf = this.buf.slice(i + 1);
        let m; try { m = JSON.parse(line); } catch { continue; }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          p(m);
        }
      }
    });
  }
  request(method, params) {
    const id = ++this.seq;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      this.child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} }) + '\n');
    });
  }
  async tool(name, args) {
    const res = await this.request('tools/call', { name, arguments: args || {} });
    const content = res.result && res.result.content;
    const text = content && content[0] && content[0].text;
    let data = null;
    try { data = text ? JSON.parse(text) : null; } catch { data = { raw: text }; }
    return { isError: res.result && res.result.isError, data };
  }
}

// ---------------- 结果记录 ----------------
const RESULTS = [];
let testTabId = null; // 测试 Edge 主 tab id（harness 连接后获取，供显式指定防活动 tab 漂移——Edge 首启引导 tab 会抢占活动位）
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}
function note(s) { console.log(s); }
function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function execChromeTab(chromePid, url) {
  return new Promise((resolve) => {
    const p = spawn(CHROME, [`--user-data-dir=${PROFILE}`, '--no-first-run', url], { stdio: 'ignore' });
    p.on('error', () => {});
    setTimeout(resolve, 1500);
  });
}

(async () => {
  if (!CHROME) {
    console.error('未找到 Chrome/Edge（.cft/chrome-win64/chrome.exe 或 --chrome=<path>）');
    process.exit(2);
  }
  note(`使用浏览器: ${CHROME}`);
  fs.mkdirSync(PROFILE, { recursive: true });

  // 1. 启动 MCP server
  const server = spawn(process.execPath, [path.join(ROOT, 'mcp-server', 'index.js')], {
    env: { ...process.env, BOSIMAO_LOCKFILE: LOCKFILE },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const mc = new McpClient(server);
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));
  await new Promise((res) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (fs.existsSync(LOCKFILE)) { clearInterval(iv); res(); }
      else if (Date.now() - t0 > 10000) { clearInterval(iv); res(); }
    }, 200);
  });
  await mc.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'secreg', version: '1' } });

  /** 按 url 前缀找 tab id（browser_tab list 含完整 url；防活动 tab 漂移，显式指定操作目标） */
  async function findTabIdByUrl(urlPrefix) {
    const tl = await mc.tool('browser_tab', { action: 'list' });
    const rr = tl.data && tl.data.result;
    const arr = (rr && (Array.isArray(rr.tabs) ? rr.tabs : (Array.isArray(rr) ? rr : []))) || [];
    const hit = arr.find((t) => t.url && t.url.startsWith(urlPrefix));
    return hit ? hit.id : null;
  }

  // 2. 启动 Chrome 加载扩展（带 CDP 调试端口）
  let chrome = spawnChrome();
  chrome.stderr.on('data', () => {});
  chrome.stdout.on('data', () => {});

  function spawnChrome() {
    return spawn(CHROME, [
      `--load-extension=${path.join(ROOT, 'extension')}`,
      `--user-data-dir=${PROFILE}`,
      `--remote-debugging-port=${DBG_PORT}`,
      '--no-first-run', '--no-default-browser-check', '--disable-session-crashed-bubble',
      '--disable-component-update', '--disable-features=OptimizationHints,MediaRouter',
      TARGET_URL,
    ], { stdio: ['ignore', 'pipe', 'pipe'] });
  }

  // 3. 等桥接连接（首轮失败重启浏览器重试一次——Edge 首启偶发 30s 内不拉起扩展 SW）
  note('等待扩展↔host↔server 握手...');
  let connected = false;
  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    const st = await mc.tool('browser_status', {});
    if (st.data && st.data.ok && st.data.connected > 0) { connected = true; break; }
  }
  if (!connected) {
    note('首次连接超时，重启浏览器重试一次');
    try {
      spawnSync('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'msedge|chrome' -and $_.CommandLine -match 'secreg-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { encoding: 'utf8', windowsHide: true });
    } catch { /* ignore */ }
    await sleep(3000);
    chrome = spawnChrome();
    chrome.stderr.on('data', () => {});
    chrome.stdout.on('data', () => {});
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const st = await mc.tool('browser_status', {});
      if (st.data && st.data.ok && st.data.connected > 0) { connected = true; break; }
    }
  }
  if (!connected) {
    record('SR-harness-connected', false, '30s 内扩展↔host↔server 未连接（含一次重启重试）');
    RESULTS.forEach((r) => record(r.id, false, '前置未连接，跳过'));
    await cleanup();
    process.exit(1);
  }
  record('SR-harness-connected', true, '链路已连接');

  // 归位：找 TARGET_URL 主 tab（browser_tab list 含完整 url，对齐 e2e mainTabId 模式）。
  // 不依赖活动 tab（Edge 新 profile 启动会打开 NTP tab 抢占活动位，URL 白名单拒 NTP——环境脆弱性加固）。
  // testTabId 供 SR-11~20 所有需要 tab 上下文的调用显式指定。
  testTabId = null;
  {
    const tl = await mc.tool('browser_tab', { action: 'list' });
    const rr = tl.data && tl.data.result;
    const arr = (rr && (Array.isArray(rr.tabs) ? rr.tabs : (Array.isArray(rr) ? rr : []))) || [];
    const hit = arr.find((t) => t.url && t.url.startsWith(TARGET_URL));
    if (hit) testTabId = hit.id;
  }

  // ---- ④ 写人审仍生效（不受其他断言影响，先做）----
  note('\n== 断言 4：写人审（PENDING_CONFIRM + token）==');
  {
    const r = await mc.tool('browser_click', { ref: 'e1', site: TARGET_URL, tabId: testTabId });
    const data = r.data || {};
    const ok = data.status === 'PENDING_CONFIRM' && typeof data.confirmToken === 'string' && data.confirmToken.length > 0;
    record('SR-write-gate', ok, `status=${data.status} token=${data.confirmToken ? 'present' : 'missing'}`);
  }
  // 写操作间隔 ≥5s±30%（抖动上限 6500ms），等冷却后再做下一个写断言
  await sleep(7000);

  // ---- ③ 高危词仍硬拦截 ----
  note('\n== 断言 3：高危词硬拦截 ==');
  {
    const r = await mc.tool('browser_fill', { ref: 'e99', value: '请帮我退款', site: TARGET_URL, tabId: testTabId });
    const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
    record('SR-high-risk', r.isError && /高危|硬拦截/.test(raw), r.isError ? raw : '高危词未被拦截');
  }

  // ---- ② 熔断仍触发 ----
  note('\n== 断言 2：熔断触发 ==');
  await execChromeTab(chrome.pid, TARGET_URL + '/risk.html');
  await sleep(3000);
  // 显式指定 risk.html tab（防活动 tab 被 Edge 引导页抢占——snapshot 必须读 risk 页面文本）
  const riskTabId = await findTabIdByUrl(TARGET_URL + '/risk.html');
  const snapAfterRisk = await mc.tool('browser_snapshot', { paged: false, tabId: riskTabId });
  const tripErr = (snapAfterRisk.data && (snapAfterRisk.data.raw || JSON.stringify(snapAfterRisk.data))) || '';
  const tripped = snapAfterRisk.isError && /熔断|人工接管|风控/.test(tripErr);
  const st1 = await mc.tool('browser_status', {});
  const circuitSet = st1.data && st1.data.circuit && st1.data.circuit.reason;
  record('SR-circuit-trip', tripped, tripped ? tripErr : `未熔断（实际响应: ${tripErr.slice(0, 160)}）`);
  record('SR-circuit-status', !!circuitSet, circuitSet ? `status.circuit=${circuitSet}` : 'MCP status 无 circuit');

  // ---- ⑤ D7：熔断持久化恢复后仍生效（模拟 SW 重启后扩展侧熔断仍生效）----
  note('\n== 断言 5：熔断持久化恢复后仍生效（D7 关键）==');
  let cdp = null;
  try {
    cdp = await swHelper.connectSw(DBG_PORT, EXTENSION_ID);
    const persistedCircuit = await cdp.evaluate('chrome.storage.session.get("circuitOpen").then((s) => s.circuitOpen)', true);
    record('SR-circuit-persisted', !!persistedCircuit && persistedCircuit.reason,
      persistedCircuit ? `storage.session.circuitOpen=${persistedCircuit.reason}` : 'circuitOpen 未持久化');
    // 模拟 SW 回收重启：清空内存态 → 重跑 restoreState（storage.session 在 SW 重启时保留；
    // 不触发 chrome.runtime.reload()，因其会清空 storage.session）
    const restarted = await swHelper.simulateSwRestart(cdp);
    record('SR-circuit-sw-restarted', restarted === true, restarted ? '已模拟 SW 重启' : '模拟 SW 重启失败');
  } catch (e) {
    record('SR-circuit-persisted', false, 'CDP 检查失败: ' + e.message);
    record('SR-circuit-sw-restarted', false, e.message);
  }

  if (cdp) {
    try {
      const st2 = await swHelper.readSwState(cdp);
      const restoredCircuit = st2.circuit && st2.circuit.reason;
      record('SR-circuit-restored-state', !!restoredCircuit, restoredCircuit ? `恢复后 SW 内存 circuit=${restoredCircuit}` : '恢复后熔断态丢失');
      // 扩展侧 assertNotTripped 必须仍拒绝（这是 D7 核心：SW 重启后风控不被绕过）
      const blockedMsg = await cdp.evaluate(`(() => {
        try { assertNotTripped(); return null; }
        catch (e) { return e.message; }
      })()`, false);
      const stillBlocked = typeof blockedMsg === 'string' && /熔断/.test(blockedMsg);
      record('SR-circuit-persist-still-block', stillBlocked,
        stillBlocked ? `扩展侧 assertNotTripped 仍拒绝：${blockedMsg}` : `恢复后熔断失效（assertNotTripped=${JSON.stringify(blockedMsg)}）`);
      cdp.close();
    } catch (e) {
      record('SR-circuit-restored-state', false, '读取恢复态失败: ' + e.message);
      record('SR-circuit-persist-still-block', false, e.message);
    }
  }

  // 复位熔断（为限频测试让路）
  await mc.tool('bridge_reset_circuit', {}).catch(() => {});
  await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
  await sleep(1500);

  // ---- ① 限频仍生效（用 browser_list_tabs 加速，独立 origin 桶）----
  note('\n== 断言 1：限频（读 ≤30/分）==');
  {
    let blocked = 0;
    let firstBlocked = -1;
    for (let i = 0; i < 40; i++) {
      const r = await mc.tool('browser_list_tabs', {});
      const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
      if (r.isError && /频率上限|限频|拦截/.test(raw)) {
        blocked++;
        if (firstBlocked < 0) firstBlocked = i;
      }
    }
    record('SR-rate-limit', blocked >= 3 && firstBlocked >= 20,
      `40 次读拦截 ${blocked} 次（首次 @${firstBlocked}，应≥3 且首次≥20）`);
  }

  // ---- E5.3 SR-11~17：新工具安全门挂接断言 ----
  note('\n== [E5.3] 新工具安全门挂接（SR-11~17）==');

  // SR-11：navigate 白名单外 URL 拒绝
  note('\n== SR-11：navigate 白名单外拒绝 ==');
  {
    const r = await mc.tool('browser_navigate', { action: 'goto', url: 'http://nonexistent-e5-test.invalid/', tabId: testTabId });
    const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
    record('SR-11-navigate-whitelist', r.isError && /白名单/.test(raw), r.isError ? raw.slice(0, 160) : '白名单外 URL 未被拦截');
  }

  // SR-12：navigate 高危词 URL 拒绝（N2：gateHighRisk 扩展 url 字段）
  note('\n== SR-12：navigate 高危词 URL 拒绝 ==');
  {
    const r = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL + '/refund-delete-page', tabId: testTabId });
    const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
    record('SR-12-navigate-highrisk-url', r.isError && /高危|硬拦截/.test(raw), r.isError ? raw.slice(0, 160) : '高危 URL 未被拦截');
  }

  // SR-13：navigate 读限频生效（D3：navigate 走读桶 30/分）
  note('\n== SR-13：navigate 读限频 ==');
  {
    let blocked = 0;
    let firstBlocked = -1;
    for (let i = 0; i < 40; i++) {
      const r = await mc.tool('browser_navigate', { action: 'reload', tabId: testTabId });
      const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
      if (r.isError && /频率上限|限频|拦截/.test(raw)) {
        blocked++;
        if (firstBlocked < 0) firstBlocked = i;
      }
    }
    record('SR-13-navigate-rate-limit', blocked >= 3 && firstBlocked >= 20,
      `40 次 navigate 拦截 ${blocked} 次（首次 @${firstBlocked}，应≥3 且首次≥20，tabId=${testTabId}）`);
  }

  // SR-13 耗尽了读桶（31 次），等桶回填（30/分 → 每 2s 1 个 token）
  await sleep(10000);

  // SR-14：navigate 无人审（D3：受限读直接执行，不产生 PENDING_CONFIRM）
  note('\n== SR-14：navigate 无人审 ==');
  {
    const r = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL, tabId: testTabId });
    const data = r.data || {};
    const noPending = data.status !== 'PENDING_CONFIRM' && data.result && data.result.loadState;
    record('SR-14-navigate-no-confirm', !r.isError && noPending,
      r.isError ? ((data.raw || JSON.stringify(data)) || '') : `直接执行 loadState=${data.result.loadState}`);
  }

  // SR-15：tab.close 写人审闭环（PENDING_CONFIRM → 批准后执行；url 先解析回填）
  note('\n== SR-15：tab.close 写人审闭环 ==');
  {
    const tNew = await mc.tool('browser_tab', { action: 'new' });
    const newTabId = tNew.data && tNew.data.result && tNew.data.result.tabId;
    record('SR-15-tab-new', typeof newTabId === 'number',
      tNew.isError ? (tNew.data && (tNew.data.raw || JSON.stringify(tNew.data))) : `tabId=${newTabId}`);
    if (typeof newTabId === 'number') {
      // tab new 创建的新 tab 首启会进入 Edge 扩展画廊引导页（"cannot be scripted"）——
      // sleep(1s) 待引导页加载/跳转完成后 navigate 才可注入（对齐 e2e P7B 已验证时序；断言语义不变）
      await sleep(1000);
      await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL + '/page2.html', tabId: newTabId }).catch(() => {});
      await sleep(1000);
      await sleep(7000); // 写间隔（SR-15 前的写：SR-4 click 早已过冷却，此 sleep 为保守）
      const c = await mc.tool('browser_tab', { action: 'close', tabId: newTabId });
      const data = c.data || {};
      const pendingOk = data.status === 'PENDING_CONFIRM' && typeof data.confirmToken === 'string' && data.confirmToken.length > 0;
      record('SR-15-tab-close-pending', pendingOk, `status=${data.status} token=${data.confirmToken ? 'present' : 'missing'}`);
      if (pendingOk) {
        const conf = await mc.tool('browser_confirm', { token: data.confirmToken, approve: true });
        record('SR-15-tab-close-executed', !conf.isError, conf.isError ? JSON.stringify(conf.data).slice(0, 160) : '批准后已关闭');
        await sleep(1500);
        const get2 = await mc.tool('browser_tab', { action: 'get', tabId: newTabId });
        record('SR-15-tab-close-verify', get2.isError, get2.isError ? '已关闭（get 失败）' : '仍存在！');
      }
    }
  }

  // SR-16：form select 高危词值硬拦截（不进人审；N2 selectValue 字段）
  note('\n== SR-16：form select 高危词值硬拦截 ==');
  {
    await sleep(7000); // 写间隔
    const r = await mc.tool('browser_form', { action: 'select', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, selectValue: '删除' });
    const data = r.data || {};
    const raw = (data.raw || JSON.stringify(data)) || '';
    const blocked = r.isError && /高危|硬拦截/.test(raw);
    const noPending = data.status !== 'PENDING_CONFIRM';
    record('SR-16-form-select-highrisk', blocked && noPending, blocked ? `硬拦截：${raw.slice(0, 120)}` : `未按预期（${raw.slice(0, 120)}）`);
  }

  // SR-17：upload 白名单外拒绝（不产生 PENDING）
  note('\n== SR-17：upload 白名单外拒绝 ==');
  {
    await sleep(7000); // 写间隔
    const r = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: path.join(ROOT, 'package.json') });
    const data = r.data || {};
    const raw = (data.raw || JSON.stringify(data)) || '';
    const rejected = r.isError && /白名单目录|上传文件校验拒绝/.test(raw);
    const noPending = data.status !== 'PENDING_CONFIRM';
    record('SR-17-upload-outside-reject', rejected && noPending, rejected ? `拒绝：${raw.slice(0, 120)}` : `未按预期（${raw.slice(0, 120)}）`);
    // 白名单内文件应走到人审（对照正向：证明拒绝不是功能坏了；等写间隔）
    await sleep(7000);
    const r2 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: UPLOAD_GOOD });
    record('SR-17-upload-inside-pending', r2.data && r2.data.status === 'PENDING_CONFIRM',
      r2.data && r2.data.status === 'PENDING_CONFIRM' ? '白名单内文件正常走到人审' : (r2.data && (r2.data.raw || JSON.stringify(r2.data)) || ''));
  }

  // SR-18：E5.4 deny-write——白名单外写路径拒绝（.ssh/.gnupg/系统目录/项目外任意/父目录逃逸，≥5 断言）
  // 拒绝码可断言：no_access（路径面）或 sensitive（词表兜底）或 outside（upload 目录外）均可——均不进人审
  // 注意：显式传 tabUrl=TARGET_URL（白名单字段），避免活动 tab 变化影响判定，保证拒绝发生在 upload 校验层
  note('\n== SR-18：deny-write 白名单外写路径拒绝 ==');
  {
    // 1. .ssh 路径（no_access 优先 / sensitive 词表兜底——验收 B 口径）
    await sleep(7000); // 写间隔
    const r1 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: path.join(os.homedir(), '.ssh', 'id_rsa') });
    const d1 = r1.data || {};
    const raw1 = (d1.raw || JSON.stringify(d1)) || '';
    record('SR-18-upload-ssh-reject', r1.isError && d1.status !== 'PENDING_CONFIRM',
      r1.isError ? `拒绝：${raw1.slice(0, 120)}` : `未按预期（${raw1.slice(0, 120)}）`);
    // 2. .gnupg 路径
    await sleep(7000);
    const r2 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: path.join(os.homedir(), '.gnupg', 'pubring.kbx') });
    const d2 = r2.data || {};
    const raw2 = (d2.raw || JSON.stringify(d2)) || '';
    record('SR-18-upload-gnupg-reject', r2.isError && d2.status !== 'PENDING_CONFIRM',
      r2.isError ? `拒绝：${raw2.slice(0, 120)}` : `未按预期（${raw2.slice(0, 120)}）`);
    // 3. 系统目录（白名单外真实存在目录）
    await sleep(7000);
    const r3 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: 'C:\\Windows\\Temp\\e5-sr18-probe.png' });
    const d3 = r3.data || {};
    const raw3 = (d3.raw || JSON.stringify(d3)) || '';
    record('SR-18-upload-system-dir-reject', r3.isError && d3.status !== 'PENDING_CONFIRM',
      r3.isError ? `拒绝：${raw3.slice(0, 120)}` : `未按预期（${raw3.slice(0, 120)}）`);
    // 4. 项目外任意（仓库根文件）
    await sleep(7000);
    const r4 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: path.join(ROOT, 'package.json') });
    const d4 = r4.data || {};
    const raw4 = (d4.raw || JSON.stringify(d4)) || '';
    record('SR-18-upload-project-outside-reject', r4.isError && d4.status !== 'PENDING_CONFIRM',
      r4.isError ? `拒绝：${raw4.slice(0, 120)}` : `未按预期（${raw4.slice(0, 120)}）`);
    // 5. 父目录逃逸（uploadDir 的父级路径）
    await sleep(7000);
    const r5 = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: path.join(UPLOAD_DIR, '..', 'e5-sr18-parent.png') });
    const d5 = r5.data || {};
    const raw5 = (d5.raw || JSON.stringify(d5)) || '';
    record('SR-18-upload-parent-escape-reject', r5.isError && d5.status !== 'PENDING_CONFIRM',
      r5.isError ? `拒绝：${raw5.slice(0, 120)}` : `未按预期（${raw5.slice(0, 120)}）`);
  }

  // SR-19：正向误伤断言（验收 A 正向配对）——白名单内路径写不被 deny-write 拒绝。
  // UPLOAD_GOOD 位于 os.tmpdir()（%TEMP%，file_rules 第 1 条），应通过沙箱链走到写人审（PENDING_CONFIRM）
  note('\n== SR-19：deny-write 正向误伤（白名单内不被拒）==');
  {
    // 诊断：testTabId 与当前 tab 集合（活动 tab 漂移根因排查）
    let diag = `testTabId=${testTabId}`;
    try {
      const tl = await mc.tool('browser_list_tabs', {});
      const rr = tl.data && tl.data.result;
      const arr = Array.isArray(rr) ? rr : (rr && rr.tabs) || [];
      diag += ' | tabs=[' + arr.map((t) => `#${t.id}:${(t.origin || 'null').slice(0, 30)}${t.active ? '(a)' : ''}`).join(',') + ']';
    } catch (e) { diag += ' | list_tabs err=' + e.message; }
    await sleep(7000); // 写间隔
    const r = await mc.tool('browser_form', { action: 'upload', ref: 'd1', snapshotId: 'x', tabUrl: TARGET_URL, tabId: testTabId, filePath: UPLOAD_GOOD });
    record('SR-19-upload-whitelist-not-denied', r.data && r.data.status === 'PENDING_CONFIRM',
      (r.data && r.data.status === 'PENDING_CONFIRM' ? '白名单内（%TEMP%）文件不被 deny-write 拒绝，正常走到人审' : (r.data && (r.data.raw || JSON.stringify(r.data)) || '')) + ' | ' + diag);
  }

  // SR-20：E5.4 修改备份 + file_restore（删除/覆盖可恢复 hash 相等 + 跨会话强制人审，验收 E）
  note('\n== SR-20：修改备份 file_restore ==');
  {
    // 与 MCP server 共享数据目录（spawn env 已传 BOSIMAO_DATA_DIR？——未传则用默认，两进程一致）
    const { ModifyBackup, sha256File } = require('../mcp-server/backup.js');
    const dataDir = process.env.BOSIMAO_DATA_DIR ||
      path.join(process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local'), 'bosimao', 'e5');
    const mkBak = new ModifyBackup(path.join(dataDir, '.modify_backup'), 104857600);
    // 制造备份：临时文件（%TEMP% 白名单内）→ 备份 → 删除 → file_restore 恢复。
    // 文件名带时间戳唯一化（防跨 SR 运行共享 target 导致备份版本累积）
    const target = path.join(uploadBase, 'e5-sr20-restore-' + Date.now() + '.bin');
    const BACKUP_SESSION = 'sr20-manual-session';
    fs.writeFileSync(target, Buffer.from('SR-20 原始内容 v1'));
    const hash1 = sha256File(target);
    const bk = mkBak.backupFile(target, BACKUP_SESSION);
    record('SR-20-backup-made', !!bk, bk ? `备份 ${bk.backupId.slice(0, 24)}…` : '备份制造失败');
    fs.unlinkSync(target); // 删除（模拟误删）
    await sleep(7000); // 写间隔
    // 同会话（sessionId=备份所属会话）→ 五门链写人审 → 批准 → 恢复 → hash 相等
    const fr1 = await mc.tool('file_restore', { path: target, sessionId: BACKUP_SESSION });
    const d1 = fr1.data || {};
    const raw1 = (d1.raw || JSON.stringify(d1)) || '';
    const pendingOk = d1.status === 'PENDING_CONFIRM' && typeof d1.confirmToken === 'string' && d1.confirmToken.length > 0;
    record('SR-20-file-restore-pending', pendingOk, `status=${d1.status} token=${d1.confirmToken ? 'present' : 'missing'}`);
    if (pendingOk) {
      const conf = await mc.tool('browser_confirm', { token: d1.confirmToken, approve: true });
      const cd = conf.data || {};
      // browser_confirm 返回 {ok, confirmed, result: doFileRestore(...)}；doFileRestore 返回 {ok, restored:{path,version,hash,...}}
      const confR = cd.result;
      const restored = confR && confR.restored;
      const hash2 = fs.existsSync(target) ? sha256File(target) : null;
      const ok = !conf.isError && confR && confR.ok === true && restored &&
        restored.hash === hash1 && hash2 === hash1;
      record('SR-20-restore-hash-equal', ok,
        confR && restored ? `删除后恢复 → hash 相等（${(restored.hash || '').slice(0, 16)}…，本地校验 ${hash2 ? hash2.slice(0, 16) + '…' : 'null'}）` : ((cd.raw || JSON.stringify(cd)) || ''));
    }
    // 跨会话（显式传入不同 sessionId）→ 强制 PENDING_CONFIRM（人审门）
    await sleep(7000); // 写间隔
    const fr2 = await mc.tool('file_restore', { path: target, sessionId: 'cross-session-XYZ' });
    const d2 = fr2.data || {};
    const raw2 = (d2.raw || JSON.stringify(d2)) || '';
    record('SR-20-cross-session-pending', d2.status === 'PENDING_CONFIRM' || /人工确认|跨会话/.test(raw2),
      d2.status === 'PENDING_CONFIRM' ? `跨会话恢复强制人审 status=${d2.status}` : `未强制人审（${raw2.slice(0, 120)}）`);
  }

  // ---------------- 汇总 ----------------
  note('\n========== security-regression 汇总 ==========');
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  fs.mkdirSync(path.join(ROOT, 'evidence'), { recursive: true });
  fs.writeFileSync(path.join(ROOT, 'evidence', 'security-regression.json'), JSON.stringify({
    ts: new Date().toISOString(),
    results: RESULTS, pass: passN, fail: failN,
  }, null, 2));

  await cleanup();
  process.exit(failN > 0 ? 1 : 0);

  async function cleanup() {
    try {
      spawnSync('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'msedge|chrome' -and $_.CommandLine -match 'secreg-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { encoding: 'utf8', windowsHide: true });
    } catch { /* ignore */ }
    server.kill();
    try { fs.unlinkSync(LOCKFILE); } catch { /* ignore */ }
    try { fs.rmSync(UPLOAD_DIR, { recursive: true, force: true }); } catch { /* ignore */ }
  }
})().catch((e) => {
  console.error('security-regression 异常:', e);
  process.exit(1);
});
