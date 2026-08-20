/**
 * 工具安全档位路由表（E5.3，D3 落案：扩展 READ/WRITE 两档机制 → GATE_CONFIG 三档路由）。
 * UMD：Node require / 浏览器 importScripts 双兼容（浏览器挂 globalThis.BosimaoShared.toolsGate）
 *
 * 替代 mcp-server/index.js 的硬编码 READ_METHODS/WRITE_METHODS（原 L70-71）。
 * 每工具一行声明：rateKind / confirm / highRiskFields / whitelistFields。
 * 五门链顺序不变（熔断→白名单→高危词→限频→写人审，index.js L102-178 现状），
 * 本表只决定"每工具走哪些门 + 查哪些字段"。
 *
 * 档位语义（方案 §1.1）：
 *  - read（L1 只读）：熔断 → 白名单(有 url 时) → 高危词(有 text 时) → 读限频(30/分/站点)
 *  - navigate（L1.5 受限读，D3 新增）：熔断 → 白名单(URL 必查) → 高危词(URL 字段必查) → 读限频 → 不人审
 *  - write（L2 受限写）：熔断 → 白名单 → 高危词(参数级) → 写限频(6/分+5s±30% 抖动) → 写人审（例外见下）
 *
 * 例外（在 index.js 按动作细化，本表声明基档）：
 *  - browser_tab：new/close 走写桶，get/selected/list 走读桶（方案 §2.1）；close 必挂人审，new 不挂（D4）
 *  - browser_tab close 的 url 由 MCP 先解析回填后过白名单+高危词（方案 §2.3）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.toolsGate = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const GATE_CONFIG = {
    // ---- 新工具（E5.3）----
    // D3：navigate 归受限读。url 必过白名单+高危词；读限频；不人审（防高频导航抖动撞目标站风控，
    //     同时不卡死连续导航场景——写语义由 click/fill/form 各自挂写人审兜底）
    browser_navigate: { rateKind: 'read', confirm: false, highRiskFields: ['url'], whitelistFields: ['url'] },
    // D4：get 先解析 url 再过白名单；close 挂写人审；new 只走写限频不人审（创建空 tab 无业务副作用）
    browser_tab: { rateKind: 'write', confirm: 'close', highRiskFields: [], whitelistFields: ['url'] },
    browser_dom_snapshot: { rateKind: 'read', confirm: false, highRiskFields: [], whitelistFields: ['tabUrl'] },
    // D8：selector 受限语法（扩展侧 parseSelector 校验）+ 高危词查 selector 字段（防注入类选择器）
    browser_query: { rateKind: 'read', confirm: false, highRiskFields: ['selector'], whitelistFields: ['tabUrl'] },
    // N2：form 高危词字段显式声明 selectValue/filePath；upload 额外路径白名单在 index.js 处理
    browser_form: { rateKind: 'write', confirm: true, highRiskFields: ['selectValue', 'filePath'], whitelistFields: ['tabUrl'] },
    // D2：dismiss-only 只读语义；message 高危词检查（命中→扩展侧熔断，§2.5；此处声明供 MCP 侧参数级查）
    browser_dialog: { rateKind: 'read', confirm: false, highRiskFields: ['message'], whitelistFields: [] },
    // E5.4 D4/N2：file_restore 文件恢复工具（备份宿主 = MCP server，五门链挂接：熔断→白名单→高危词(path)→限频(写桶)→写人审）。
    // 白名单外/跨会话恢复强制人审在 index.js doFileRestore + backup.js restore 会话判定。
    file_restore: { rateKind: 'write', confirm: true, highRiskFields: ['path'], whitelistFields: [] },

    // ---- 既有 7 工具迁移（签名与门禁行为零变化）----
    browser_snapshot: { rateKind: 'read', confirm: false, highRiskFields: [], whitelistFields: ['url', 'site'] },
    browser_screenshot: { rateKind: 'read', confirm: false, highRiskFields: [], whitelistFields: ['url', 'site'] },
    browser_click: { rateKind: 'write', confirm: true, highRiskFields: [], whitelistFields: ['url', 'site'] },
    browser_fill: { rateKind: 'write', confirm: true, highRiskFields: ['value'], whitelistFields: ['url', 'site'] },
    browser_list_tabs: { rateKind: 'read', confirm: false, highRiskFields: [], whitelistFields: [] },
    browser_status: { rateKind: 'read', confirm: false, highRiskFields: [], whitelistFields: [] },
  };

  /** 查工具门禁配置（未知工具返回 null） */
  function gateConfigOf(method) {
    return GATE_CONFIG[method] || null;
  }

  return { GATE_CONFIG, gateConfigOf };
});
