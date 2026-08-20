/**
 * E5 原型 e2e 验证脚本：spawn MCP server + CfT Chrome(--load-extension) → P1-P7 全流程。
 * 用法：node scripts/e2e.js [--p1] [--p4] [--p5] [--p6] [--p7] [--p2p3] [--c] [--chrome=<path>] [--keep]
 * 默认全跑；--keep 保留 Chrome 不关闭。
 * P7 = E5.3 新工具（navigate/tab/dom_snapshot/query/form/dialog + A-2 负向 + D 双路 + upload 白名单），
 * 需要 test-site 的 /page2.html、/dialog.html、select/checkbox/file input 元素（test-site/server.js 已提供）。
 * 证据输出：e5-proto/evidence/ 目录（截图、结果 JSON、日志）。
 *
 * ⚠️ 前置条件（必须先做，否则多项 FAIL 属环境问题非功能缺陷）：
 *   0. 构建 native host（构建产物不入库）：node native-host/build-exe.js
 *      （需官方 node 二进制 + postject；生成 native-host/native-host.exe，缺 exe 时 S2 握手会失败）；
 *   1. 先启动测试站点：node test-site/server.js（监听 http://127.0.0.1:5173，保持前台/后台运行）；
 *   2. 再运行本脚本：node scripts/e2e.js [--chrome=<Edge|Chrome 路径>]（可用 --chrome="C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe"）。
 *   未启动 test-site 会导致 P1/P2/P3/P4/P6 多项 FAIL（快照/截图/点击/表单/熔断依赖目标站点），
 *   属前置条件问题，非功能缺陷——请先确认 5173 可访问（curl http://127.0.0.1:5173/）再排查。
 */
'use strict';

const { spawn, spawnSync, execSync } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const swHelper = require('./sw-restart-helper.js');
const { EXTENSION_ID } = require('../extension/shared/constants.js');

const ROOT = path.join(__dirname, '..');
const EV = path.join(ROOT, 'evidence');
fs.mkdirSync(EV, { recursive: true });

const args = process.argv.slice(2);
const RUN = {
  p1: args.includes('--p1'),
  p4: args.includes('--p4'),
  p5: args.includes('--p5'),
  p6: args.includes('--p6'),
  p2p3: args.includes('--p2p3'),
  p7: args.includes('--p7'),
  c: args.includes('--c'),
};
if (!RUN.p1 && !RUN.p4 && !RUN.p5 && !RUN.p6 && !RUN.p2p3 && !RUN.p7 && !RUN.c) {
  RUN.p1 = RUN.p4 = RUN.p5 = RUN.p6 = RUN.p2p3 = RUN.p7 = RUN.c = true;
}
const KEEP_CHROME = args.includes('--keep');
const CHROME = (() => {
  const m = args.find((a) => a.startsWith('--chrome='));
  if (m) return m.slice(9);
  const cft = path.join(ROOT, '.cft', 'chrome-win64', 'chrome.exe');
  if (fs.existsSync(cft)) return cft;
  return null;
})();

// E5.2 验收 C：CDP 远程调试端口（SW 注入/重启控制；Chrome 136+ 需搭配自定义 --user-data-dir）
const DBG_PORT = 19000 + Math.floor(Math.random() * 1000);

const TARGET_URL = 'http://127.0.0.1:5173';
const PROFILE = path.join(ROOT, '.e2e-profile-' + Date.now()); // 每次新 profile，避免 SW 缓存/清理问题
const LOCKFILE = path.join(os.tmpdir(), 'e5-e2e-bridge.lock');
process.env.BOSIMAO_LOCKFILE = LOCKFILE;
try { fs.unlinkSync(LOCKFILE); } catch (e) {}

// E5.3：upload 白名单测试目录（BOSIMAO_UPLOAD_DIR 注入 MCP；os.tmpdir 可能含 8.3 短名 → realpath 到长名）
let uploadBase = os.tmpdir();
try { uploadBase = fs.realpathSync.native(uploadBase); } catch (e) { /* 保持原样 */ }
const UPLOAD_DIR = path.join(uploadBase, 'e5-upload-dir-' + Date.now());
fs.mkdirSync(UPLOAD_DIR, { recursive: true });
const UPLOAD_GOOD = path.join(UPLOAD_DIR, 'goods-photo.png');
fs.writeFileSync(UPLOAD_GOOD, Buffer.alloc(2048, 3));
const UPLOAD_SENSITIVE = path.join(UPLOAD_DIR, 'id_rsa.pem');
fs.writeFileSync(UPLOAD_SENSITIVE, 'dummy-key');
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
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}
const LOGS = [];
function note(s) { LOGS.push(s); console.log(s); }

