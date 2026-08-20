/**
 * 波斯猫 E5 Chrome 桥接 · MV3 service worker（background）
 * 职责：
 *  - native messaging 连接（host 负责握手，本侧收到 ready 后视为链路通）
 *  - chrome.debugger per-tab 管理（attach / detach / CDP 命令）
 *  - 工具实现：snapshot / screenshot / click / fill / list_tabs / status
 *  - 安全：站点白名单 gate + 风控熔断 + 高危写拦截 + 日志遮罩
 * 加载 shared 模块（UMD）：importScripts 到 globalThis.BosimaoShared
 */
importScripts(
  '/shared/constants.js',
  '/shared/whitelist.js',
  '/shared/high-risk-words.js',
  '/shared/mask.js',
  '/shared/tools-gate.js',
  '/shared/upload-whitelist.js',
  '/shared/sandbox-gate.js',
  '/shared/dom-snapshot.js',
  '/shared/form-actions.js'
);

const C = globalThis.BosimaoShared.constants;
const { Whitelist } = globalThis.BosimaoShared.whitelist;
const { hitHighRisk } = globalThis.BosimaoShared.highRisk;
const { maskObject, maskText } = globalThis.BosimaoShared.mask;
const domSnapshot = globalThis.BosimaoShared.domSnapshot;
const formActions = globalThis.BosimaoShared.formActions;
const uploadWhitelist = globalThis.BosimaoShared.uploadWhitelist;
const sandboxGate = globalThis.BosimaoShared.sandboxGate;

const whitelist = new Whitelist(); // 初始默认清单，可经 MCP 配置替换

// ---------------- 状态 ----------------
let port = null;                       // native messaging port
let hostReady = false;                 // host 握手完成后置 true
const tabSessions = new Map();         // tabId → { attached, protocol }
const snapshotCache = new Map();       // snapshotId → { tabId, url, nodes, refs, source }
let circuitOpen = null;                // { reason, ts, tabId } | null
let operationLog = [];                 // 操作日志（随事件上送 MCP server 落盘）
let stateRestored = false;             // SW 启动时是否已完成状态恢复
let uploadDirs = [];                   // 上传白名单目录（MCP 经 bridge_set_upload_dir 下发，realpath+小写）
let sandboxRules = { fileRules: [], noAccessRules: [] }; // deny-write 规则表（MCP 经 bridge_set_sandbox_rules 下发已展开表，SW 只做前缀比对）
const dialogState = new Map();         // tabId → { type, messageMasked, ts }（JS 对话框状态，15s 自动 dismiss 兜底）

// ---------------- SW 持久化（E5.2 D4/D5/D10：chrome.storage.session）----------------
// 状态全部落 chrome.storage.session：SW 回收/扩展 reload 后不丢（浏览器关闭才清空）。
// 配额 QUOTA_BYTES ≈ 10MB，snapshotCache 上限 8MB / 60 份（先到先淘汰 LRU），
// operationLog 500 条 ≈150KB，tabSessions 忽略 → 峰值 ~8.2MB < 10MB。
const PERSIST_KEYS = ['tabSessions', 'snapshotCache', 'operationLog', 'circuitOpen', 'uploadDirs', 'sandboxRules'];
const SNAPSHOT_CACHE_LIMIT = 60;                 // D4：快照份数上限
const SNAPSHOT_CACHE_MAX_BYTES = 8 * 1024 * 1024; // D4：快照估算字节上限
const snapshotBytes = new Map();       // snapshotId → 估算字节（LRU 淘汰用）
let snapshotBytesTotal = 0;            // snapshotCache 估算字节合计

function utf8Bytes(str) {
  return new TextEncoder().encode(str).length;
}

/** 快照条目估算字节（只计主载荷：nodes/url/total；refs 仅后端映射，不占配额大头） */
function sizeOfSnapshot(entry) {
  try {
    return utf8Bytes(JSON.stringify({ tabId: entry.tabId, url: entry.url, nodes: entry.nodes || [], total: entry.total }));
  } catch { return 0; }
}

function tabSessionsToPlain() {
  const o = {};
  for (const [k, v] of tabSessions) o[String(k)] = v;
  return o;
}

function snapshotCacheToPlain() {
  const o = {};
  for (const [k, v] of snapshotCache) {
    o[k] = { ...v, refs: v.refs instanceof Map ? Object.fromEntries(v.refs) : v.refs };
  }
  return o;
}

function restoreTabSessions(plain) {
  if (!plain) return;
  for (const [k, v] of Object.entries(plain)) {
    // chrome.debugger attach 不跨 SW 生命周期：恢复后一律 attached=false，
    // 确保 ensureDebugger 在 SW 重启后重新 attach（否则 sendCommand 会因未 attach 失败）
    tabSessions.set(Number(k), { ...v, attached: false });
  }
}

function restoreSnapshotCache(plain) {
  if (!plain) return;
  snapshotBytesTotal = 0;
  snapshotBytes.clear();
  for (const [k, v] of Object.entries(plain)) {
    const entry = {
      ...v,
      refs: v.refs && typeof v.refs === 'object' ? new Map(Object.entries(v.refs)) : (v.refs || new Map()),
    };
    snapshotCache.set(k, entry);
    const b = sizeOfSnapshot(entry);
    snapshotBytes.set(k, b);
    snapshotBytesTotal += b;
  }
  enforceSnapshotCache();
}

/** D4：snapshotCache 上限 8MB / 60 份，先到先淘汰最旧（Map 插入序） */
function enforceSnapshotCache() {
  while ((snapshotCache.size > SNAPSHOT_CACHE_LIMIT || snapshotBytesTotal > SNAPSHOT_CACHE_MAX_BYTES) && snapshotCache.size > 0) {
    const oldest = snapshotCache.keys().next().value;
    snapshotBytesTotal -= snapshotBytes.get(oldest) || 0;
    snapshotBytes.delete(oldest);
    snapshotCache.delete(oldest);
  }
}

/** 快照入缓存 + 持久化（配额失败时淘汰最旧重试，仍失败只记日志——快照可重拍） */
function cacheSnapshot(snapshotId, entry) {
  snapshotCache.set(snapshotId, entry);
  const b = sizeOfSnapshot(entry);
  snapshotBytes.set(snapshotId, b);
  snapshotBytesTotal += b;
  enforceSnapshotCache();
  persistState({ snapshotCache: true });
}

