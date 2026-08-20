/**
 * MCP server 入口（Node/TS 自研，零外部依赖）。
 * 双面：
 *  - stdio 面：MCP JSON-RPC 2.0（AI/MCP client 连接）
 *  - TCP 面：127.0.0.1 ephemeral + secret 握手（native host 连接）
 * 安全层：白名单预检 / 限频（读≤30 写≤6 每分，写间隔≥5s±30%）/ 写人审 / 高危拦截 / 熔断 / 全程日志
 *
 * 运行：node mcp-server/index.js
 * 环境变量：BOSIMAO_LOCKFILE 覆盖 lockfile 路径；BOSIMAO_DEBUG=1 打印日志
 */
'use strict';

const fs = require('node:fs');
const readline = require('node:readline');
const path = require('node:path');

const { Whitelist, DEFAULT_WHITELIST } = require('../extension/shared/whitelist.js');
const { hitHighRisk } = require('../extension/shared/high-risk-words.js');
const { GATE_CONFIG } = require('../extension/shared/tools-gate.js');
const uploadWhitelist = require('../extension/shared/upload-whitelist.js');
const sandboxGate = require('../extension/shared/sandbox-gate.js');
const { CIRCUIT } = require('../extension/shared/constants.js');
const { RateLimiter } = require('./rate-limit.js');
const { ConfirmGate } = require('./confirm-gate.js');
const { Bridge } = require('./server.js');
const lockfileMod = require('./lockfile.js');
const logger = require('./log.js');
const sessionMod = require('./session.js');
const { ModifyBackup } = require('./backup.js');

const SERVER_INFO = { name: 'bosimao-bridge-mcp', version: '0.1.0' };
const PROTOCOL_VERSION = '2025-06-18';

// ---------- 安全层 ----------
const whitelist = new Whitelist(process.env.BOSIMAO_WHITELIST
  ? process.env.BOSIMAO_WHITELIST.split(',')
  : DEFAULT_WHITELIST);
const rateLimiter = new RateLimiter();
const confirmGate = new ConfirmGate();

// E5.3 N4：上传白名单目录在 MCP 侧定义（Node 可 stat/realpath），经 bridge_set_upload_dir 下发扩展
let uploadDirReal = null; // BOSIMAO_UPLOAD_DIR 归一化结果（realpath+小写）
if (process.env.BOSIMAO_UPLOAD_DIR) {
  uploadDirReal = uploadWhitelist.normalizeDir(process.env.BOSIMAO_UPLOAD_DIR);
  if (!uploadDirReal) {
    logger.log({ op: 'upload_dir_invalid', dir: process.env.BOSIMAO_UPLOAD_DIR });
    process.stderr.write(`[bosimao-mcp] 警告: BOSIMAO_UPLOAD_DIR 无效（${process.env.BOSIMAO_UPLOAD_DIR}），上传将不可用\n`);
  }
}

// E5.4：deny-write 规则表（sandbox-rules.json + N4 环境变量 BOSIMAO_SANDBOX_USER_RULES 注入）。
// 启动时展开（Node 侧 process.env + realpath 归一）；展开后的规则表经 bridge_set_sandbox_rules 下发扩展 SW（SW 只做前缀比对）。
let sandboxRulesRaw = null;
let sandboxRulesExpanded = { fileRules: [], noAccessRules: [] };
try {
  sandboxRulesRaw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'shared', 'sandbox-rules.json'), 'utf8'));
} catch (e) {
  logger.log({ op: 'sandbox_rules_load_failed', error: e.message });
  process.stderr.write(`[bosimao-mcp] 警告: sandbox-rules.json 加载失败，deny-write 规则不可用\n`);
}
if (sandboxRulesRaw) {
  sandboxRulesExpanded = sandboxGate.expandRules(sandboxRulesRaw, process.env);
  logger.log({
    op: 'sandbox_rules_ready',
    version: sandboxRulesRaw.version,
    fileRules: sandboxRulesExpanded.fileRules.length,
    noAccessRules: sandboxRulesExpanded.noAccessRules.length,
  });
}