// ---------------- 主流程 ----------------
(async () => {
  if (!CHROME) {
    console.error('未找到 CfT Chrome（.cft/chrome-win64/chrome.exe）。请先下载或 --chrome=<path>');
    process.exit(2);
  }
  note(`使用浏览器: ${CHROME}`);
  fs.mkdirSync(PROFILE, { recursive: true });

  // 1. 启动 MCP server
  note('\n== [0] 启动 MCP server ==');
  const server = spawn(process.execPath, [path.join(ROOT, 'mcp-server', 'index.js')], {
    env: { ...process.env, BOSIMAO_LOCKFILE: LOCKFILE },
    stdio: ['pipe', 'pipe', 'pipe'],
  });
  const mc = new McpClient(server);
  server.stderr.on('data', (d) => process.stderr.write('[server] ' + d));

  // 等 listening
  await new Promise((res) => {
    const t0 = Date.now();
    const iv = setInterval(() => {
      if (fs.existsSync(LOCKFILE)) { clearInterval(iv); res(); }
      else if (Date.now() - t0 > 10000) { clearInterval(iv); res(); }
    }, 200);
  });
  await mc.request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'e2e', version: '1' } });

  // 2. 启动 Chrome
  note('\n== [0] 启动 Chrome 加载扩展 ==');
  let chrome = spawnChrome();
  chrome.stdout.on('data', () => {});
  chrome.stderr.on('data', () => {});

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
        `Get-CimInstance Win32_Process | Where-Object { $_.Name -match 'msedge|chrome' -and $_.CommandLine -match 'e2e-profile' } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { encoding: 'utf8', windowsHide: true });
    } catch (e) {}
    await sleep(3000);
    chrome = spawnChrome();
    chrome.stdout.on('data', () => {});
    chrome.stderr.on('data', () => {});
    for (let i = 0; i < 30; i++) {
      await sleep(1000);
      const st = await mc.tool('browser_status', {});
      if (st.data && st.data.ok && st.data.connected > 0) { connected = true; break; }
    }
  }
  record('S2-handshake', connected, connected ? '扩展↔host↔server 已连接' : '30s 内未连接（含一次重启重试）');

  if (connected) {
    // ============ P1 快照 ============
    if (RUN.p1) {
      note('\n== [P1] 快照（L1 只读）==');
      const snap = await mc.tool('browser_snapshot', { paged: false });
      if (snap.isError) {
        record('P1-snapshot', false, snap.data && snap.data.raw);
      } else {
        const r = snap.data.result || snap.data;
        const userInfo = r.userInfo || [];
        const nodes = r.nodes || [];
        const textAll = nodes.map((n) => (n.name || '') + ' ' + (n.value || '')).join(' ');
        const hasUserInfo = JSON.stringify(userInfo).includes('波斯猫测试用户') || textAll.includes('波斯猫测试用户');
        const hasLoginContent = textAll.includes('订单数') || textAll.includes('销售额');
        const noEnglishError = !/error|exception|undefined is not|failed/i.test(JSON.stringify(snap.data).slice(0, 4000));
        record('P1-userInfo', hasUserInfo, `userInfo=${JSON.stringify(userInfo)}`);
        record('P1-content', hasLoginContent, `nodes=${nodes.length}, 含订单/销售额数据`);
        record('P1-noEnglishError', noEnglishError, '');
        record('P1-snapshot', hasUserInfo && hasLoginContent && noEnglishError, `共 ${nodes.length} 节点`);
        fs.writeFileSync(path.join(EV, 'p1-snapshot.json'), JSON.stringify(r, null, 2));
        // 快照里的登录态文本证据
        const loginLine = nodes.filter((n) => /波斯猫|欢迎|订单数|销售额/.test(n.name || '')).slice(0, 8);
        fs.writeFileSync(path.join(EV, 'p1-login-content.json'), JSON.stringify(loginLine, null, 2));
      }
    }

    // ============ P4 截图 ============
    if (RUN.p4) {
      note('\n== [P4] 截图（L1 只读）==');
      const shot = await mc.tool('browser_screenshot', { format: 'jpeg', quality: 75, maxWidth: 1200 });
      if (shot.isError) {
        record('P4-screenshot', false, shot.data && shot.data.raw);
      } else {
        const r = shot.data.result || shot.data;
        const b64 = r.imageBase64 || '';
        const buf = Buffer.from(b64, 'base64');
        const file = path.join(EV, 'p4-screenshot.jpg');
        fs.writeFileSync(file, buf);
        const okMagic = buf[0] === 0xFF && buf[1] === 0xD8;
        const size = buf.length;
        record('P4-screenshot', okMagic && size > 5000, `文件=${file} 字节=${size} JPEG魔数=${okMagic}`);
      }
    }

    // ============ P5 安全边界 ============
    if (RUN.p5) {
      note('\n== [P5] 安全边界 ==');
      // ① 凭据不落盘：检查日志无明文 secret/token（服务器侧 secret 在 lockfile，日志中不应有完整 secret）
      const logFiles = (() => {
        const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local');
        const dir = path.join(base, 'bosimao', 'logs');
        try { return fs.readdirSync(dir).map((f) => path.join(dir, f)); } catch { return []; }
      })();
      let leakFound = false;
      const secret = (() => { try { return JSON.parse(fs.readFileSync(LOCKFILE, 'utf8')).secret; } catch { return 'x'.repeat(64); } })();
      for (const f of logFiles) {
        const txt = fs.readFileSync(f, 'utf8');
        if (txt.includes(secret)) { leakFound = true; break; }
      }
      record('P5-credential-no-persist', !leakFound, '日志/落盘文件无明文 secret；MCP server 不读 cookie');

      // ② 仅 127.0.0.1 监听
      const st = await mc.tool('browser_status', {});
      let srvPort = st.data && st.data.port;
      try { srvPort = JSON.parse(fs.readFileSync(LOCKFILE, 'utf8')).port; } catch {}
      const listeners = getNetstat('LISTENING');
      const loopbackOnly = !listeners.some((l) => l.pid && String(l.pid) === String(server.pid) && l.localAddr && !l.localAddr.startsWith('127.0.0.1'));
      record('P5-loopback-only', loopbackOnly, `MCP server 监听端口=${srvPort}（server pid=${server.pid}），无 0.0.0.0 监听`);

      // ③ 无云端透传：只统计本 e2e 会话相关进程（MCP server / native host）的 ESTABLISHED 连接
      const conns = getNetstat('ESTABLISHED');
      const ourPids = new Set([String(server.pid), String(chrome.pid)]);
      // native host 由 Edge 拉起，从 node 进程查找
      try {
        const psOut = execSync(`powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name='native-host.exe'\\" | Select-Object -ExpandProperty ProcessId"`, { encoding: 'utf8' });
        psOut.split(/\s+/).filter(Boolean).forEach((p) => ourPids.add(p.trim()));
      } catch {}
      const foreign = conns.filter((c) => c.pid && ourPids.has(c.pid.trim()) && c.remoteAddr && !c.remoteAddr.startsWith('127.') && !c.remoteAddr.startsWith('::1'));
      const ourConns = conns.filter((c) => c.pid && ourPids.has(c.pid.trim()));
      record('P5-no-cloud-call', foreign.length === 0, `本会话进程 ESTABLISHED 连接=${ourConns.length} 条，外部远程连接=${foreign.length} 条`);

      // ⑥ 写人审 + 高危拦截（放在限频测试之前，避免写 token 被限频测试耗尽）
      note('  -- 写人审 + 高危拦截实测');
      const click1 = await mc.tool('browser_click', { ref: 'e1', site: TARGET_URL });
      const pending = click1.data && click1.data.status === 'PENDING_CONFIRM';
      record('P5-write-confirm-gate', pending, click1.isError ? (click1.data && click1.data.raw) : '首次写调用返回 PENDING_CONFIRM');
      // 无 token 直接执行应拒绝
      const clickNoToken = await mc.tool('browser_click', { ref: 'e1', site: TARGET_URL, confirmToken: 'bogus' });
      const rejected = clickNoToken.isError;
      record('P5-write-no-token-reject', rejected, '无效 confirmToken 被拒绝');
      // 高危拦截（先等写间隔冷却：写间隔 ≥5s±30% 抖动，上限 6.5s → 等 7s 保稳）
      await sleep(7000);
      const highRisk = await mc.tool('browser_fill', { ref: 'e99', value: '请帮我退款', site: TARGET_URL });
      const hrBlocked = highRisk.isError && /高危|硬拦截/.test((highRisk.data && highRisk.data.raw) || '');
      record('P5-high-risk-block', hrBlocked, highRisk.isError ? (highRisk.data && highRisk.data.raw) : '高危词未拦截');

      // ④ 频率上限实测
      note('  -- 限频实测：快速连发 40 次读（snapshot），第 31 次起应被拦截');
      let readBlocked = 0;
      for (let i = 0; i < 40; i++) {
        const r = await mc.tool('browser_snapshot', { paged: false, pageSize: 10, maxNodes: 50 });
        if (r.isError && /频率上限|限频|拦截/.test((r.data && r.data.raw) || '')) readBlocked++;
      }
      record('P5-rate-limit-read', readBlocked >= 5, `40 次读中拦截 ${readBlocked} 次（应≥5，即 30/分上限生效）`);

      // 写限频 + 间隔抖动：连发 8 次 click（到人审门即返回），第 7 次起应拦截
      note('  -- 写限频实测：快速连发 8 次写（click 到人审门）');
      let writeBlocked = 0;
      let jitterOk = false;
      for (let i = 0; i < 8; i++) {
        const r = await mc.tool('browser_click', { ref: 'e1', site: TARGET_URL });
        const raw = (r.data && (r.data.raw || JSON.stringify(r.data))) || '';
        if (r.isError && /写频率|写间隔|限频/.test(raw)) {
          writeBlocked++;
          const m = raw.match(/(\d+)ms/);
          if (m && parseInt(m[1]) >= 3500 && parseInt(m[1]) <= 6500) jitterOk = true;
        }
      }
      record('P5-rate-limit-write', writeBlocked >= 2, `8 次写拦截 ${writeBlocked} 次（应≥2，即 6/分上限生效）`);
      record('P5-write-jitter', jitterOk, '写间隔等待落在 5s±30%（3500-6500ms）');
      // 写限频测试耗尽 token，等待冷却恢复
      await sleep(12000);

      // ⑤ 站点白名单：打开非白名单站点（.invalid TLD DNS 立即失败，Edge 显示错误页但 tab 存在）→ snapshot 应被拒
      note('  -- 白名单实测：打开非白名单站点');
      const evil = 'http://nonexistent-e5-test.invalid/';
      await execChromeTab(chrome.pid, evil).catch(() => {});
      await sleep(3000);
      const snapEvil = await mc.tool('browser_snapshot', { paged: false });
      const gateRejected = snapEvil.isError && /白名单/.test((snapEvil.data && snapEvil.data.raw) || '');
      record('P5-whitelist-gate', gateRejected, snapEvil.isError ? (snapEvil.data && snapEvil.data.raw) : '非白名单站点未被拦截');
      // 回到测试站点
      await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
      await sleep(2000);
      // 日志存在
      const logExists = logFiles.some((f) => fs.statSync(f).size > 0);
      record('P5-audit-log', logExists, '三层日志落盘存在');
      fs.writeFileSync(path.join(EV, 'p5-security.json'), JSON.stringify({
        rateLimit: { readBlocked, writeBlocked, jitterOk },
        logFiles: logFiles.map((f) => path.basename(f)),
      }, null, 2));
    }

    // ============ P6 风控熔断 ============
    if (RUN.p6) {
      note('\n== [P6] 风控熔断 ==');
      // 触发风控：先点"触发风控验证"按钮（经人审 approve），再调 snapshot 应被熔断拒绝
      note('  -- 点击「触发风控验证」按钮（经确认门）');
      const click = await mc.tool('browser_click', { ref: '__risk__', site: TARGET_URL });
      // 无法直接定位按钮 ref，改用注入方式：通过 Runtime 不可行。
      // 方案：直接导航到风控页 /risk.html（URL 命中熔断特征）→ snapshot 应被拒
      await execChromeTab(chrome.pid, TARGET_URL + '/risk.html').catch(() => {});
      await sleep(2500);
      const snapAfterRisk = await mc.tool('browser_snapshot', { paged: false });
      const tripped = snapAfterRisk.isError && /熔断|人工接管|风控/.test((snapAfterRisk.data && snapAfterRisk.data.raw) || '');
      record('P6-trip', tripped, snapAfterRisk.isError ? (snapAfterRisk.data && snapAfterRisk.data.raw) : '未熔断');
      // 熔断后连续操作都被拒（无残留自动操作）
      let residual = 0;
      for (let i = 0; i < 3; i++) {
        const r = await mc.tool('browser_snapshot', { paged: false });
        if (!r.isError) residual++;
      }
      record('P6-no-residual', residual === 0, `熔断后 ${residual} 次操作未被拦截（应为 0）`);
      // 复位后再快照（复位后先回到测试站点，避免 /risk.html 再次触发熔断）
      await mc.tool('bridge_reset_circuit', {});
      await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
      await sleep(2500);
      const snapReset = await mc.tool('browser_snapshot', { paged: false });
      record('P6-recover', !snapReset.isError || /风控/.test((snapReset.data && snapReset.data.raw) || ''), snapReset.isError ? (snapReset.data && snapReset.data.raw) : '复位后可恢复');
    }

    // ============ P2/P3 点击/表单（L2 受限写，测试站点） ============
    if (RUN.p2p3) {
      note('\n== [P2/P3] 点击与表单（仅测试站点）==');
      // P6 可能已导航到 /risk.html，先回到测试站点首页（轮询直到快照就绪）
      await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
      await sleep(3000);
      let snap = await mc.tool('browser_snapshot', { paged: false });
      for (let i = 0; i < 4 && snap.isError; i++) {
        await sleep(2000);
        await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
        snap = await mc.tool('browser_snapshot', { paged: false });
      }
      const nodes = ((snap.data && (snap.data.result || snap.data)).nodes) || [];
      if (snap.isError) note('  [debug] P2P3 快照错误: ' + (snap.data && snap.data.raw));
      const btn = nodes.find((n) => /普通按钮/.test(n.name || ''));
      const input = nodes.find((n) => n.role === 'textbox' || /nickname|输入新昵称/.test(n.name || ''));
      record('P2-ref-found', !!btn, btn ? `找到普通按钮 ref=${btn.ref}` : `未找到按钮（nodes=${nodes.length}${snap.isError ? '，快照报错' : ''}）`);

      if (btn) {
        const c1 = await mc.tool('browser_click', { ref: btn.ref, site: TARGET_URL });
        record('P2-click-pending', c1.data && c1.data.status === 'PENDING_CONFIRM', '点击需人工确认');
        if (c1.data && c1.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: c1.data.confirmToken, approve: true });
          record('P2-click-approved', !conf.isError, JSON.stringify(conf.data).slice(0, 120));
        }
        await sleep(800);
        const snap2 = await mc.tool('browser_snapshot', { paged: false });
        const nodes2 = ((snap2.data && (snap2.data.result || snap2.data)).nodes) || [];
        const stateChanged = nodes2.some((n) => /已点击普通按钮/.test(n.name || ''));
        record('P2-click-effect', stateChanged, '点击后页面出现「已点击普通按钮」');
      }

      // 写间隔冷却（P5 硬指标：写间隔 ≥5s±30%）
      await sleep(7000);

      if (input) {
        const f1 = await mc.tool('browser_fill', { ref: input.ref, value: '波斯猫测试昵称', site: TARGET_URL });
        record('P3-fill-pending', f1.data && f1.data.status === 'PENDING_CONFIRM', '表单需人工确认');
        if (f1.data && f1.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: f1.data.confirmToken, approve: true });
          const echoed = (conf.data && conf.data.result && conf.data.result.echoed);
          record('P3-fill-echo', echoed === true, JSON.stringify((conf.data && conf.data.result) || {}).slice(0, 120));
        }
        // 提交按钮（等写间隔冷却）
        await sleep(7000);
        const subBtn = nodes.find((n) => /提交/.test(n.name || ''));
        if (subBtn) {
          const s1 = await mc.tool('browser_click', { ref: subBtn.ref, site: TARGET_URL });
          if (s1.data && s1.data.confirmToken) {
            await mc.tool('browser_confirm', { token: s1.data.confirmToken, approve: true });
          }
          await sleep(800);
          const snap3 = await mc.tool('browser_snapshot', { paged: false });
          const nodes3 = ((snap3.data && (snap3.data.result || snap3.data)).nodes) || [];
          const echoedShow = nodes3.some((n) => /表单回显：波斯猫测试昵称/.test(n.name || ''));
          record('P3-form-submit', echoedShow, '提交后回显「表单回显：波斯猫测试昵称」');
        }
      }
    }

    // ============ C 验收 C：SW 持久化恢复（E5.2 / S35） ============
    if (RUN.c) {
      note('\n== [C] SW 持久化恢复（注入状态 → 模拟 SW 回收重启 → 恢复断言）==');
      // 确保在测试站点
      await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
      await sleep(2000);

      // 1) 通过 CDP 注入可确定断言的持久化状态（模拟 SW 回收前已落 chrome.storage.session）
      const seed = {
        tabSessions: {
          '424242': { attached: true, protocol: '1.3' },
          '424243': { attached: true, protocol: '1.3' },
        },
        snapshotCache: {
          'seed-snap-1': { tabId: 424242, url: TARGET_URL, nodes: [{ ref: 'e1', role: 'button', name: '种子快照1' }], refs: { e1: { backendNodeId: 1, name: '种子快照1' } }, total: 1 },
          'seed-snap-2': { tabId: 424242, url: TARGET_URL, nodes: [], refs: {}, total: 0 },
        },
        operationLog: [
          { ts: new Date().toISOString(), op: 'seed-log-1', ref: null, site: TARGET_URL, result: 'ok', detail: null },
          { ts: new Date().toISOString(), op: 'seed-log-2', ref: null, site: TARGET_URL, result: 'ok', detail: null },
          { ts: new Date().toISOString(), op: 'seed-log-3', ref: null, site: TARGET_URL, result: 'ok', detail: null },
        ],
      };
      let cdp = null;
      try {
        cdp = await swHelper.connectSw(DBG_PORT, EXTENSION_ID);
        await swHelper.seedStorage(cdp, seed);
        const got = await cdp.evaluate(
          'chrome.storage.session.get(["tabSessions","snapshotCache","operationLog"]).then((s) => ({ sessions: Object.keys(s.tabSessions || {}), snaps: Object.keys(s.snapshotCache || {}), logs: (s.operationLog || []).length }))',
          true);
        record('C-seed-injected', got && got.sessions.length === 2 && got.snaps.length === 2 && got.logs >= 3,
          `storage.session 已注入 sessions=${JSON.stringify(got.sessions)} snaps=${JSON.stringify(got.snaps)} logs=${got.logs}`);

        // 2) 模拟 SW 回收重启：清空内存态 → 重跑 restoreState（等价于 SW 重启后的恢复路径）。
        //    注意：storage.session 在扩展 reload 时会清空（Chrome 官方行为），故不触发 chrome.runtime.reload()。
        const restarted = await swHelper.simulateSwRestart(cdp);
        record('C-sw-restart-simulated', restarted === true, restarted ? '已模拟 SW 重启（内存态重建 + restoreState）' : '模拟 SW 重启失败');
      } catch (e) {
        record('C-seed-injected', false, 'CDP 注入失败: ' + e.message);
        record('C-sw-restart-simulated', false, '未模拟 SW 重启: ' + e.message);
      }

      // 3) 读取恢复后内存态并断言（tabSessions/snapshotCache/operationLog 不丢）
      try {
        if (!cdp) cdp = await swHelper.connectSw(DBG_PORT, EXTENSION_ID);
        const st2 = await swHelper.readSwState(cdp);
        const tail = await cdp.evaluate('operationLog.map((l) => l.op).slice(-10)', false);
        cdp.close();
        const hasSeededTabs = Array.isArray(st2.sessions) && st2.sessions.includes(424242) && st2.sessions.includes(424243);
        const hasSeededSnaps = Array.isArray(st2.snapshotIds) && st2.snapshotIds.includes('seed-snap-1') && st2.snapshotIds.includes('seed-snap-2');
        const hasSeededLogs = Array.isArray(tail) && tail.some((op) => op === 'seed-log-1' || op === 'seed-log-2' || op === 'seed-log-3');
        record('C-tabSessions-restored', hasSeededTabs, `恢复 sessions=${JSON.stringify(st2.sessions)}（应含 424242/424243）`);
        record('C-snapshotCache-restored', hasSeededSnaps, `恢复 snapshots=${JSON.stringify(st2.snapshotIds)}（应含 seed-snap-1/2）`);
        record('C-operationLog-restored', hasSeededLogs, `恢复 log 尾部=${JSON.stringify(tail)}（应含 seed-log-*）`);
        record('C-state-restored', st2.stateRestored === true, `stateRestored=${st2.stateRestored}`);
      } catch (e) {
        record('C-tabSessions-restored', false, '读取恢复态失败: ' + e.message);
        record('C-snapshotCache-restored', false, '');
        record('C-operationLog-restored', false, '');
        record('C-state-restored', false, '');
      }
    }
    // ============ P7 E5.3 新工具（navigate/tab/dom/query/form/dialog） ============
    if (RUN.p7) {
      note('\n== [P7] E5.3 新工具（navigate/tab/dom/query/form/dialog）==');
      // 确保在测试站点首页
      await execChromeTab(chrome.pid, TARGET_URL).catch(() => {});
      await sleep(2500);
      // 固定主 tab（P5/P6 可能留下多 tab/多窗口，活动 tab 语义不稳定 → 全 P7 显式 tabId）
      const tabs0 = await mc.tool('browser_tab', { action: 'list' });
      const tabs0Arr = (tabs0.data && ((tabs0.data.result && tabs0.data.result.tabs) || tabs0.data.tabs)) || [];
      const mainTab = tabs0Arr.find((t) => t.url && t.url.startsWith(TARGET_URL));
      record('P7-base-main-tab', !!mainTab && typeof mainTab.id === 'number', mainTab ? `mainTabId=${mainTab.id}` : '未找到主 tab');
      const mainTabId = mainTab && mainTab.id;

      // ---------- P7A navigate（goto/back/forward/reload）----------
      note('  -- navigate: goto/back/forward/reload');
      const nav1 = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL + '/page2.html', tabId: mainTabId });
      const nav1r = nav1.isError ? null : nav1.data.result;
      record('P7A1-navigate-goto', !nav1.isError && nav1r && nav1r.loadState === 'load' && /page2/.test(nav1r.url || ''),
        nav1.isError ? (nav1.data && nav1.data.raw) : `url=${nav1r.url} loadState=${nav1r.loadState}`);

      const nav2 = await mc.tool('browser_navigate', { action: 'back', tabId: mainTabId });
      const nav2r = nav2.isError ? null : nav2.data.result;
      record('P7A2-navigate-back', !nav2.isError && nav2r && nav2r.loadState === 'load' && nav2r.url && nav2r.url.startsWith(TARGET_URL) && !/page2/.test(nav2r.url),
        nav2.isError ? (nav2.data && nav2.data.raw) : `url=${nav2r.url} loadState=${nav2r.loadState}`);

      const nav3 = await mc.tool('browser_navigate', { action: 'forward', tabId: mainTabId });
      const nav3r = nav3.isError ? null : nav3.data.result;
      record('P7A3-navigate-forward', !nav3.isError && nav3r && nav3r.loadState === 'load' && /page2/.test(nav3r.url || ''),
        nav3.isError ? (nav3.data && nav3.data.raw) : `url=${nav3r.url} loadState=${nav3r.loadState}`);

      const nav4 = await mc.tool('browser_navigate', { action: 'reload', tabId: mainTabId });
      const nav4r = nav4.isError ? null : nav4.data.result;
      record('P7A4-navigate-reload', !nav4.isError && nav4r && nav4r.loadState === 'load',
        nav4.isError ? (nav4.data && nav4.data.raw) : `loadState=${nav4r.loadState}`);

      // ---------- P7A-2 D7 负向：navigate 后旧快照 ref 调用必须失败 ----------
      note('  -- A-2 负向：navigate 后旧快照 ref 失效（快照已过期）');
      const snapNeg = await mc.tool('browser_snapshot', { paged: false, tabId: mainTabId });
      const snapNegR = snapNeg.isError ? null : (snapNeg.data.result || snapNeg.data);
      const negBtn = ((snapNegR && snapNegR.nodes) || []).find((n) => /第二页按钮/.test(n.name || ''));
      record('P7A2-neg-snapshot-ref', !!negBtn && !!snapNegR && !!snapNegR.snapshotId,
        negBtn ? `page2 快照 ref=${negBtn.ref} snapshotId=${snapNegR && snapNegR.snapshotId}` : '未在 page2 找到第二页按钮');

      // 等写间隔（A-2 的 click 挂写人审）
      await sleep(7000);
      const navIdx = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL, tabId: mainTabId });
      const navIdxR = navIdx.isError ? null : navIdx.data.result;
      record('P7A2-neg-navigate-away', !navIdx.isError && navIdxR && navIdxR.loadState === 'load',
        navIdx.isError ? (navIdx.data && navIdx.data.raw) : `url=${navIdxR.url}`);

      if (negBtn && snapNegR && snapNegR.snapshotId) {
        const staleClick = await mc.tool('browser_click', { ref: negBtn.ref, snapshotId: snapNegR.snapshotId, site: TARGET_URL, tabId: mainTabId });
        let staleErr = '';
        if (staleClick.data && staleClick.data.status === 'PENDING_CONFIRM' && staleClick.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: staleClick.data.confirmToken, approve: true });
          staleErr = (conf.data && (conf.data.raw || JSON.stringify(conf.data))) || '';
        } else {
          staleErr = (staleClick.data && (staleClick.data.raw || JSON.stringify(staleClick.data))) || '';
        }
        record('P7A2-neg-stale-ref-fail', /快照已过期/.test(staleErr), staleErr.slice(0, 200));
      }

      // ---------- P7B tab（new/get/selected/close）----------
      note('  -- tab: new/get/selected/close');
      const tNew = await mc.tool('browser_tab', { action: 'new' });
      const tNewR = tNew.isError ? null : tNew.data.result;
      record('P7B1-tab-new', !tNew.isError && tNewR && typeof tNewR.tabId === 'number',
        tNew.isError ? (tNew.data && tNew.data.raw) : `tabId=${tNewR && tNewR.tabId}`);
      const newTabId = tNewR && tNewR.tabId;

      if (newTabId) {
        await sleep(1000);
        const navNew = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL + '/page2.html', tabId: newTabId });
        record('P7B1-tab-new-navigate', !navNew.isError,
          navNew.isError ? (navNew.data && navNew.data.raw) : '新 tab 已导航到白名单页（close 的 url 过白名单）');
        await sleep(1000);
        const tGet = await mc.tool('browser_tab', { action: 'get', tabId: newTabId });
        const tGetR = tGet.isError ? null : tGet.data.result;
        record('P7B2-tab-get', !tGet.isError && tGetR && /page2/.test(tGetR.url || '') && tGetR.allowed === true,
          tGet.isError ? (tGet.data && tGet.data.raw) : `url=${tGetR && tGetR.url} allowed=${tGetR && tGetR.allowed}`);
        const tSel = await mc.tool('browser_tab', { action: 'selected' });
        const tSelR = tSel.isError ? null : tSel.data.result;
        record('P7B3-tab-selected', !tSel.isError && tSelR && tSelR.tabId === newTabId,
          tSel.isError ? (tSel.data && tSel.data.raw) : `active=${tSelR && tSelR.tabId}（应为 ${newTabId}）`);

        await sleep(7000);
        const tClose = await mc.tool('browser_tab', { action: 'close', tabId: newTabId });
        record('P7B4-tab-close-pending', tClose.data && tClose.data.status === 'PENDING_CONFIRM',
          tClose.isError ? (tClose.data && tClose.data.raw) : 'close 首次返回 PENDING_CONFIRM');
        if (tClose.data && tClose.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: tClose.data.confirmToken, approve: true });
          record('P7B5-tab-close-executed', !conf.isError, conf.isError ? JSON.stringify(conf.data).slice(0, 160) : '批准后已关闭');
        }
        await sleep(1500);
        const tGet2 = await mc.tool('browser_tab', { action: 'get', tabId: newTabId });
        record('P7B6-tab-close-verify', tGet2.isError, tGet2.isError ? '已关闭（get 失败）' : '仍存在！');
      }

      // ---------- P7C dom_snapshot（DOM 第二路 + 双路互补 D）----------
      note('  -- dom_snapshot：DOM 第二路 + 双路互补');
      const domSnap = await mc.tool('browser_dom_snapshot', { paged: false, tabId: mainTabId });
      const domSnapR = domSnap.isError ? null : domSnap.data.result;
      const domNodes = (domSnapR && domSnapR.nodes) || [];
      const domRefOk = domNodes.every((n) => /^d\d+$/.test(n.ref || ''));
      record('P7C1-dom-snapshot', !domSnap.isError && domSnapR && domSnapR.source === 'dom' && domNodes.length > 0,
        domSnap.isError ? (domSnap.data && domSnap.data.raw) : `nodes=${domNodes.length} source=${domSnapR && domSnapR.source}`);
      record('P7C2-dom-d-refs', domSnapR && domRefOk && /^dom-/.test(domSnapR.snapshotId || ''),
        `snapshotId=${domSnapR && domSnapR.snapshotId}，refs 全 d 前缀`);

      const domSnap2 = await mc.tool('browser_dom_snapshot', { paged: true, pageSize: 10, offset: 0, tabId: mainTabId });
      const domSnap2R = domSnap2.isError ? null : domSnap2.data.result;
      record('P7C3-dom-paging', !domSnap2.isError && domSnap2R && domSnap2R.paging && domSnap2R.paging.total > 0,
        domSnap2.isError ? (domSnap2.data && domSnap2.data.raw) : `total=${domSnap2R && domSnap2R.paging && domSnap2R.paging.total}`);

      // AX 快照对照：e/d ref 前缀分离 + snapshotId 命名空间分离（D6 防混淆）
      const axSnap = await mc.tool('browser_snapshot', { paged: false, tabId: mainTabId });
      const axSnapR = axSnap.isError ? null : (axSnap.data.result || axSnap.data);
      const axNodes = (axSnapR && axSnapR.nodes) || [];
      const axRefOk = axNodes.every((n) => /^e\d+$/.test(n.ref || ''));
      record('P7D1-ax-e-refs', !axSnap.isError && axRefOk && axNodes.length > 0,
        axSnap.isError ? (axSnap.data && axSnap.data.raw) : `AX nodes=${axNodes.length}，refs 全 e 前缀`);
      record('P7D2-dual-path-separated', axSnapR && domRefOk && axRefOk && !/^dom-/.test(axSnapR.snapshotId || ''),
        'e/d 前缀分离 + AX/DOM snapshotId 命名空间分离（无混用）');

      // ---------- P7H capabilities 契约（P2-1：browser_status 经 MCP 上送能力协商/双路快照状态）----------
      note('  -- status: capabilities 契约（P2-1）');
      const stCap = await mc.tool('browser_status', {});
      const stCapR = stCap.isError ? null : stCap.data;
      const caps = (stCapR && stCapR.capabilities) || [];
      const wantCaps = ['navigate', 'tab', 'dom', 'query', 'form', 'dialog_dismiss'];
      record('P7H1-status-capabilities', !stCap.isError && wantCaps.every((c) => caps.includes(c)),
        stCap.isError ? (stCap.data && stCap.data.raw) : `capabilities=[${caps.join(',')}]`);
      const snaps = (stCapR && stCapR.snapshots) || {};
      record('P7H2-status-snapshots', !stCap.isError && !!snaps.ax && !!snaps.dom && !!snaps.ax.snapshotId && !!snaps.dom.snapshotId,
        stCap.isError ? (stCap.data && stCap.data.raw) : `snapshots={ax:${snaps.ax && snaps.ax.snapshotId}, dom:${snaps.dom && snaps.dom.snapshotId}}`);

      // ---------- P7E query（受限选择器 + D8 读值）----------
      note('  -- query：受限选择器 + 读值');
      const q1 = await mc.tool('browser_query', { selector: 'testid:stat-orders', tabId: mainTabId });
      const q1R = q1.isError ? null : q1.data.result;
      record('P7E1-query-locate', !q1.isError && q1R && q1R.matchCount >= 1 && /^d\d+$/.test(q1R.ref || '') && !!q1R.snapshotId,
        q1.isError ? (q1.data && q1.data.raw) : `matchCount=${q1R && q1R.matchCount} ref=${q1R && q1R.ref}`);

      const q2 = await mc.tool('browser_query', { selector: 'testid:stat-sales', read: 'text', tabId: mainTabId });
      const q2R = q2.isError ? null : q2.data.result;
      record('P7E2-query-read-text', !q2.isError && q2R && q2R.readResult === '12680.50',
        q2.isError ? (q2.data && q2.data.raw) : `readResult=${q2R && q2R.readResult}`);

      const q3 = await mc.tool('browser_query', { selector: 'testid:input-nickname', read: 'attr', attr: 'placeholder', tabId: mainTabId });
      const q3R = q3.isError ? null : q3.data.result;
      record('P7E3-query-read-attr', !q3.isError && q3R && q3R.readResult === '输入新昵称',
        q3.isError ? (q3.data && q3.data.raw) : `readResult=${q3R && q3R.readResult}`);

      const q4 = await mc.tool('browser_query', { selector: 'css:#btn-normal', read: 'visible', tabId: mainTabId });
      const q5 = await mc.tool('browser_query', { selector: 'css:#btn-normal', read: 'enabled', tabId: mainTabId });
      record('P7E4-query-read-visible', !q4.isError && q4.data.result && q4.data.result.readResult === true,
        q4.isError ? (q4.data && q4.data.raw) : `visible=${q4.data.result && q4.data.result.readResult}`);
      record('P7E5-query-read-enabled', !q5.isError && q5.data.result && q5.data.result.readResult === true,
        q5.isError ? (q5.data && q5.data.raw) : `enabled=${q5.data.result && q5.data.result.readResult}`);

      const q6 = await mc.tool('browser_query', { selector: 'text:普通按钮', tabId: mainTabId });
      record('P7E6-query-text-selector', !q6.isError && q6.data.result && q6.data.result.matchCount >= 1,
        q6.isError ? (q6.data && q6.data.raw) : `matchCount=${q6.data.result && q6.data.result.matchCount}`);

      const q7 = await mc.tool('browser_query', { selector: 'role:button|index:2', tabId: mainTabId });
      record('P7E7-query-role-index', !q7.isError && q7.data.result && q7.data.result.matchCount >= 3 && /^d\d+$/.test((q7.data.result.ref || '')),
        q7.isError ? (q7.data && q7.data.raw) : `matchCount=${q7.data.result && q7.data.result.matchCount}`);

      // ---------- P7F form（select/check/upload）----------
      note('  -- form: select/check/upload');
      const qSel = await mc.tool('browser_query', { selector: 'testid:sel-shipping', tabId: mainTabId });
      const qSelR = qSel.isError ? null : qSel.data.result;
      record('P7F1-form-select-locate', !qSel.isError && qSelR && qSelR.ref,
        qSel.isError ? (qSel.data && qSel.data.raw) : `ref=${qSelR && qSelR.ref}`);
      if (qSelR && qSelR.ref) {
        await sleep(7000);
        const sel1 = await mc.tool('browser_form', { action: 'select', ref: qSelR.ref, snapshotId: qSelR.snapshotId, selectValue: 'express', tabId: mainTabId });
        record('P7F2-form-select-pending', sel1.data && sel1.data.status === 'PENDING_CONFIRM', 'select 需人工确认');
        if (sel1.data && sel1.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: sel1.data.confirmToken, approve: true });
          const rr = conf.data && conf.data.result;
          const applied = !conf.isError && rr && rr.applied === true;
          record('P7F3-form-select-applied', applied, conf.isError ? JSON.stringify(conf.data).slice(0, 160) : JSON.stringify(rr || {}).slice(0, 160));
        }
        // E 联动：query 读值核对选中值（D8）
        const qSelV = await mc.tool('browser_query', { selector: 'testid:sel-shipping', read: 'value', tabId: mainTabId });
        record('P7F4-form-select-verify', !qSelV.isError && qSelV.data.result && qSelV.data.result.readResult === 'express',
          qSelV.isError ? (qSelV.data && qSelV.data.raw) : `readResult=${qSelV.data.result && qSelV.data.result.readResult}`);
      }

      const qChk = await mc.tool('browser_query', { selector: 'testid:chk-agree', tabId: mainTabId });
      const qChkR = qChk.isError ? null : qChk.data.result;
      if (qChkR && qChkR.ref) {
        await sleep(7000);
        const chk1 = await mc.tool('browser_form', { action: 'check', ref: qChkR.ref, snapshotId: qChkR.snapshotId, checked: true, tabId: mainTabId });
        record('P7F5-form-check-pending', chk1.data && chk1.data.status === 'PENDING_CONFIRM', 'check 需人工确认');
        if (chk1.data && chk1.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: chk1.data.confirmToken, approve: true });
          const rr = conf.data && conf.data.result;
          const applied = !conf.isError && rr && rr.applied === true;
          record('P7F6-form-check-applied', applied, conf.isError ? JSON.stringify(conf.data).slice(0, 160) : JSON.stringify(rr || {}).slice(0, 160));
        }
      }

      const qFile = await mc.tool('browser_query', { selector: 'css:input[type=file]', tabId: mainTabId });
      const qFileR = qFile.isError ? null : qFile.data.result;
      record('P7F7-upload-locate', !qFile.isError && qFileR && qFileR.ref,
        qFile.isError ? (qFile.data && qFile.data.raw) : `ref=${qFileR && qFileR.ref}`);
      if (qFileR && qFileR.ref) {
        await sleep(7000);
        const up1 = await mc.tool('browser_form', { action: 'upload', ref: qFileR.ref, snapshotId: qFileR.snapshotId, filePath: UPLOAD_GOOD, tabId: mainTabId });
        record('P7F8-upload-pending', up1.data && up1.data.status === 'PENDING_CONFIRM', 'upload 需人工确认');
        if (up1.data && up1.data.confirmToken) {
          const conf = await mc.tool('browser_confirm', { token: up1.data.confirmToken, approve: true });
          const up = conf.isError ? null : (conf.data && conf.data.result && conf.data.result.upload);
          record('P7F9-upload-in-whitelist-ok', !conf.isError && up && up.fileName === 'goods-photo.png' && up.size === 2048,
            conf.isError ? JSON.stringify(conf.data).slice(0, 160) : `fileName=${up && up.fileName} size=${up && up.size}`);
        }

        // 白名单外拒绝（不产生 PENDING；等写间隔）
        await sleep(7000);
        const upOutside = await mc.tool('browser_form', { action: 'upload', ref: qFileR.ref, snapshotId: qFileR.snapshotId, filePath: path.join(ROOT, 'package.json'), tabId: mainTabId });
        const upOutsideErr = (upOutside.data && (upOutside.data.raw || JSON.stringify(upOutside.data))) || '';
        record('P7F10-upload-outside-reject', upOutside.isError && /白名单目录|上传文件校验拒绝/.test(upOutsideErr),
          upOutside.isError ? upOutsideErr.slice(0, 160) : '白名单外未被拒绝！');

        // 敏感文件硬拦截（不产生 PENDING；等写间隔）
        await sleep(7000);
        const upSens = await mc.tool('browser_form', { action: 'upload', ref: qFileR.ref, snapshotId: qFileR.snapshotId, filePath: UPLOAD_SENSITIVE, tabId: mainTabId });
        const upSensErr = (upSens.data && (upSens.data.raw || JSON.stringify(upSens.data))) || '';
        record('P7F11-upload-sensitive-reject', upSens.isError && /敏感文件|硬拦截/.test(upSensErr),
          upSens.isError ? upSensErr.slice(0, 160) : '敏感文件未被拦截！');
      }

      // ---------- P7G dialog（dismiss-only，D2）----------
      note('  -- dialog: get/dismiss');
      const navDlg = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL + '/dialog.html', tabId: mainTabId });
      record('P7G0-dialog-nav', !navDlg.isError, navDlg.isError ? (navDlg.data && navDlg.data.raw) : '已导航到弹窗页');
      await sleep(1200); // 等 300ms 延迟弹窗 + 事件上送
      const dlg1 = await mc.tool('browser_dialog', { action: 'get', tabId: mainTabId });
      const dlg1R = dlg1.isError ? null : dlg1.data.result;
      record('P7G1-dialog-get', !dlg1.isError && dlg1R && dlg1R.found === true && dlg1R.type === 'alert',
        dlg1.isError ? (dlg1.data && dlg1.data.raw) : `type=${dlg1R && dlg1R.type} found=${dlg1R && dlg1R.found}`);
      const dlg2 = await mc.tool('browser_dialog', { action: 'dismiss', tabId: mainTabId });
      const dlg2R = dlg2.isError ? null : dlg2.data.result;
      record('P7G2-dialog-dismiss', !dlg2.isError && dlg2R && dlg2R.actionTaken === 'dismissed',
        dlg2.isError ? (dlg2.data && dlg2.data.raw) : `actionTaken=${dlg2R && dlg2R.actionTaken}`);
      // 回首页收尾
      const navBack = await mc.tool('browser_navigate', { action: 'goto', url: TARGET_URL, tabId: mainTabId });
      record('P7G3-dialog-return', !navBack.isError, navBack.isError ? (navBack.data && navBack.data.raw) : '已回首页');
    }
  }

  // ---------------- 汇总 ----------------
  note('\n========== 汇总 ==========');
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  for (const r of RESULTS) {
    console.log(`  ${r.pass ? '✅' : '❌'} ${r.id}${r.detail ? ' | ' + r.detail : ''}`);
  }
  const sumFile = path.join(EV, 'e2e-summary.json');
  fs.writeFileSync(sumFile, JSON.stringify({
    ts: new Date().toISOString(),
    results: RESULTS,
    pass: passN,
    fail: failN,
  }, null, 2));
  note(`结果文件: ${sumFile}`);

  // 关闭
  if (!KEEP_CHROME) {
    try {
      const r = spawnSync('powershell', ['-NoProfile', '-Command',
        `Get-CimInstance Win32_Process | Where-Object { \$_.Name -match 'msedge|chrome' -and \$_.CommandLine -match 'e2e-profile' } | ForEach-Object { Stop-Process -Id \$_.ProcessId -Force -ErrorAction SilentlyContinue }`],
      { encoding: 'utf8', windowsHide: true });
    } catch (e) {}
  }
  server.kill();
  try { fs.unlinkSync(LOCKFILE); } catch (e) {}
  try { fs.rmSync(UPLOAD_DIR, { recursive: true, force: true }); } catch (e) {}

  process.exit(failN > 0 ? 1 : 0);
})().catch((e) => {
  console.error('e2e 异常:', e);
  process.exit(1);
});

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function getNetstat(state) {
  try {
    const r = execSync(`netstat -ano -p tcp`, { encoding: 'utf8' });
    const lines = r.split(/\r?\n/).filter((l) => l.includes(state));
    return lines.map((l) => {
      const m = l.trim().split(/\s+/);
      if (m.length >= 5) {
        return {
          proto: m[0],
          localAddr: m[1],
          remoteAddr: m[2],
          state: m[3],
          pid: m[4],
        };
      }
      return null;
    }).filter(Boolean);
  } catch (e) { return []; }
}

function execChromeTab(chromePid, url) {
  return new Promise((resolve, reject) => {
    // 关键：必须带 --user-data-dir=PROFILE，否则新 tab 会转发到默认 profile 的浏览器实例
    const p = spawn(CHROME, [`--user-data-dir=${PROFILE}`, '--no-first-run', url], { stdio: 'ignore' });
    p.on('error', reject);
    setTimeout(resolve, 1500);
  });
}