/** 持久化指定状态组到 chrome.storage.session（写失败降级：snapshotCache 淘汰最旧重试） */
async function persistState(parts) {
  const payload = {};
  if (parts.tabSessions) payload.tabSessions = tabSessionsToPlain();
  if (parts.snapshotCache) payload.snapshotCache = snapshotCacheToPlain();
  if (parts.operationLog) payload.operationLog = operationLog;
  if (parts.circuitOpen) payload.circuitOpen = circuitOpen;
  if (parts.uploadDirs) payload.uploadDirs = uploadDirs;
  if (parts.sandboxRules) payload.sandboxRules = sandboxRules;
  try {
    await chrome.storage.session.set(payload);
  } catch (e) {
    if (parts.snapshotCache && snapshotCache.size > 0) {
      const oldest = snapshotCache.keys().next().value;
      snapshotBytesTotal -= snapshotBytes.get(oldest) || 0;
      snapshotBytes.delete(oldest);
      snapshotCache.delete(oldest);
      try {
        await chrome.storage.session.set({ ...payload, snapshotCache: snapshotCacheToPlain() });
        console.warn('[bosimao-bridge] 快照缓存写入配额失败，已淘汰最旧快照后重试');
        return;
      } catch (e2) {
        console.error('[bosimao-bridge] 快照缓存持久化失败（淘汰重试后仍失败）:', e2.message);
        return;
      }
    }
    console.error('[bosimao-bridge] 状态持久化失败:', e.message);
  }
}

/** D5：circuitOpen MUST 持久化。熔断置位/复位同步触发（不等异步，写失败单列日志） */
function persistCircuit() {
  chrome.storage.session.set({ circuitOpen }).catch((e) => {
    console.error('[bosimao-bridge] circuitOpen 持久化失败（风控态可能被 SW 回收绕过）:', e.message);
  });
}

/** SW 启动恢复：从 storage.session 读回四组状态；恢复完成前不 connectHost（工具请求不会到达） */
async function restoreState() {
  try {
    const s = await chrome.storage.session.get(PERSIST_KEYS);
    restoreTabSessions(s.tabSessions);
    restoreSnapshotCache(s.snapshotCache);
    if (Array.isArray(s.operationLog)) operationLog = s.operationLog;
    if (s.circuitOpen) {
      circuitOpen = s.circuitOpen; // D5：恢复熔断态，冷却判断由 assertNotTripped 统一处理
      console.warn('[bosimao-bridge] 已恢复熔断态（SW 重启前未复位）:', circuitOpen.reason);
    }
    if (Array.isArray(s.uploadDirs)) uploadDirs = s.uploadDirs;
    if (s.sandboxRules && Array.isArray(s.sandboxRules.fileRules) && Array.isArray(s.sandboxRules.noAccessRules)) {
      sandboxRules = s.sandboxRules;
    }
    console.log('[bosimao-bridge] 状态恢复完成',
      JSON.stringify({ sessions: tabSessions.size, snapshots: snapshotCache.size, logs: operationLog.length, circuit: !!circuitOpen, uploadDirs: uploadDirs.length, sandboxRules: sandboxRules.fileRules.length }));
  } catch (e) {
    console.error('[bosimao-bridge] 状态恢复失败（按空态继续）:', e.message);
  } finally {
    stateRestored = true;
  }
}

const INTERACTIVE_ROLES = new Set([
  'button', 'link', 'textbox', 'checkbox', 'combobox', 'menuitem', 'tab',
  'radio', 'slider', 'spinbutton', 'treeitem', 'searchbox', 'listbox',
  'option', 'switch',
]);
const TEXT_ROLES = new Set(['text', 'statictext', 'StaticText', 'paragraph']);

// ---------------- 日志 ----------------
function log(ev) {
  const entry = {
    ts: new Date().toISOString(),
    op: ev.op || 'sys',
    ref: ev.ref || null,
    site: ev.site || null,
    result: ev.result || 'ok',
    detail: ev.detail || null,
  };
  operationLog.push(entry);
  if (operationLog.length > 500) operationLog.shift();
  // D10：operationLog 迁移 storage.session（防 SW 回收丢操作审计；500 条上限不变）
  persistState({ operationLog: true });
  console.log('[bosimao-bridge]', JSON.stringify(maskObject(entry)));
  // 上送 MCP server 落盘（若链路通）
  sendToServer({ type: 'event', name: 'log', data: maskObject(entry) });
}

function sendToServer(msg) {
  if (port && hostReady) {
    try { port.postMessage(msg); } catch (e) { /* port 关闭忽略 */ }
  }
}

// ---------------- native messaging ----------------
function connectHost() {
  try {
    port = chrome.runtime.connectNative(C.HOST_NAME);
  } catch (e) {
    console.error('connectNative 失败:', e);
    return;
  }
  port.onMessage.addListener((msg) => {
    if (!msg || typeof msg !== 'object') return;
    if (msg.type === 'ready') {
      // P1-1（E5.2 验收）：ready 帧协议版本校验——protocol 必须匹配扩展↔host
      // 协议版本（extension/shared/protocol.js EXTENSION_HOST_PROTOCOL_VERSION）。
      // 不符 → 不置 hostReady、记日志报错、不处理后续（防御伪造/版本漂移 host）。
      if (msg.protocol !== C.EXTENSION_HOST_PROTOCOL_VERSION) {
        console.error(`[bosimao-bridge] 协议版本不匹配：host ready 帧 protocol=${msg.protocol}，期望=${C.EXTENSION_HOST_PROTOCOL_VERSION}`);
        log({ op: 'host_ready_rejected', result: 'error', detail: { got: msg.protocol, want: C.EXTENSION_HOST_PROTOCOL_VERSION } });
        return;
      }
      hostReady = true;
      log({ op: 'host_ready', detail: { protocol: msg.protocol } });
    } else if (msg.type === 'request') {
      handleRequest(msg).catch((err) => {
        sendToServer({ type: 'response', id: msg.id, ok: false, error: { message: err.message } });
      });
    } else if (msg.type === 'ping') {
      port.postMessage({ type: 'pong' });
    }
  });
  port.onDisconnect.addListener(() => {
    const err = chrome.runtime.lastError ? chrome.runtime.lastError.message : 'host disconnected';
    console.warn('native host 断开:', err);
    hostReady = false;
    port = null;
    // 自动重连（MV3 SW 存活期间）
    setTimeout(() => { if (!port) connectHost(); }, 2000);
  });
}

// ---------------- CDP 封装 ----------------
function attach(tabId) {
  return new Promise((resolve, reject) => {
    chrome.debugger.attach({ tabId }, '1.3', () => {
      if (chrome.runtime.lastError) {
        const m = chrome.runtime.lastError.message || '';
        if (/already attached/i.test(m)) return resolve(false);
        return reject(new Error(m));
      }
      resolve(true);
    });
  });
}