// E5.4：会话权限（permission.json 每会话生成）+ 修改备份（MCP server 宿主，N1）
let session = null;   // { sessionId, permission, file }
let backup = null;    // ModifyBackup 实例
{
  session = sessionMod.createSession({
    uploadDirs: uploadDirReal ? [uploadDirReal] : [],
    sandboxRulesVersion: sandboxRulesRaw ? sandboxRulesRaw.version : 1,
    maxBytes: sandboxRulesRaw ? sandboxRulesRaw.modify_backup_max_size : 104857600,
  });
  backup = new ModifyBackup(session.permission.backup.dir, session.permission.backup.maxBytes);
  logger.log({ op: 'session_created', sessionId: session.sessionId, permission: session.file, backupDir: backup.dir });
}

let circuit = null; // { reason, ts } | null

function assertNotTripped() {
  if (!circuit) return;
  const age = Date.now() - circuit.ts;
  if (age < CIRCUIT.COOLDOWN_MS) {
    throw new Error(`熔断已触发（${circuit.reason}），已停止所有自动操作，请人工接管后复位（browser_status 查看 / 冷却 ${Math.ceil((CIRCUIT.COOLDOWN_MS - age) / 1000)}s 自动复位）。`);
  }
  circuit = null; // 冷却期后自动复位
  logger.log({ op: 'circuit_auto_reset', reason: 'cooldown elapsed' });
}

// ---------- 桥接层 ----------
const bridge = new Bridge({
  log: (ev) => logger.log(ev),
  lockfile: lockfileMod,
  secretManager: { verify: (s) => s === lockfileMod.secret() },
  onEvent: (name, data) => {
    if (name === 'circuit_tripped') {
      circuit = { reason: data.reason || '扩展侧熔断', ts: Date.now() };
      logger.log({ op: 'circuit_remote', reason: data.reason });
    } else if (name === 'log') {
      logger.log({ src: 'extension', ...data });
    } else if (name === 'dialog_opened') {
      logger.log({ op: 'dialog_opened', tabId: data.tabId, type: data.type, messageMasked: data.messageMasked });
    } else {
      logger.log({ op: 'event', event: name, data });
    }
  },
});

// 调整 lockfile.secret 读取：writeLockfile 返回 secret，存内存
let SECRET = null;
lockfileMod.secret = function () { return SECRET; };

// ---------- 工具分发（E5.3：GATE_CONFIG 数据驱动路由，替代硬编码 READ/WRITE Set）----------
function gateWhitelist(url) {
  if (!url) return;
  if (!whitelist.isAllowed(url)) {
    throw new Error(`站点不在白名单内: ${url}`);
  }
}

/** 按 GATE_CONFIG.whitelistFields 检查 params 中存在的字段 */
function gateWhitelistParams(cfg, params) {
  for (const f of cfg.whitelistFields || []) {
    const v = params[f];
    if (v != null && v !== '') gateWhitelist(v);
  }
}

/** 按 GATE_CONFIG.highRiskFields 检查 params 中存在的字段（N2：url/selectValue/filePath/message/selector 显式声明） */
function gateHighRiskFields(cfg, params) {
  for (const f of cfg.highRiskFields || []) {
    const v = params[f];
    if (v != null && v !== '') {
      const hit = hitHighRisk(v);
      if (hit) throw new Error(`高危写操作已硬拦截（字段 ${f} 命中「${hit}」），不允许自动执行。`);
    }
  }
}

