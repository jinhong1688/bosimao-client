/**
 * E5.2 三方四文件版本一致性校验（验收 D + D6/D8 兜底）。
 * 断言（全部机器可校验，exit 0/1）：
 *  1. protocol.js 双字段恒等（EXTENSION_HOST === HOST_SERVER，本版=2，未来可独立演进）
 *  2. index.js / index-sea.js 无 `protocol:\s*\d` 字面量硬编码，且 ready 帧读版本常量
 *  3. server.js hello_ack 引用 HOST_SERVER_PROTOCOL_VERSION（非字符串 PROTO）
 *  4. index-sea.js 内联区版本常量 === protocol.js 对应值（D6 兜底，即使未跑 build-exe 也能发现漂移）
 *  5. host-manifest.generated.json allowed_origins 含 chrome-extension://{constants.EXTENSION_ID}/
 *  6. constants.js 无独立 PROTOCOL_VERSION，且双字段引用 === protocol.js
 *  补充（自洽加固）：trusted-clients.json 的 client_sha256 === SHA-256(client_id) 且 client_id === protocol.CLIENT_ID
 * 运行：node scripts/version-check.js
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const root = path.join(__dirname, '..');
const read = (p) => fs.readFileSync(path.join(root, p), 'utf8').replace(/\r\n/g, '\n');

const results = [];
function check(name, ok, extra) {
  results.push({ name, ok, extra: extra || '' });
  const mark = ok ? '  ✓' : '  ✗';
  console.log(`${mark} ${name}${extra ? ' → ' + extra : ''}`);
}

// 纯模块可 require（无启动副作用）
const protocol = require('../extension/shared/protocol.js');
const constants = require('../extension/shared/constants.js');

console.log('[version-check] E5.2 三方四文件版本一致性');

// 1. protocol.js 双字段恒等
check(
  '1 protocol.js 双字段恒等',
  protocol.EXTENSION_HOST_PROTOCOL_VERSION === protocol.HOST_SERVER_PROTOCOL_VERSION,
  `EXT=${protocol.EXTENSION_HOST_PROTOCOL_VERSION} HOST=${protocol.HOST_SERVER_PROTOCOL_VERSION}`
);

// 2. index.js / index-sea.js 禁硬编码 + 引用常量
const idx = read('native-host/index.js');
const idxSea = read('native-host/index-sea.js');
check(
  '2 index.js 无 protocol:数字 硬编码',
  !/protocol:\s*\d/.test(idx),
  /protocol:\s*\d/.test(idx) ? '发现硬编码' : 'ok'
);
check(
  '2 index.js ready 帧读版本常量',
  /EXTENSION_HOST_PROTOCOL_VERSION/.test(idx),
  'ok'
);
check(
  '2 index-sea.js 无 protocol:数字 硬编码',
  !/protocol:\s*\d/.test(idxSea),
  /protocol:\s*\d/.test(idxSea) ? '发现硬编码' : 'ok'
);
check(
  '2 index-sea.js ready 帧读版本常量',
  /EXTENSION_HOST_PROTOCOL_VERSION/.test(idxSea),
  'ok'
);

// 3. server.js hello_ack 引用 HOST_SERVER_PROTOCOL_VERSION
const serverSrc = read('mcp-server/server.js');
check(
  '3 server.js hello_ack 引用 HOST_SERVER_PROTOCOL_VERSION',
  /HOST_SERVER_PROTOCOL_VERSION/.test(serverSrc),
  'ok'
);
check(
  '3 server.js 不再返回字符串 PROTO 作为 protocol',
  !/protocol:\s*protocol\.PROTO/.test(serverSrc),
  'ok'
);

// 4. index-sea.js 内联区版本常量 === protocol.js（D6 兜底）
const seaInline = (() => {
  const lines = idxSea.split('\n');
  const s = lines.findIndex((l) => l === '// @@inline-start:protocol');
  const e = lines.findIndex((l) => l === '// @@inline-end:protocol');
  return s !== -1 && e > s ? lines.slice(s + 1, e).join('\n') : '';
})();
const extInInline = /EXTENSION_HOST_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(seaInline);
const hostInInline = /HOST_SERVER_PROTOCOL_VERSION\s*=\s*(\d+)/.exec(seaInline);
const extOk = extInInline && Number(extInInline[1]) === protocol.EXTENSION_HOST_PROTOCOL_VERSION;
const hostOk = hostInInline && Number(hostInInline[1]) === protocol.HOST_SERVER_PROTOCOL_VERSION;
check(
  '4 index-sea.js 内联区 EXTENSION_HOST 与 protocol.js 一致',
  extOk,
  extInInline ? `inline=${extInInline[1]} protocol=${protocol.EXTENSION_HOST_PROTOCOL_VERSION}` : '缺常量'
);
check(
  '4 index-sea.js 内联区 HOST_SERVER 与 protocol.js 一致',
  hostOk,
  hostInInline ? `inline=${hostInInline[1]} protocol=${protocol.HOST_SERVER_PROTOCOL_VERSION}` : '缺常量'
);

// 5. host-manifest.generated.json allowed_origins 含 EXTENSION_ID
const manifest = JSON.parse(read('native-host/host-manifest.generated.json'));
const expectedOrigin = `chrome-extension://${constants.EXTENSION_ID}/`;
check(
  '5 host-manifest allowed_origins 含扩展 origin',
  Array.isArray(manifest.allowed_origins) && manifest.allowed_origins.includes(expectedOrigin),
  JSON.stringify(manifest.allowed_origins)
);

// 6. constants.js 收敛（无独立 PROTOCOL_VERSION，双字段与 protocol.js 一致）
check(
  '6 constants.js 已删除独立 PROTOCOL_VERSION',
  !('PROTOCOL_VERSION' in constants),
  'ok'
);
check(
  '6 constants.js 双字段 === protocol.js',
  constants.EXTENSION_HOST_PROTOCOL_VERSION === protocol.EXTENSION_HOST_PROTOCOL_VERSION &&
    constants.HOST_SERVER_PROTOCOL_VERSION === protocol.HOST_SERVER_PROTOCOL_VERSION,
  `constants=(${constants.EXTENSION_HOST_PROTOCOL_VERSION},${constants.HOST_SERVER_PROTOCOL_VERSION}) protocol=(${protocol.EXTENSION_HOST_PROTOCOL_VERSION},${protocol.HOST_SERVER_PROTOCOL_VERSION})`
);

// 补充：trusted-clients.json 自洽（防正常 client 被误拒）
const trusted = JSON.parse(read('extension/shared/trusted-clients.json'));
const client = (trusted.clients || [])[0];
const sha = crypto.createHash('sha256').update(client.client_id).digest('hex');
check(
  '+ trusted-clients.json client_id === protocol.CLIENT_ID',
  client.client_id === protocol.CLIENT_ID,
  `client_id=${client.client_id}`
);
check(
  '+ trusted-clients.json client_sha256 自洽',
  client.client_sha256 === sha,
  `sha256=${sha}`
);

// E5.3：tools-schema.json schemaVersion 1.1.0（能力协商契约锚定）
const schema = JSON.parse(read('extension/shared/tools-schema.json'));
check(
  '+ tools-schema.json schemaVersion = 1.1.0',
  schema.schemaVersion === '1.1.0',
  `schemaVersion=${schema.schemaVersion}`
);
const toolNames = Object.keys(schema.tools);
const e53Tools = ['browser_navigate', 'browser_tab', 'browser_dom_snapshot', 'browser_query', 'browser_form', 'browser_dialog'];
check(
  '+ tools-schema.json 含 5 新工具',
  e53Tools.every((t) => toolNames.includes(t)),
  `tools=${toolNames.length} 个`
);

// E5.4：tools-schema.json 含 file_restore（修改备份恢复工具，N2）
check(
  '+ tools-schema.json 含 file_restore（E5.4）',
  toolNames.includes('file_restore'),
  `tools=${toolNames.length} 个（含 file_restore）`
);

// E5.4：sandbox-rules.json schema 断言（方案 §1.3，spec-as-contract）
const sandboxRules = JSON.parse(read('extension/shared/sandbox-rules.json'));
check(
  '+ sandbox-rules.json version=1 + default_action=deny_write + auto_grant=true',
  sandboxRules.version === 1 && sandboxRules.default_action === 'deny_write' && sandboxRules.auto_grant === true,
  `version=${sandboxRules.version} default=${sandboxRules.default_action} auto_grant=${sandboxRules.auto_grant}`
);
check(
  '+ sandbox-rules.json recyclebin_backup + modify_backup_max_size=104857600',
  sandboxRules.recyclebin_backup === true && sandboxRules.modify_backup_max_size === 104857600,
  `recyclebin_backup=${sandboxRules.recyclebin_backup} max=${sandboxRules.modify_backup_max_size}`
);
check(
  '+ sandbox-rules.json file_rules ≥26 + no_access ≥2 + 空集声明',
  Array.isArray(sandboxRules.file_rules) && sandboxRules.file_rules.length >= 26 &&
    Array.isArray(sandboxRules.no_access_rules) && sandboxRules.no_access_rules.length >= 2 &&
    Array.isArray(sandboxRules.registry_rules) && sandboxRules.registry_rules.length === 0 &&
    Array.isArray(sandboxRules.process_rules) && sandboxRules.process_rules.length === 0 &&
    Array.isArray(sandboxRules.network_rules) && sandboxRules.network_rules.length === 0,
  `file_rules=${sandboxRules.file_rules.length} no_access=${sandboxRules.no_access_rules.length} registry/process/network=[]`
);
check(
  '+ sandbox-rules.json 路径模板含 %USERPROFILE%/%LOCALAPPDATA%/%APPDATA%/%TEMP%',
  sandboxRules.file_rules.some((r) => r.path.includes('%TEMP%')) &&
    sandboxRules.file_rules.some((r) => r.path.includes('%USERPROFILE%')) &&
    sandboxRules.file_rules.some((r) => r.path.includes('%LOCALAPPDATA%')) &&
    sandboxRules.file_rules.some((r) => r.path.includes('%APPDATA%')),
  '四类环境变量模板齐全'
);

// E5.4：artifact-preview-policy.js 导出常量与宿主消费契约文档一致（C1-C5 机器断言，可选口径）
const app = require('../extension/shared/artifact-preview-policy.js');
const contractDoc = read('docs/E5.4-宿主消费契约.md');
check(
  '+ artifact-preview-policy.js IFRAME_SANDBOX=allow-scripts（C1）',
  app.IFRAME_SANDBOX === 'allow-scripts',
  `IFRAME_SANDBOX=${app.IFRAME_SANDBOX}`
);
check(
  '+ artifact-preview-policy.js CSP 四硬指令 none（C2）',
  app.CSP['default-src'] === "'none'" && app.CSP['connect-src'] === "'none'" &&
    app.CSP['frame-src'] === "'none'" && app.CSP['form-action'] === "'none'",
  `default/connect/frame/form-action 全 none`
);
check(
  '+ artifact-preview-policy.js 例外最小集无开口（C4）',
  !app.cspHeader().includes('unsafe-inline') && !app.cspHeader().includes('http:') &&
    !app.cspHeader().includes('https:') && !app.cspHeader().includes('file://*') && !app.cspHeader().includes('*'),
  '无 unsafe-inline / 网络 / file://* / 通配'
);
check(
  '+ 宿主消费契约文档引用策略常量（C5 文档一致性）',
  contractDoc.includes('allow-scripts') && contractDoc.includes("default-src 'none'") && contractDoc.includes('validatePreviewPath'),
  '契约文档与策略文件口径一致'
);

const fails = results.filter((r) => !r.ok);
console.log(`\n结果: ${results.length - fails.length}/${results.length} 通过${fails.length ? '，失败 ' + fails.length : ''}`);
process.exit(fails.length ? 1 : 0);