function detach(tabId) {
  return new Promise((resolve) => {
    if (!tabSessions.has(tabId)) return resolve();
    chrome.debugger.detach({ tabId }, () => {
      if (chrome.runtime.lastError) { /* 忽略已 detach */ }
      tabSessions.delete(tabId);
      persistState({ tabSessions: true });
      resolve();
    });
  });
}

function sendCommand(tabId, method, params) {
  return new Promise((resolve, reject) => {
    chrome.debugger.sendCommand({ tabId }, method, params || {}, (result) => {
      if (chrome.runtime.lastError) return reject(new Error(chrome.runtime.lastError.message));
      resolve(result);
    });
  });
}

async function ensureDebugger(tabId) {
  const s = tabSessions.get(tabId);
  if (s && s.attached) return true;
  await attach(tabId);
  tabSessions.set(tabId, { attached: true, protocol: '1.3' });
  persistState({ tabSessions: true });
  // 启用 Page/DOM 域（Page.loadEventFired / javascriptDialogOpening 需 Page.enable；performSearch 需 DOM.enable）
  try {
    await sendCommand(tabId, 'Page.enable', {});
    await sendCommand(tabId, 'DOM.enable', {});
  } catch (e) { /* 忽略：事件域启用失败只影响 loadState/dialog/ref 映射精度，不影响命令 */ }
  return true;
}

chrome.debugger.onDetach.addListener((source, reason) => {
  tabSessions.delete(source.tabId);
  persistState({ tabSessions: true });
  log({ op: 'debugger_detached', ref: String(source.tabId), detail: { reason } });
});

// ---------------- JS 对话框（D2：dismiss-only 提前，E5.3）----------------
// Page.javascriptDialogOpening → 高危词命中即熔断（§2.5，命中=流程进入高危区需人工接管）；
// 未命中 → 记录 + 上送事件 + 15s 未处理自动 dismiss 兜底（防无限挂起）。
chrome.debugger.onEvent.addListener((source, method, params) => {
  if (method === 'Page.javascriptDialogOpening' && source && source.tabId != null) {
    onDialogOpened(source.tabId, params || {}).catch((e) => {
      console.error('[bosimao-bridge] dialog 处理异常:', e.message);
    });
  }
});

async function onDialogOpened(tabId, params) {
  const msg = params.message || '';
  const masked = maskText(msg).slice(0, 200);
  // D2：message 高危词必查，命中 → 熔断（而非静默 dismiss）——"确认删除/退款"类弹窗需人工接管
  const hit = hitHighRisk(msg);
  if (hit) {
    let tab = null;
    try { tab = await chrome.tabs.get(tabId); } catch (e) { /* tab 已关 */ }
    if (tab) {
      await tripCircuit(tab, `弹窗内容命中高危词: ${hit}`);
    }
    await dismissDialog(tabId);
    dialogState.delete(tabId);
    log({ op: 'dialog_high_risk_trip', ref: String(tabId), detail: { hit, messageMasked: masked } });
    return;
  }
  dialogState.set(tabId, { type: params.type || 'alert', messageMasked: masked, ts: Date.now() });
  log({ op: 'dialog_opened', ref: String(tabId), detail: { type: params.type, messageMasked: masked } });
  sendToServer({ type: 'event', name: 'dialog_opened', data: { tabId, type: params.type, messageMasked: masked } });
  // 未处理 15s → 自动 dismiss 兜底（竞标报告 §4.4.5，防无限挂起）
  setTimeout(() => {
    const st = dialogState.get(tabId);
    if (st && Date.now() - st.ts >= 14000) {
      dismissDialog(tabId).catch(() => {});
      dialogState.delete(tabId);
      log({ op: 'dialog_auto_dismiss', ref: String(tabId), detail: { type: st.type } });
    }
  }, 15000);
}

async function dismissDialog(tabId) {
  try {
    await sendCommand(tabId, 'Page.handleJavaScriptDialog', { accept: false });
  } catch (e) { /* 弹窗已关闭/已 detach，忽略 */ }
}

// ---------------- 熔断 ----------------
function checkRiskSignals(text, url) {
  const t = (text || '') + ' ' + (url || '');
  for (const sig of C.CIRCUIT.TRIP_SIGNALS) {
    if (t.includes(sig)) return sig;
  }
  return null;
}

async function tripCircuit(tab, reason) {
  circuitOpen = { reason, ts: Date.now(), tabId: tab.id };
  // D5：熔断 MUST 持久化（同步触发写，SW 回收后仍生效）
  persistCircuit();
  for (const tid of Array.from(tabSessions.keys())) {
    await detach(tid);
  }
  log({ op: 'circuit_trip', ref: String(tab.id), site: tab.url, result: 'block', detail: { reason } });
  sendToServer({ type: 'event', name: 'circuit_tripped', data: { reason, tabId: tab.id } });
}

function assertNotTripped() {
  if (circuitOpen) {
    const age = Date.now() - circuitOpen.ts;
    if (age < C.CIRCUIT.COOLDOWN_MS) {
      throw new Error(`熔断已触发（${circuitOpen.reason}），已停手，请人工接管。距自动复位 ${Math.ceil((C.CIRCUIT.COOLDOWN_MS - age) / 1000)}s`);
    }
    // 冷却期后可复位
    circuitOpen = null;
    persistCircuit();
  }
}

// ---------------- 白名单 gate ----------------
function gateTab(tab) {
  const url = tab.url || tab.pendingUrl || '';
  if (!url.startsWith('http')) {
    throw new Error(`非 HTTP 页面，拒绝操作: ${url}`);
  }
  if (!whitelist.isAllowed(url)) {
    throw new Error(`站点不在白名单内，拒绝操作: ${url}`);
  }
}

// ---------------- 工具实现 ----------------
async function getActiveTab() {
  const tabs = await chrome.tabs.query({ active: true, currentWindow: true });
  if (!tabs || !tabs.length) throw new Error('无活动 tab');
  return tabs[0];
}

function extractAxNode(node, seq) {
  const role = node.role && node.role.value;
  const props = {};
  if (Array.isArray(node.properties)) {
    for (const p of node.properties) {
      if (p.value && typeof p.value.value === 'boolean') props[p.name] = p.value.value;
    }
  }
  return {
    ref: `e${seq}`,
    role,
    name: node.name && node.name.value,
    value: node.value && typeof node.value.value === 'string' ? node.value.value : undefined,
    selected: props.selected || undefined,
    checked: props.checked || undefined,
    expanded: props.expanded || undefined,
    disabled: props.disabled || undefined,
    focused: props.focused || undefined,
    backendNodeId: node.backendDOMNodeId || undefined,
  };
}