/** 需要先解析目标 tab url 的工（MCP 侧 url 回填，站点键=解析出的 origin） */
function needsTabResolve(method, params, cfg) {
  if (method === 'browser_navigate') return !params.url; // back/forward/reload：白名单以当前 tab url 过
  if (method === 'browser_tab') {
    return params.action === 'get' || params.action === 'close' || params.action === 'selected';
  }
  // dom_snapshot/query/form/dialog：tabUrl 语义 + 站点限频桶
  return method === 'browser_dom_snapshot' || method === 'browser_query' ||
    method === 'browser_form' || method === 'browser_dialog';
}

/** 限频桶（§2.1：browser_tab 按动作分桶——new/close 写桶，get/selected/list 读桶） */
function rateKindOf(method, params, cfg) {
  if (method === 'browser_tab') {
    return (params.action === 'new' || params.action === 'close') ? 'write' : 'read';
  }
  return cfg.rateKind;
}

/** upload 路径沙箱链（§2）：T1-T8（upload-whitelist）→ no_access（sandbox-gate）→ 白名单/人审分流。
 *  位置在写人审之前——白名单外拒绝不产生 PENDING（SR-17 断言依赖此序）。
 *  no_access 优先于敏感词表判定（单一判断点，方案 §1.6）。 */
function validateUploadPath(params) {
  const filePath = params.filePath;
  if (!filePath) throw new Error('upload 需要 filePath');
  if (!uploadDirReal) throw new Error('未配置上传目录（BOSIMAO_UPLOAD_DIR），上传不可用。');
  // 第 1 步：T1-T8 完整链（normalize→拒 UNC/短名→realpath→前缀→stat≤50MB + 敏感词软禁）
  const r = uploadWhitelist.checkFile(filePath, uploadDirReal);
  if (!r.ok) throw new Error(`上传文件校验拒绝：${r.reason}`);
  // 第 2 步：deny-write 四步链（no_access 硬拒 → 白名单命中 auto_grant → 白名单外 needs_confirm）
  const j = sandboxGate.judgeWritePath(r.path, { rules: sandboxRulesExpanded, mode: 'node' });
  if (!j.ok && j.code !== 'needs_confirm') {
    throw new Error(`沙箱路径校验拒绝：${j.reason}`);
  }
  // D2 审计断言：白名单命中 = auto_grant 放行（免 deny-write 路径人审；五门链写人审照旧）
  if (j.ok && j.code === 'auto_grant') {
    logger.log({ op: 'sandbox_auto_grant', path: r.path, rule: j.rule && j.rule.path, source: j.rule && j.rule.source });
  }
  // 内部透传扩展侧二次校验信息（N4：realpath 结果 + stat + 沙箱判定）
  params.filePath = r.path;
  params._uploadStat = { ok: true, size: r.size, sandbox: j.code };
  return r;
}

/**
 * file_restore 本地执行（E5.4 D4/N2：MCP server 是备份宿主——Node 有 fs，扩展 SW 无 fs，不走扩展）。
 * opts.confirmed：browser_confirm 批准后 = true（允许跨会话恢复，人审已过）。
 * 五门链在 handleCallTool 统一走（GATE_CONFIG file_restore 条目），本函数只做恢复执行 + 沙箱复核。
 */
