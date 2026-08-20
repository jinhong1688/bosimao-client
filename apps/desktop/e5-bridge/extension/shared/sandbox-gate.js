/**
 * deny-write 通用路径判官（E5.4，D1 落案：文件路径语义，只拦路径类参数）。
 * UMD：Node require（MCP 侧完整 fs 链）/ 浏览器 importScripts（扩展 SW 无 fs → 字符串归一化 + 前缀比对）双兼容。
 *
 * 职责（方案 §2.2 四步链）：
 *   第 1 步 realpath 归一 → 复用 upload-whitelist.js 现有链 T1-T8（normalizeWin32→拒 UNC/设备路径→拒 8.3 短名→realpath→小写），不重写
 *   第 2 步 no_access 硬拒 → 命中 .ssh/.gnupg 路径规则 → 拒绝（code:'no_access'，不进人审、不进备份）
 *   第 3 步 白名单命中     → file_rules[].type=inherit_user 前缀命中 → auto_grant:true → 放行（审计日志断言）
 *   第 4 步 白名单外       → code:'needs_confirm'（default_action:deny_write 语义：不放行，由五门链写人审兜底）
 *
 * 规则表展开（N4）：Node 侧 process.env 展开 %USERPROFILE%/%LOCALAPPDATA%/%APPDATA%/%TEMP% + realpath 归一；
 * 扩展 SW 侧无 process.env/fs——由 MCP 经 bridge_set_sandbox_rules 下发【已展开规则表】，扩展只做前缀比对
 * （对齐 upload-whitelist.js N4 双端模式）。
 *
 * $RECYCLE.BIN 特殊条目（方案 §1.4 #2）：位于每卷根目录（如 C:\$RECYCLE.BIN），卷根不可枚举白名单——
 * 以 *:\$RECYCLE.BIN\** 语义 + realpath 校验实现（正则匹配，不在标准模板表内）。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./upload-whitelist.js'));
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.sandboxGate = factory(globalThis.BosimaoShared.uploadWhitelist);
  }
})(typeof self !== 'undefined' ? self : this, function (uw) {
  'use strict';

  /** 是否运行在 Node（有 fs）——扩展侧 SW 无 process/fs */
  function hasFs() {
    return typeof process !== 'undefined' && process.versions && !!process.versions.node;
  }

  /** 环境变量展开（%TEMP%/%USERPROFILE%/%LOCALAPPDATA%/%APPDATA%）。env 缺省用 process.env（Node）或空对象（SW，规则由 MCP 下发） */
  function envOf(env) {
    const e = env || (typeof process !== 'undefined' && process.env ? process.env : {});
    const user = e.USERPROFILE || '';
    const local = e.LOCALAPPDATA || (user ? user + '\\AppData\\Local' : '');
    const roaming = e.APPDATA || (user ? user + '\\AppData\\Roaming' : '');
    const tmp = e.TEMP || e.TMP || (local ? local + '\\Temp' : '');
    return {
      USERPROFILE: user, LOCALAPPDATA: local, APPDATA: roaming, TEMP: tmp,
      _raw: e,
    };
  }

  /** 单条路径模板展开：%VAR% 替换 → 剥离尾部 ** 递归标记 → win32 归一化 → 小写。展开后为空/非法返回 null */
  function expandPathTemplate(tpl, envMap) {
    if (typeof tpl !== 'string' || !tpl.trim()) return null;
    let s = tpl.trim();
    // 只展开已知四变量（防任意 env 注入）
    s = s.replace(/%USERPROFILE%/gi, envMap.USERPROFILE);
    s = s.replace(/%LOCALAPPDATA%/gi, envMap.LOCALAPPDATA);
    s = s.replace(/%APPDATA%/gi, envMap.APPDATA);
    s = s.replace(/%TEMP%/gi, envMap.TEMP);
    s = s.replace(/\\?\*\*$/i, ''); // 剥离尾部 **（recursive 标记，前缀语义由 isUnder 实现）
    const norm = uw.normalizeWin32(s);
    if (!norm) return null;
    return norm.toLowerCase();
  }

  /**
   * 展开规则表（Node 侧：env 展开 + realpath 归一；SW 侧：仅 env 展开 + 字符串归一——SW 用 MCP 下发的已展开表）。
   * 返回 { fileRules: [{ path(小写), source, raw }], noAccessRules: [{ path(小写), source, raw }] }。
   * file_rules_user：环境变量 BOSIMAO_SANDBOX_USER_RULES（JSON 数组）注入（N4，对齐 BOSIMAO_UPLOAD_DIR 模式，默认空）。
   */
  function expandRules(rules, env) {
    const envMap = envOf(env);
    const out = { fileRules: [], noAccessRules: [] };
    if (!rules || typeof rules !== 'object') return out;

    let userRules = [];
    if (Array.isArray(rules.file_rules_user)) userRules = rules.file_rules_user.slice();
    if (envMap._raw && typeof envMap._raw.BOSIMAO_SANDBOX_USER_RULES === 'string' && envMap._raw.BOSIMAO_SANDBOX_USER_RULES.trim()) {
      try {
        const parsed = JSON.parse(envMap._raw.BOSIMAO_SANDBOX_USER_RULES);
        if (Array.isArray(parsed)) userRules = userRules.concat(parsed);
      } catch (e) { /* 非法 JSON 忽略（调用方审计） */ }
    }

    const all = (rules.file_rules || []).concat(userRules);
    for (const r of all) {
      if (!r || typeof r !== 'object') continue;
      if (r.platform && r.platform !== 'win32') continue;
      if (r.type !== 'inherit_user') continue;
      let p = expandPathTemplate(r.path, envMap);
      if (!p) continue;
      // Node 侧 realpath 归一（防 junction 指向白名单目录外；目录不存在则回退字符串归一——写入侧再对目标 realpath）
      if (hasFs() && !/^[a-z]:\\\$recycle\.bin$/.test(p)) {
        let real = null;
        try { real = require('node:fs').realpathSync.native(p); } catch (e) { /* 目录不存在，保持归一路径 */ }
        if (real) p = real.toLowerCase();
      }
      out.fileRules.push({ path: p.replace(/\\+$/, ''), source: r.source || 'unknown', raw: r.path });
    }

    for (const r of (rules.no_access_rules || [])) {
      if (!r || typeof r !== 'object') continue;
      if (r.platform && r.platform !== 'win32') continue;
      if (r.type !== 'no_access') continue;
      const p = expandPathTemplate(r.path, envMap);
      if (!p) continue;
      out.noAccessRules.push({ path: p.replace(/\\+$/, ''), source: r.source || 'unknown', raw: r.path });
    }
    return out;
  }

  /** no_access 前缀判定（大小写不敏感）：path 命中任一规则目录 → 硬拒 */
  function judgeNoAccess(filePath, noAccessRules) {
    if (!filePath || !Array.isArray(noAccessRules)) return { ok: true };
    const p = String(filePath).toLowerCase();
    for (let i = 0; i < noAccessRules.length; i++) {
      if (uw.isUnder(p, noAccessRules[i].path)) {
        return { ok: false, code: 'no_access', rule: noAccessRules[i].path, reason: `凭据目录硬禁（命中 no_access 规则 ${noAccessRules[i].source || ''}），不允许访问。` };
      }
    }
    return { ok: true };
  }

  /** $RECYCLE.BIN 特殊条目（方案 §1.4 #2）：*:\$RECYCLE.BIN\** 语义 */
  function isRecycleBin(p) {
    return /^[a-z]:\\\$recycle\.bin(\\|$)/.test(String(p).toLowerCase());
  }

  /** file_rules 白名单前缀命中 → 返回命中规则或 null（$RECYCLE.BIN 特殊处理） */
  function matchFileRule(p, fileRules) {
    for (let i = 0; i < fileRules.length; i++) {
      if (uw.isUnder(p, fileRules[i].path)) return fileRules[i];
    }
    if (isRecycleBin(p)) return { path: '$RECYCLE.BIN', source: 'tsbx-align', raw: '$RECYCLE.BIN' };
    return null;
  }

  /** T1-T3 字符串归一（复用 upload-whitelist 导出函数，不重写逻辑）：返回 {ok} 或 {ok:false,code,reason} */
  function normStr(filePath) {
    const norm = uw.normalizeWin32(filePath);
    if (!norm) return { ok: false, code: 'relative', reason: '仅支持本机绝对路径（盘符 C:\\ 开头），相对路径/设备路径（\\\\?\\）拒绝' };
    if (norm.startsWith('\\\\')) return { ok: false, code: 'unc', reason: '不支持 UNC/网络路径' };
    if (uw.containsShortName(norm)) return { ok: false, code: 'shortname', reason: '路径包含 8.3 短名（~），请使用完整路径' };
    return { ok: true, path: norm };
  }

  /**
   * 四步链（Node 侧完整链；SW 侧字符串链）。
   * ctx = { rules（expandRules 输出）, mode:'node'|'sw' }
   * 返回：
   *   { ok:true, code:'auto_grant', path, rule }                       白名单命中（auto_grant 放行）
   *   { ok:false, code:'no_access'|'invalid'|'sensitive'|..., reason } 硬拒（no_access 优先于敏感词表判定——单一判断点）
   *   { ok:false, code:'needs_confirm', reason }                       白名单外（deny_write 默认不放行，由五门链写人审兜底）
   */
  function judgeWritePath(filePath, ctx) {
    ctx = ctx || {};
    const rules = ctx.rules || { fileRules: [], noAccessRules: [] };
    // mode:'sw' 强制字符串链（扩展 SW 无 fs / 纯路径语义单测）；缺省按运行环境自动选择
    const fsMod = (hasFs() && ctx.mode !== 'sw') ? require('node:fs') : null;

    // 第 1 步：字符串归一（T1-T3）
    const s = normStr(filePath);
    if (!s.ok) return s;

    // 第 2 步：no_access 优先于敏感词表判定（方案 §1.6 单一判断点：词表兜文件名，no_access 兜路径）
    const na1 = judgeNoAccess(s.path, rules.noAccessRules);
    if (!na1.ok) return na1;
    const sHit = uw.hitUploadSensitive(s.path);
    if (sHit) return { ok: false, code: 'sensitive', reason: `敏感文件已硬拦截（命中「${sHit}」），不允许自动执行。` };

    if (fsMod) {
      // Node 侧：realpath 后再判 no_access + 敏感词（防 junction 指向 .ssh/.gnupg/凭据文件）
      let real;
      try { real = fsMod.realpathSync.native(s.path); } catch (e) { return { ok: false, code: 'not-exists', reason: '文件不存在或不可访问' }; }
      const realLower = real.toLowerCase();
      const na2 = judgeNoAccess(realLower, rules.noAccessRules);
      if (!na2.ok) return na2;
      const realHit = uw.hitUploadSensitive(realLower);
      if (realHit) return { ok: false, code: 'sensitive', reason: `敏感文件已硬拦截（命中「${realHit}」），不允许自动执行。` };
      // 第 3 步：白名单命中（realpath 后前缀比对）→ auto_grant
      const rule = matchFileRule(realLower, rules.fileRules);
      if (rule) return { ok: true, code: 'auto_grant', path: real, rule: { path: rule.path, source: rule.source } };
      // 第 4 步：白名单外 → needs_confirm（default_action:deny_write）
      return { ok: false, code: 'needs_confirm', reason: '路径不在可写白名单内（default_action=deny_write），需人工确认。' };
    }

    // SW 侧字符串链（MCP 下发已展开规则表，前缀比对；no_access 已在上方字符串侧判定）
    const ruleSw = matchFileRule(s.path.toLowerCase(), rules.fileRules);
    if (ruleSw) return { ok: true, code: 'auto_grant', path: s.path, rule: { path: ruleSw.path, source: ruleSw.source } };
    return { ok: false, code: 'needs_confirm', reason: '路径不在可写白名单内（default_action=deny_write），需人工确认。' };
  }

  return {
    judgeWritePath,
    expandRules,
    expandPathTemplate,
    judgeNoAccess,
    isRecycleBin,
    matchFileRule,
  };
});