function extractUserInfo(nodes) {
  const out = [];
  const greetingRe = /^(你好|您好|欢迎|欢迎回来|hello|hi|welcome)[，,:\s]+(.{0,30})/i;
  const accountRe = /(账号|用户|昵称|account|user|nickname)/i;
  for (const n of nodes) {
    if (!n.name) continue;
    if (n.name.length > 60) continue;
    const gm = n.name.match(greetingRe);
    if (gm) { out.push({ role: 'greeting', text: n.name }); continue; }
    if (accountRe.test(n.name) && n.name.length < 40) {
      out.push({ role: 'account', text: n.name });
    }
    if (out.length >= 3) break;
  }
  return out;
}

async function doSnapshot(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  const maxNodes = params.maxNodes || 400;
  let ax;
  try {
    ax = await sendCommand(tab.id, 'Accessibility.getFullAXTree', {});
  } catch (e) {
    // AX 不可用 → 返回明确中文错误（不冒英文栈）
    throw new Error(`快照失败（无障碍树不可用，可尝试截图）: ${e.message}`);
  }

  const nodes = [];
  const idToNode = new Map();
  for (const n of ax.nodes || []) {
    idToNode.set(n.nodeId, n);
    const role = n.role && n.role.value;
    const name = n.name && n.name.value;
    if (n.ignored) continue;
    const keep =
      INTERACTIVE_ROLES.has(role) ||
      (TEXT_ROLES.has(role) && name && name.trim());
    if (!keep) continue;
    nodes.push(n);
  }
  // 截断
  const total = nodes.length;
  const limited = nodes.slice(0, maxNodes);

  // 生成 refs + 缓存
  const snapshotId = `${tab.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const refs = new Map();
  const outNodes = limited.map((n, i) => {
    const seq = i + 1;
    const x = extractAxNode(n, seq);
    if (x.backendNodeId) refs.set(`e${seq}`, { backendNodeId: x.backendNodeId, name: x.name });
    delete x.backendNodeId; // 不对外暴露 backendNodeId
    return x;
  });
  cacheSnapshot(snapshotId, { tabId: tab.id, url: tab.url, nodes: outNodes, refs, total, source: 'ax' });

  // 分页
  const offset = params.offset || 0;
  const pageSize = params.pageSize || 200;
  let paged = outNodes;
  let paging = null;
  if (params.paged !== false) {
    const totalNodes = limited.length;
    paged = limited.slice(offset, offset + pageSize).map((n, i) => outNodes[offset + i]).filter(Boolean);
    paging = {
      total: totalNodes,
      offset,
      nextOffset: offset + pageSize < totalNodes ? offset + pageSize : null,
    };
  }

  // 登录态用户信息
  const userInfo = extractUserInfo(outNodes);

  // 熔断预检：页面文本是否含风控信号
  const allText = outNodes.map((n) => n.name || '').join(' ');
  const risk = checkRiskSignals(allText, tab.url);
  if (risk) {
    await tripCircuit(tab, `检测到风控信号: ${risk}`);
    throw new Error(`检测到风控信号「${risk}」，已熔断停手，请人工接管。`);
  }

  log({ op: 'snapshot', ref: snapshotId, site: tab.url, result: 'ok',
        detail: { total, returned: paged.length, userInfo: userInfo.length } });

  return {
    url: tab.url,
    title: tab.title,
    userInfo,
    nodes: paged,
    paging,
    snapshotId,
    warn: total > maxNodes ? `AX 节点过多已截断（${total}→${maxNodes}），建议分页/缩小范围` : null,
  };
}

async function doScreenshot(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  const format = params.format || 'jpeg';
  const quality = params.quality || 70;
  const fullPage = !!params.fullPage;

  let shot;
  try {
    shot = await sendCommand(tab.id, 'Page.captureScreenshot', {
      format,
      quality: format === 'jpeg' ? quality : undefined,
      fromSurface: true,
      captureBeyondViewport: fullPage,
    });
  } catch (e) {
    throw new Error(`截图失败: ${e.message}`);
  }
  const data = shot.data; // base64
  // 降采样：如果图过大，用 Page.getLayoutMetrics + CSS 缩放不现实，MVP 限制 maxWidth 由 MCP server 控制？
  // 此处不做服务端重采样（Chrome CDP 不支持直接 resize），在 mcp-server 侧对超限图做尺寸警告。
  const b64len = data ? Math.round((data.length * 3) / 4) : 0;
  log({ op: 'screenshot', ref: String(tab.id), site: tab.url, result: 'ok', detail: { format, approxBytes: b64len } });

  return {
    imageBase64: data,
    mime: format === 'png' ? 'image/png' : 'image/jpeg',
    width: params._width || null,
    height: params._height || null,
  };
}

/**
 * ref 解析（D6/D7 落案）：
 *  - ref 前缀路由：e<seq> → AX 快照缓存；d<seq> → DOM 快照缓存（snapshotId 前缀 dom- 双重校验，防混用）
 *  - url 断言（D7 MUST）：cache.url === 当前 tab.url，navigate 后旧快照自动失效（报"快照已过期"）
 *  - 允许不带 snapshotId 时取最近一份同 tab 同源快照（现状语义保留）
 */
async function resolveRef(tab, params) {
  const { ref, snapshotId } = params;
  if (!ref) throw new Error('缺少 ref');
  const isDomRef = String(ref).startsWith('d');
  const wantSource = isDomRef ? 'dom' : 'ax';
  const sourceOf = (c, k) => c.source || (String(k).startsWith('dom-') ? 'dom' : 'ax');

  let cache = null;
  let key = null;
  if (snapshotId) {
    const c = snapshotCache.get(snapshotId);
    if (c) { cache = c; key = snapshotId; }
  }
  if (cache) {
    if (sourceOf(cache, key) !== wantSource) {
      throw new Error('ref 与快照来源不匹配（e<seq> 用 AX 快照，d<seq> 用 DOM 快照），请重新 snapshot');
    }
  } else {
    // 允许不带 snapshotId 时取最近一份同 tab 同源快照
    const candidates = Array.from(snapshotCache.entries()).filter(([k, c]) =>
      c.tabId === tab.id && sourceOf(c, k) === wantSource);
    const last = candidates[candidates.length - 1];
    if (!last) throw new Error('快照缓存不存在，请先执行 snapshot');
    cache = last[1];
    key = last[0];
  }
  if (cache.tabId !== tab.id) throw new Error('快照与目标 tab 不匹配，请重新 snapshot');
  // D7：navigate 后旧快照失效（旧 ref 调用必须失败）
  if (cache.url !== (tab.url || '')) {
    throw new Error(`快照已过期（页面已导航：${cache.url || ''} → ${tab.url || ''}），请重新 snapshot/dom_snapshot`);
  }
  const entry = cache.refs.get(ref);
  if (!entry || !entry.backendNodeId) throw new Error(`ref 无效或已失效（${ref}），请重新 snapshot`);
  return { cache, entry, key };
}

async function doClick(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  const { entry, key } = await resolveRef(tab, params);
  // 高危拦截
  const hit = hitHighRisk(entry.name);
  if (hit) {
    throw new Error(`高危写操作已硬拦截（节点文本命中「${hit}」），按红线不允许自动执行。`);
  }
  const resolved = await sendCommand(tab.id, 'DOM.resolveNode', { backendNodeId: entry.backendNodeId });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  if (!objectId) throw new Error('无法解析目标节点');
  await sendCommand(tab.id, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: 'function() { this.click(); return true; }',
    returnByValue: true,
  });
  log({ op: 'click', ref: params.ref, site: tab.url, result: 'ok', detail: { name: maskText(entry.name) } });
  return { ok: true, ref: params.ref, name: maskText(entry.name), snapshotId: params.snapshotId || key };
}

async function doFill(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  const { entry, key } = await resolveRef(tab, params);
  const resolved = await sendCommand(tab.id, 'DOM.resolveNode', { backendNodeId: entry.backendNodeId });
  const objectId = resolved && resolved.object && resolved.object.objectId;
  if (!objectId) throw new Error('无法解析目标节点');

  const value = String(params.value || '');
  const fn = `function(v) {
    var el = this;
    var proto = el.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype
      : (el.tagName === 'SELECT' ? HTMLSelectElement.prototype : HTMLInputElement.prototype);
    var setter = Object.getOwnPropertyDescriptor(proto, 'value');
    if (setter && setter.set) setter.set.call(el, v);
    else el.value = v;
    el.dispatchEvent(new Event('input', { bubbles: true }));
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('blur', { bubbles: true }));
    return el.value;
  }`;
  const res = await sendCommand(tab.id, 'Runtime.callFunctionOn', {
    objectId,
    functionDeclaration: fn,
    arguments: [{ value }],
    returnByValue: true,
  });
  const actual = res && res.result && res.result.value;
  log({ op: 'fill', ref: params.ref, site: tab.url, result: 'ok',
        detail: { field: maskText(entry.name), valueLength: value.length } });
  return { ok: true, ref: params.ref, echoed: actual === value, field: maskText(entry.name) };
}

async function doListTabs() {
  const tabs = await chrome.tabs.query({});
  const result = tabs.map((t) => ({
    id: t.id,
    active: t.active,
    windowId: t.windowId,
    title: t.title,
    // 域名脱敏：只展示 origin，不展示完整 path/query
    origin: (() => {
      try { return new URL(t.url || '').origin; } catch { return null; }
    })(),
    allowed: whitelist.isAllowed(t.url || ''),
  }));
  log({ op: 'list_tabs', result: 'ok', detail: { count: result.length } });
  return result;
}

async function doStatus() {
  const active = await getActiveTab().catch(() => null);
  const age = circuitOpen ? Date.now() - circuitOpen.ts : null;
  // 双路快照各最新一份（§4.4：模型可感知当前双路状态）
  const snapshots = { ax: null, dom: null };
  for (const [id, c] of snapshotCache) {
    const isDom = c.source === 'dom' || String(id).startsWith('dom-');
    const slot = isDom ? 'dom' : 'ax';
    if (!snapshots[slot]) snapshots[slot] = { snapshotId: id, url: c.url, count: (c.nodes || []).length };
  }
  return {
    hostReady,
    circuit: circuitOpen ? { reason: circuitOpen.reason, ageMs: age } : null,
    whitelist: whitelist.patternsRaw,
    activeTab: active ? { id: active.id, origin: (() => { try { return new URL(active.url).origin; } catch { return null; } })(), allowed: whitelist.isAllowed(active.url || '') } : null,
    sessions: Array.from(tabSessions.keys()),
    snapshotCount: snapshotCache.size,
    logCount: operationLog.length,
    capabilities: ['navigate', 'tab', 'dom', 'query', 'form', 'dialog_dismiss'],
    snapshots,
  };
}

// ---------------- E5.3 新工具实现 ----------------

/** CSS 路径 → backendNodeId（DOM.querySelector 反查，§4.2；实测 Edge 151 的 DOM.performSearch 恒返回 0，故不用 XPath） */
async function mapCssToBackendNode(tabId, css) {
  if (!css) return null;
  let doc;
  try {
    doc = await sendCommand(tabId, 'DOM.getDocument', { depth: 0 });
  } catch (e) {
    return null;
  }
  const rootNodeId = doc && doc.root && doc.root.nodeId;
  if (!rootNodeId) return null;
  let q;
  try {
    q = await sendCommand(tabId, 'DOM.querySelector', { nodeId: rootNodeId, selector: css });
  } catch (e) {
    return null;
  }
  if (!q || !q.nodeId) return null;
  const desc = await sendCommand(tabId, 'DOM.describeNode', { nodeId: q.nodeId });
  return (desc && desc.node && desc.node.backendNodeId) || null;
}

/** 等页面 load（D1）：监听 load 完成信号，超时返回 timeout。
 *  goto/reload → Page.loadEventFired；back/forward(navigateToHistoryEntry) 不触发 loadEventFired，
 *  只触发 Page.frameStoppedLoading（bfcache 恢复为 pageRestored）——三者任一即视为 load。 */
function waitForLoadEvent(tabId, timeoutMs) {
  return new Promise((resolve) => {
    let done = false;
    const finish = (s) => {
      if (done) return;
      done = true;
      chrome.debugger.onEvent.removeListener(h);
      resolve(s);
    };
    const LOAD_SIGNALS = ['Page.loadEventFired', 'Page.pageRestored', 'Page.frameStoppedLoading'];
    const h = (source, method) => {
      if (source && source.tabId === tabId && LOAD_SIGNALS.includes(method)) finish('load');
    };
    chrome.debugger.onEvent.addListener(h);
    setTimeout(() => finish('timeout'), timeoutMs);
  });
}

async function doNavigate(tab, params) {
  assertNotTripped();
  const action = params.action || 'goto';
  // D3/§2.4：goto 目标 URL 由 MCP 侧白名单+高危词校验，导航后二次 gateTab 兜底（允许从 newtab/about:blank 中性页出发）；
  // back/forward/reload 以当前页为白名单上下文（前置 gate），操作结果页同样二次校验（§2.2 ①）
  if (action !== 'goto') {
    gateTab(tab);
  }
  const timeoutMs = Math.min(Math.max(params.timeoutMs || 15000, 1000), 30000);
  let navWarn = null;
  let loadState;
  const curUrl = tab.url || '';

  if (action === 'goto') {
    const url = params.url;
    if (!url) throw new Error('goto 需要 url 参数');
    const isChromePage = /^(chrome|edge|about|devtools):/.test(curUrl);
    if (isChromePage) {
      // chrome://newtab 等内置页无法 attach debugger（CDP 报 Cannot access chrome:// and edge:// URLs）：
      // 用 tabs API 导航 + 轮询 tab.status=complete（等价 load 语义）
      await chrome.tabs.update(tab.id, { url });
      loadState = await waitForTabComplete(tab.id, timeoutMs);
    } else {
      await ensureDebugger(tab.id);
      const loadPromise = waitForLoadEvent(tab.id, timeoutMs);
      let res;
      try {
        res = await sendCommand(tab.id, 'Page.navigate', { url });
      } catch (e) {
        throw new Error(`导航失败: ${e.message}`);
      }
      if (res && res.errorText) navWarn = `页面导航异常: ${res.errorText}`;
      loadState = await loadPromise;
    }
  } else if (action === 'reload') {
    await ensureDebugger(tab.id);
    const loadPromise = waitForLoadEvent(tab.id, timeoutMs);
    try {
      await sendCommand(tab.id, 'Page.reload', { ignoreCache: false });
    } catch (e) {
      throw new Error(`刷新失败: ${e.message}`);
    }
    loadState = await loadPromise;
  } else if (action === 'back' || action === 'forward') {
    await ensureDebugger(tab.id);
    const hist = await sendCommand(tab.id, 'Page.getNavigationHistory', {});
    const entries = (hist && hist.entries) || [];
    const cur = (hist && hist.currentIndex) || 0;
    const target = action === 'back' ? cur - 1 : cur + 1;
    if (target < 0) throw new Error('没有可后退的历史页');
    if (target >= entries.length) throw new Error('没有可前进的历史页');
    const loadPromise = waitForLoadEvent(tab.id, timeoutMs);
    await sendCommand(tab.id, 'Page.navigateToHistoryEntry', { entryId: entries[target].id });
    loadState = await loadPromise;
  } else {
    throw new Error(`未知导航动作: ${action}`);
  }

  let t2;
  try {
    t2 = await chrome.tabs.get(tab.id);
  } catch (e) {
    t2 = tab;
  }
  // 二次 gateTab（§2.2 ①：back/forward 可能把 tab 带回非白名单历史页 → 拒绝并报错）
  gateTab(t2);
  if (loadState === 'timeout' && !navWarn) navWarn = '页面 load 超时，可能未完全加载';
  log({ op: 'navigate', ref: String(tab.id), site: t2.url, result: 'ok', detail: { action, loadState } });
  return { ok: true, url: t2.url || null, title: t2.title || null, loadState, warn: navWarn };
}

/** tabs API 轮询导航完成（chrome:// 页无法用 CDP 时的 load 语义替代） */
async function waitForTabComplete(tabId, timeoutMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < timeoutMs) {
    try {
      const t = await chrome.tabs.get(tabId);
      if (t && t.status === 'complete') return 'load';
    } catch (e) { /* tab 被关 */ }
    await new Promise((r) => setTimeout(r, 250));
  }
  return 'timeout';
}

async function doTab(tab, params) {
  const action = params.action;
  if (action === 'new') {
    assertNotTripped();
    const t = await chrome.tabs.create({ active: true });
    log({ op: 'tab_new', ref: String(t.id), result: 'ok' });
    return { ok: true, tabId: t.id, url: t.url || null, title: t.title || null };
  }
  if (action === 'get') {
    gateTab(tab);
    assertNotTripped();
    log({ op: 'tab_get', ref: String(tab.id), site: tab.url, result: 'ok' });
    return { ok: true, tabId: tab.id, url: tab.url || null, title: tab.title || null, allowed: whitelist.isAllowed(tab.url || '') };
  }
  if (action === 'selected') {
    const t = await getActiveTab();
    gateTab(t);
    assertNotTripped();
    return { ok: true, tabId: t.id, url: t.url || null, title: t.title || null, allowed: whitelist.isAllowed(t.url || '') };
  }
  if (action === 'list') {
    const tabs = await chrome.tabs.query({});
    return {
      ok: true,
      tabs: tabs.map((t) => ({
        id: t.id,
        active: t.active,
        windowId: t.windowId,
        url: t.url || null,
        origin: (() => { try { return new URL(t.url || '').origin; } catch { return null; } })(),
        allowed: whitelist.isAllowed(t.url || ''),
      })),
    };
  }
  if (action === 'close') {
    gateTab(tab);
    assertNotTripped();
    await chrome.tabs.remove(tab.id);
    log({ op: 'tab_close', ref: String(tab.id), site: tab.url, result: 'ok' });
    return { ok: true, closed: true, tabId: tab.id };
  }
  throw new Error(`未知 tab 动作: ${action}`);
}

async function doDomSnapshot(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  const maxNodes = params.maxNodes || 400;
  let collected = [];
  try {
    const r = await sendCommand(tab.id, 'Runtime.evaluate', {
      expression: domSnapshot.collectExpression(Math.min(maxNodes, 500)),
      returnByValue: true,
    });
    if (r.exceptionDetails) throw new Error('DOM 快照注入异常');
    collected = (r.result && r.result.value) || [];
  } catch (e) {
    throw new Error(`DOM 快照失败: ${e.message}`);
  }

  // 候选节点 → backendNodeId（d<seq> refs）
  const outNodes = [];
  const refs = new Map();
  for (let i = 0; i < collected.length; i++) {
    const c = collected[i];
    let backendNodeId = null;
    if (c.css) {
      try { backendNodeId = await mapCssToBackendNode(tab.id, c.css); } catch (e) { backendNodeId = null; }
    }
    const seq = outNodes.length + 1;
    const node = { ref: `d${seq}`, tag: c.tag, role: c.role, name: c.name };
    if (c.value != null) node.value = c.value;
    if (c.checked) node.checked = true;
    if (c.selected) node.selected = true;
    if (c.disabled) node.disabled = true;
    outNodes.push(node);
    if (backendNodeId) refs.set(`d${seq}`, { backendNodeId, name: c.name });
  }

  const snapshotId = `dom-${tab.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  cacheSnapshot(snapshotId, { tabId: tab.id, url: tab.url, nodes: outNodes, refs, total: outNodes.length, source: 'dom' });

  // 分页
  const offset = params.offset || 0;
  const pageSize = params.pageSize || 200;
  let paged = outNodes;
  let paging = null;
  let truncated = false;
  if (params.paged !== false) {
    paged = outNodes.slice(offset, offset + pageSize);
    paging = {
      total: outNodes.length,
      offset,
      nextOffset: offset + pageSize < outNodes.length ? offset + pageSize : null,
    };
  }
  // 帧 guard 截断（Q7-4：900KB 内截断，标记 truncated）
  let estBytes = utf8Bytes(JSON.stringify(paged));
  if (estBytes > C.RESPONSE_FRAME_GUARD) {
    const fit = [];
    let bytes = 2;
    for (const n of paged) {
      const s = JSON.stringify(n);
      if (bytes + s.length > C.RESPONSE_FRAME_GUARD - 64) break;
      fit.push(n);
      bytes += s.length + 1;
    }
    paged = fit;
    truncated = true;
  }

  log({ op: 'dom_snapshot', ref: snapshotId, site: tab.url, result: 'ok', detail: { total: outNodes.length, mapped: refs.size, truncated } });
  return {
    url: tab.url,
    source: 'dom',
    nodes: paged,
    paging,
    snapshotId,
    truncated,
    warn: outNodes.length > maxNodes
      ? `DOM 节点过多已截断（${outNodes.length}→${maxNodes}），建议分页/缩小范围`
      : (truncated ? '响应超过帧上限已截断' : null),
  };
}