function doFileRestore(params, opts) {
  opts = opts || {};
  const p = params.path;
  if (!p || typeof p !== 'string' || !p.trim()) throw new Error('file_restore 需要 path');
  // 沙箱复核：no_access / 敏感词硬拒（防恢复凭据文件）；白名单外（needs_confirm）允许"原位置恢复"（restore 内 meta.sourcePath 一致性兜底）。
  // 用字符串链（mode:'sw'）：恢复目标可能已被删除（正是恢复场景），realpath 存在性校验不适用；前缀比对语义与 Node 链一致。
  const j = sandboxGate.judgeWritePath(p, { rules: sandboxRulesExpanded, mode: 'sw' });
  if (!j.ok && j.code !== 'needs_confirm') {
    throw new Error(`沙箱路径校验拒绝：${j.reason}`);
  }
  const backups = backup.listBackups(p);
  if (!backups.length) throw new Error('该路径无可用备份');
  const wantVersion = params.version || backups[backups.length - 1].version;
  const b = backups.find((x) => x.version === wantVersion);
  if (!b) throw new Error(`版本 v${wantVersion} 不存在（可用 ${backups.map((x) => 'v' + x.version).join('/')}）`);
  const r = backup.restore({
    backupId: b.backupId,
    targetPath: p,
    sessionId: params.sessionId || session.sessionId,
    allowCrossSession: opts.confirmed === true,
  });
  if (!r.ok) {
    if (r.code === 'needs_confirm') {
      // 跨会话强制人审（confirm-gate 复用：返回 PENDING_CONFIRM，人工批准后重放）
      logger.log({ op: 'file_restore_cross_session', path: p, version: b.version });
      return confirmGate.require('file_restore', params, 'file');
    }
    throw new Error(`恢复失败：${r.reason}`);
  }
  // 恢复后 hash 相等断言（状态机 ④：备份内容 hash 与 meta 记录一致）
  const hashOk = r.hash === b.contentHash;
  if (!hashOk) throw new Error('恢复校验失败：恢复后 hash 与备份记录不一致');
  logger.log({ op: 'file_restore', result: 'ok', path: p, version: b.version, hashOk: true });
  return { ok: true, restored: { path: p, version: b.version, hash: r.hash, backupId: b.backupId, sessionId: b.sessionId } };
}

async function executeRemote(method, params) {
  return bridge.request(method, params);
}