async function doQuery(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);

  // 受限选择器语法校验（D8/绕过路径⑦：禁任意 JS）——中文错误直接抛
  domSnapshot.parseSelector(params.selector);

  let r;
  try {
    r = await sendCommand(tab.id, 'Runtime.evaluate', {
      expression: domSnapshot.queryExpression(params.selector, params.read, params.attr),
      returnByValue: true,
    });
  } catch (e) {
    throw new Error(`查询失败: ${e.message}`);
  }
  if (r.exceptionDetails) throw new Error('查询注入失败');
  const res = r.result && r.result.value;
  if (!res) throw new Error('查询无结果');
  const matchCount = res.matchCount || 0;
  const readResult = (res.readResult && res.readResult.kind) ? res.readResult.val : null;

  let ref = null;
  let snapshotId = null;
  if (res.css && matchCount > 0) {
    let backendNodeId = null;
    try { backendNodeId = await mapCssToBackendNode(tab.id, res.css); } catch (e) { backendNodeId = null; }
    if (backendNodeId) {
      snapshotId = `dom-${tab.id}-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
      cacheSnapshot(snapshotId, {
        tabId: tab.id, url: tab.url, nodes: [], refs: new Map([['d1', { backendNodeId, name: null }]]), total: 0, source: 'dom',
      });
      ref = 'd1';
    }
  }
  log({ op: 'query', ref: ref || String(tab.id), site: tab.url, result: 'ok',
        detail: { selector: maskText(params.selector), matchCount, read: params.read || null } });
  return { ok: true, matchCount, ref, readResult, snapshotId };
}

async function doForm(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);
  const action = params.action;

  if (action === 'select' || action === 'check') {
    const { entry, key } = await resolveRef(tab, params);
    const hit = hitHighRisk(entry.name);
    if (hit) throw new Error(`高危写操作已硬拦截（节点文本命中「${hit}」），按红线不允许自动执行。`);
    const resolved = await sendCommand(tab.id, 'DOM.resolveNode', { backendNodeId: entry.backendNodeId });
    const objectId = resolved && resolved.object && resolved.object.objectId;
    if (!objectId) throw new Error('无法解析目标节点');
    if (action === 'select') {
      const value = params.selectValue;
      const res = await sendCommand(tab.id, 'Runtime.callFunctionOn', {
        objectId,
        functionDeclaration: formActions.SELECT_FN,
        arguments: [{ value }],
        returnByValue: true,
      });
      const rr = res && res.result && res.result.value;
      const applied = !!(rr && rr.changed);
      log({ op: 'form_select', ref: params.ref, site: tab.url, result: 'ok', detail: { applied, selected: rr && rr.value } });
      return { ok: true, action, applied, selectedValue: rr ? rr.value : null, ref: params.ref, snapshotId: params.snapshotId || key };
    }
    const res = await sendCommand(tab.id, 'Runtime.callFunctionOn', {
      objectId,
      functionDeclaration: formActions.CHECK_FN,
      arguments: [{ value: params.checked === true }],
      returnByValue: true,
    });
    const rr = res && res.result && res.result.value;
    const applied = !!(rr && rr.applied);
    log({ op: 'form_check', ref: params.ref, site: tab.url, result: 'ok', detail: { applied, checked: rr && rr.checked } });
    return { ok: true, action, applied, ref: params.ref, snapshotId: params.snapshotId || key };
  }

  if (action === 'upload') {
    // 扩展侧二次校验（N4）：字符串归一化 + 前缀比对 + 敏感词；stat 大小用 MCP 透传结果
    const filePath = params.filePath;
    if (!filePath) throw new Error('upload 需要 filePath');
    const c = uploadWhitelist.checkFileStr(filePath, uploadDirs);
    if (!c.ok) throw new Error(c.reason);
    // E5.4 deny-write SW 二次校验：no_access 硬拒（前缀比对，防 MCP 被绕过——SW 二次校验现状模式）
    const na = sandboxGate.judgeNoAccess(c.path, sandboxRules.noAccessRules);
    if (!na.ok) throw new Error(na.reason);
    const stat = params._uploadStat;
    if (!stat || typeof stat.size !== 'number') throw new Error('上传校验信息缺失，已拒绝（扩展侧二次校验）');
    if (stat.size > uploadWhitelist.MAX_UPLOAD_BYTES) {
      throw new Error(`文件超过大小上限（${Math.round(uploadWhitelist.MAX_UPLOAD_BYTES / 1024 / 1024)}MB）`);
    }
    const { entry, key } = await resolveRef(tab, params);
    const hit = hitHighRisk(entry.name);
    if (hit) throw new Error(`高危写操作已硬拦截（节点文本命中「${hit}」），按红线不允许自动执行。`);
    try {
      await sendCommand(tab.id, 'DOM.setFileInputFiles', { backendNodeId: entry.backendNodeId, files: [c.path] });
    } catch (e) {
      throw new Error(`上传失败: ${e.message}`);
    }
    const fileName = c.path.split(/[\\/]/).pop();
    log({ op: 'form_upload', ref: params.ref, site: tab.url, result: 'ok', detail: { fileName: maskText(fileName), size: stat.size } });
    return { ok: true, action, applied: true, upload: { fileName: maskText(fileName), size: stat.size }, ref: params.ref, snapshotId: params.snapshotId || key };
  }

  throw new Error(`未知 form 动作: ${action}`);
}

/** 等弹窗状态出现（D2 schema timeoutMs 语义：弹窗事件可能延迟 ~1s 到达，get/dismiss 先等再判） */
async function waitDialogState(tabId, timeoutMs) {
  const t0 = Date.now();
  const limit = Math.min(Math.max(timeoutMs || 5000, 1000), 15000);
  while (Date.now() - t0 < limit) {
    const st = dialogState.get(tabId);
    if (st) return st;
    await new Promise((r) => setTimeout(r, 200));
  }
  return null;
}

async function doDialog(tab, params) {
  gateTab(tab);
  assertNotTripped();
  await ensureDebugger(tab.id);
  const action = params.action;
  if (action === 'get') {
    const st = await waitDialogState(tab.id, params.timeoutMs);
    if (!st) return { ok: true, found: false, type: null, messageMasked: null, actionTaken: null };
    return { ok: true, found: true, type: st.type, messageMasked: st.messageMasked, actionTaken: null };
  }
  if (action === 'dismiss') {
    const st = await waitDialogState(tab.id, params.timeoutMs);
    if (!st) return { ok: true, found: false, type: null, messageMasked: null, actionTaken: 'none' };
    await sendCommand(tab.id, 'Page.handleJavaScriptDialog', { accept: false });
    dialogState.delete(tab.id);
    log({ op: 'dialog_dismiss', ref: String(tab.id), site: tab.url, result: 'ok', detail: { type: st.type } });
    return { ok: true, found: true, type: st.type, messageMasked: st.messageMasked, actionTaken: 'dismissed' };
  }
  throw new Error(`未知 dialog 动作: ${action}`);
}

/** D4 闭环辅助：解析 tab → { url, title, origin, allowed }（MCP 侧先取 url 再过白名单/高危词/限频） */
async function doResolveTab(tab) {
  return {
    tabId: tab.id,
    url: tab.url || '',
    title: tab.title || null,
    origin: (() => { try { return new URL(tab.url || '').origin; } catch { return null; } })(),
    allowed: whitelist.isAllowed(tab.url || ''),
  };
}

// ---------------- 请求分发 ----------------
async function handleRequest(msg) {
  const { id, method, params } = msg;
  if (!stateRestored) {
    throw new Error('桥接状态恢复中，请稍候重试');
  }
  let tab = null;
  if (params && params.tabId != null) {
    try { tab = await chrome.tabs.get(params.tabId); } catch (e) { throw new Error(`tab ${params.tabId} 不存在`); }
  } else if (method !== 'browser_list_tabs' && method !== 'browser_status') {
    tab = await getActiveTab();
  }

  let result;
  switch (method) {
    case 'browser_snapshot': result = await doSnapshot(tab, params || {}); break;
    case 'browser_screenshot': result = await doScreenshot(tab, params || {}); break;
    case 'browser_click': result = await doClick(tab, params || {}); break;
    case 'browser_fill': result = await doFill(tab, params || {}); break;
    case 'browser_list_tabs': result = await doListTabs(); break;
    case 'browser_status': result = await doStatus(); break;
    // E5.3 新工具
    case 'browser_navigate': result = await doNavigate(tab, params || {}); break;
    case 'browser_tab': result = await doTab(tab, params || {}); break;
    case 'browser_dom_snapshot': result = await doDomSnapshot(tab, params || {}); break;
    case 'browser_query': result = await doQuery(tab, params || {}); break;
    case 'browser_form': result = await doForm(tab, params || {}); break;
    case 'browser_dialog': result = await doDialog(tab, params || {}); break;
    case 'bridge_resolve_tab': result = await doResolveTab(tab); break;
    case 'bridge_set_whitelist': {
      // 由 MCP server 配置下发（含人工确认场景）
      whitelist.set(params.patterns || []);
      result = { ok: true, whitelist: whitelist.patternsRaw };
      log({ op: 'set_whitelist', result: 'ok', detail: { patterns: params.patterns } });
      break;
    }
    case 'bridge_set_upload_dir': {
      // 上传白名单目录下发（N4：MCP realpath 后透传，SW 持久化防回收丢失）
      const dirs = Array.isArray(params.dirs) ? params.dirs.filter((d) => typeof d === 'string' && d) : [];
      uploadDirs = dirs;
      persistState({ uploadDirs: true });
      result = { ok: true, dirs: uploadDirs.length };
      log({ op: 'set_upload_dir', result: 'ok', detail: { count: dirs.length } });
      break;
    }
    case 'bridge_set_sandbox_rules': {
      // deny-write 规则表下发（E5.4：MCP 已展开规则表透传，SW 只做前缀比对，持久化防回收丢失）
      const rules = params.rules;
      if (rules && Array.isArray(rules.fileRules) && Array.isArray(rules.noAccessRules)) {
        sandboxRules = { fileRules: rules.fileRules, noAccessRules: rules.noAccessRules };
        persistState({ sandboxRules: true });
        result = { ok: true, fileRules: sandboxRules.fileRules.length, noAccessRules: sandboxRules.noAccessRules.length };
        log({ op: 'set_sandbox_rules', result: 'ok', detail: { fileRules: sandboxRules.fileRules.length, noAccessRules: sandboxRules.noAccessRules.length } });
      } else {
        throw new Error('bridge_set_sandbox_rules 规则表格式非法');
      }
      break;
    }
    case 'bridge_reset_circuit': {
      circuitOpen = null;
      persistCircuit();
      result = { ok: true, reset: true };
      log({ op: 'reset_circuit', result: 'ok' });
      break;
    }
    default:
      throw new Error(`未知方法: ${method}`);
  }
  sendToServer({ type: 'response', id, ok: true, result });
}

// ---------------- popup 通信 ----------------
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (msg && msg.type === 'popup_status') {
    doStatus().then(sendResponse).catch(() => sendResponse({ error: true }));
    return true; // 异步响应
  }
  if (msg && msg.type === 'popup_reset_circuit') {
    circuitOpen = null;
    persistCircuit();
    sendResponse({ ok: true });
    log({ op: 'reset_circuit', result: 'ok' });
    return false;
  }
  return undefined;
});

// ---------------- 启动 ----------------
chrome.runtime.onInstalled.addListener(() => {
  log({ op: 'installed', detail: { v: chrome.runtime.getManifest().version } });
});

// 先恢复 SW 持久化状态，再 connectHost（恢复完成前工具请求不会到达扩展）
(async () => {
  await restoreState();
  connectHost();
  setInterval(() => {
    if (port && hostReady) port.postMessage({ type: 'ping' });
  }, 25000);
  log({ op: 'sw_started', detail: { extId: chrome.runtime.id } });
})();