async function handleCallTool(method, params) {
  params = params || {};

  // 熔断检查（browser_status / bridge_* 除外）
  if (method !== 'browser_status' && !method.startsWith('bridge_')) {
    assertNotTripped();
  }

  if (method === 'browser_confirm') {
    // 人工确认门
    const token = params.token;
    const approve = params.approve === true;
    const r = confirmGate.resolve(token, approve);
    logger.log({ op: 'confirm', token: token ? token.slice(0, 8) + '…' : null, approve, result: r.ok ? 'approved' : 'rejected', reason: r.error });
    if (!r.ok) {
      throw new Error(r.error || '确认失败');
    }
    if (!r.approved) {
      return { ok: false, message: '人工拒绝了该写操作' };
    }
    // 批准后执行原写操作（门禁在首次调用已过；此处按工具配置复核）
    const entry = r.entry;
    const cfg = GATE_CONFIG[entry.method];
    if (!cfg) throw new Error(`未知工具: ${entry.method}`);
    // file_restore 是文件工具（无 URL 语义，whitelistFields:[]）——不查站点白名单；其余写工具按 entry.url 复核
    if (entry.method !== 'file_restore' && entry.url) gateWhitelist(entry.url);
    gateHighRiskFields(cfg, entry.params);
    // D4：tab.close 的 url 由解析回填，高危词同样查 url（§2.3 步骤 3）
    if (entry.method === 'browser_tab' && entry.url) {
      const hit = hitHighRisk(entry.url);
      if (hit) throw new Error(`高危写操作已硬拦截（字段 url 命中「${hit}」），不允许自动执行。`);
    }
    logger.log({ op: 'write_execute', method: entry.method, site: entry.url });
    // file_restore：备份宿主 = MCP server（Node 有 fs），人审批准后本地执行（不走扩展）
    if (entry.method === 'file_restore') {
      const res = doFileRestore(entry.params, { confirmed: true });
      return { ok: true, confirmed: true, result: res };
    }
    const res = await executeRemote(entry.method, entry.params);
    return { ok: true, confirmed: true, result: res };
  }

  if (method === 'browser_status') {
    const base = {
      ok: true,
      connected: bridge.connectedCount(),
      circuit: circuit ? { reason: circuit.reason, ageMs: Date.now() - circuit.ts } : null,
      whitelist: whitelist.patternsRaw,
      rateLimit: rateLimiter.stats(),
    };
    // E5.3 P2-1：capabilities/snapshots 契约——合并扩展侧 doStatus 结果（能力协商上送 MCP 客户端）。
    // 扩展未连接时保底返回（capabilities 缺省空数组，与 schema 声明保持一致）。
    if (bridge.connectedCount() > 0) {
      try {
        const ext = await executeRemote('browser_status', {});
        base.capabilities = ext.capabilities || [];
        base.snapshots = ext.snapshots || null;
      } catch (e) {
        logger.log({ op: 'status_ext_error', error: e.message });
      }
    }
    if (!base.capabilities) base.capabilities = [];
    return base;
  }

  if (method === 'bridge_set_whitelist') {
    const patterns = params.patterns;
    if (!Array.isArray(patterns) || !patterns.length) throw new Error('patterns 不能为空');
    whitelist.set(patterns);
    logger.log({ op: 'set_whitelist', patterns });
    await executeRemote('bridge_set_whitelist', { patterns });
    return { ok: true, whitelist: whitelist.patternsRaw };
  }

  if (method === 'bridge_reset_circuit') {
    circuit = null;
    logger.log({ op: 'reset_circuit' });
    await executeRemote('bridge_reset_circuit', {});
    return { ok: true, reset: true };
  }

  const cfg = GATE_CONFIG[method];
  if (!cfg) {
    throw new Error(`未知工具: ${method}`);
  }

  // D4/D3：MCP 侧 url 回填（back/forward/tab get/close/dom/query/form/dialog 先解析目标 tab url）
  let resolvedUrl = null;
  if (needsTabResolve(method, params, cfg)) {
    const r = await executeRemote('bridge_resolve_tab', { tabId: params.tabId });
    resolvedUrl = (r && r.url) || '';
  }
  const site = params.url || params.site || resolvedUrl || 'unknown';

  // 白名单（GATE_CONFIG.whitelistFields + 解析出的 tab url；
  // dialog 无 url 语义（§2.1 白名单 —），只用于限频站点桶，不过白名单）
  gateWhitelistParams(cfg, params);
  if (resolvedUrl && cfg.whitelistFields && cfg.whitelistFields.length) gateWhitelist(resolvedUrl);

  // 限频（读桶/写桶按工具配置，tab 按动作分桶）
  const kind = rateKindOf(method, params, cfg);
  const rl = rateLimiter.check(kind, site);
  if (!rl.ok) {
    logger.log({ op: 'rate_blocked', method, kind, site, waitMs: rl.waitMs, reason: rl.reason });
    const why = rl.reason ? `（${rl.reason}）` : (kind === 'read' ? '（读频率超限 ≤30/分）' : '');
    throw new Error(`频率上限拦截${why}。建议等待 ${rl.waitMs}ms 后重试。`);
  }

  // 高危拦截（GATE_CONFIG.highRiskFields 字段级；扩展侧二次拦截）
  gateHighRiskFields(cfg, params);
  // D4：tab.close 的 url 高危词必查（§2.3 步骤 3）
  if (method === 'browser_tab' && params.action === 'close' && resolvedUrl) {
    const hit = hitHighRisk(resolvedUrl);
    if (hit) throw new Error(`高危写操作已硬拦截（字段 url 命中「${hit}」），不允许自动执行。`);
  }

  // upload 路径白名单（表单专属校验，先于人审——白名单外拒绝不产生 PENDING）
  if (method === 'browser_form' && params.action === 'upload') {
    validateUploadPath(params);
    // N4：确保扩展侧白名单目录 + deny-write 规则表已下发（启动时可能未连接，此处兜底；幂等）
    if (uploadDirReal) {
      await executeRemote('bridge_set_upload_dir', { dirs: [uploadDirReal] }).catch(() => {});
    }
    await executeRemote('bridge_set_sandbox_rules', { rules: sandboxRulesExpanded }).catch(() => {});
  }

  // 写人审（GATE_CONFIG.confirm；tab 例外：D4 裁决 close 才人审、new 不人审）
  const needConfirm = kind === 'write' && (cfg.confirm === true || (cfg.confirm === 'close' && params.action === 'close'));
  if (needConfirm) {
    const pending = confirmGate.require(method, params, site);
    logger.log({ op: 'write_pending_confirm', method, site, token: pending.confirmToken.slice(0, 8) + '…' });
    return pending;
  }

  // 读/导航/新建直接执行
  logger.log({ op: 'read_execute', method, site });
  const res = await executeRemote(method, params);
  return { ok: true, result: res };
}

// ---------- MCP stdio JSON-RPC ----------
function loadTools() {
  const schema = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'shared', 'tools-schema.json'), 'utf8'));
  return Object.entries(schema.tools).map(([name, t]) => ({
    name,
    description: t.description,
    inputSchema: t.inputSchema,
  }));
}
const TOOLS = loadTools();

function mcpResult(text, isError) {
  return {
    content: [{ type: 'text', text }],
    isError: !!isError,
  };
}

function send(msg) {
  process.stdout.write(JSON.stringify(msg) + '\n');
}

const rl = readline.createInterface({ input: process.stdin, crlfDelay: Infinity });
rl.on('line', (line) => {
  let msg;
  try { msg = JSON.parse(line); } catch (e) { return; }
  const { id, method, params } = msg;

  if (!id) { // notification
    return;
  }
  if (method === 'initialize') {
    send({
      jsonrpc: '2.0',
      id,
      result: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: { tools: { listChanged: false } },
        serverInfo: SERVER_INFO,
      },
    });
    return;
  }
  if (method === 'ping') {
    send({ jsonrpc: '2.0', id, result: {} });
    return;
  }
  if (method === 'tools/list') {
    send({ jsonrpc: '2.0', id, result: { tools: TOOLS } });
    return;
  }
  if (method === 'tools/call') {
    const { name, arguments: args } = params || {};
    handleCallTool(name, args || {})
      .then((r) => {
        send({ jsonrpc: '2.0', id, result: mcpResult(JSON.stringify(r), false) });
      })
      .catch((e) => {
        logger.log({ op: 'tool_error', method: name, error: e.message });
        send({ jsonrpc: '2.0', id, result: mcpResult(e.message, true) });
      });
    return;
  }
  if (method === 'notifications/initialized' || method.startsWith('notifications/')) {
    return;
  }
  // 未知方法
  send({ jsonrpc: '2.0', id, error: { code: -32601, message: 'method not found' } });
});

// ---------- 启动 ----------
(async () => {
  try {
    const port = await bridge.start();
    const lock = lockfileMod.writeLockfile(port);
    SECRET = lock.secret;
    // N4：上传白名单目录 + deny-write 规则表下发扩展（首次连接可能未就绪，失败静默——upload 时还会再推）
    if (uploadDirReal) {
      executeRemote('bridge_set_upload_dir', { dirs: [uploadDirReal] }).catch(() => {});
    }
    executeRemote('bridge_set_sandbox_rules', { rules: sandboxRulesExpanded }).catch(() => {});
    logger.log({ op: 'mcp_start', port, lockfile: lock.path, whitelist: whitelist.patternsRaw, uploadDir: uploadDirReal });
    process.stderr.write(`[bosimao-mcp] listening 127.0.0.1:${port} lockfile=${lock.path}\n`);
  } catch (e) {
    logger.log({ op: 'mcp_fatal', error: e.message });
    process.stderr.write('[bosimao-mcp] 启动失败: ' + e.message + '\n');
    process.exit(1);
  }
})();

process.on('SIGINT', () => { lockfileMod.clearLockfile(); process.exit(0); });
process.on('SIGTERM', () => { lockfileMod.clearLockfile(); process.exit(0); });
