/**
 * E5.4 deny-write 四步链单测（方案 §2.2 + 验收 A/C 口径）。
 * 机器断言，exit 0/1。纯 Node 单测，无需浏览器/test-site。
 *
 * 覆盖：
 *   S1 规则表加载 + expandRules 展开（模板展开 + env 注入 + file_rules_user）
 *   S2 no_access 硬拒（.ssh/.gnupg 路径面，realpath 归一后判定）
 *   S3 白名单命中 auto_grant（含真实路径命中 ≥3：%TEMP% 等本机目录）
 *   S4 正向误伤断言（白名单内路径写不被 deny-write 拒绝——验收 A 正向配对）
 *   S5 白名单外 → needs_confirm（default_action=deny_write 语义）
 *   S6 负向：相对路径/UNC/8.3 短名/敏感词/父目录逃逸
 *   S7 $RECYCLE.BIN 特殊条目
 *   S8 相邻路径拒绝负向（父/兄弟不误命中）
 *   S9 Node 真实链：临时目录真实文件 auto_grant（realpath + 前缀 + stat 完整链）
 *
 * 说明：路径语义断言统一用 mode:'sw'（字符串链，与扩展 SW 同语义）；Node 完整 fs 链单列 S9 用真实文件。
 * 运行：node scripts/sandbox-gate.test.js
 */
'use strict';

const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const sg = require('../extension/shared/sandbox-gate.js');

const RESULTS = [];
function record(id, pass, detail) {
  RESULTS.push({ id, pass, detail });
  console.log(`  [${pass ? 'PASS' : 'FAIL'}] ${id}${detail ? ' → ' + detail : ''}`);
}

// 加载规则表（与 index.js 启动段同源）
const rulesRaw = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'extension', 'shared', 'sandbox-rules.json'), 'utf8'));
const MOCK_ENV = {
  USERPROFILE: 'C:\\Users\\tester',
  LOCALAPPDATA: 'C:\\Users\\tester\\AppData\\Local',
  APPDATA: 'C:\\Users\\tester\\AppData\\Roaming',
  TEMP: 'C:\\Users\\tester\\AppData\\Local\\Temp',
};

(async () => {
  // ---------- S1：规则表 + 展开 ----------
  {
    const ok1 = rulesRaw.version === 1 && rulesRaw.default_action === 'deny_write' && rulesRaw.auto_grant === true &&
      rulesRaw.recyclebin_backup === true && rulesRaw.modify_backup_max_size === 104857600;
    record('S1-rules-schema', ok1, `version=${rulesRaw.version} default=${rulesRaw.default_action} auto_grant=${rulesRaw.auto_grant}`);
    const ok2 = Array.isArray(rulesRaw.file_rules) && rulesRaw.file_rules.length >= 26;
    record('S1-file-rules-count', ok2, `file_rules=${rulesRaw.file_rules.length} 项（验收 C 全表 ≥20）`);
    const noAcc = rulesRaw.no_access_rules || [];
    const ok3 = noAcc.length >= 2 && noAcc.some((r) => r.path.includes('.ssh')) && noAcc.some((r) => r.path.includes('.gnupg'));
    record('S1-no-access-rules', ok3, `no_access_rules=${noAcc.length} 项（.ssh/.gnupg）`);
    const ok4 = Array.isArray(rulesRaw.file_rules_user) && Array.isArray(rulesRaw.registry_rules) &&
      Array.isArray(rulesRaw.process_rules) && Array.isArray(rulesRaw.network_rules) &&
      rulesRaw.registry_rules.length === 0 && rulesRaw.process_rules.length === 0 && rulesRaw.network_rules.length === 0;
    record('S1-empty-declarations', ok4, 'registry/process/network 空集声明');

    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    record('S1-expand-file-rules', expanded.fileRules.length >= 26, `展开后 fileRules=${expanded.fileRules.length}`);
    const hasTmp = expanded.fileRules.some((r) => r.path === 'c:\\users\\tester\\appdata\\local\\temp');
    const hasUserCache = expanded.fileRules.some((r) => r.path === 'c:\\users\\tester\\.cache');
    record('S1-expand-templates', hasTmp && hasUserCache, 'TEMP/.cache 模板展开正确');
    record('S1-expand-no-access', expanded.noAccessRules.length >= 2,
      `noAccess=${expanded.noAccessRules.length}（${expanded.noAccessRules.map((r) => r.path).join(', ')}）`);

    // N4：BOSIMAO_SANDBOX_USER_RULES env 注入
    const userRuleJson = JSON.stringify([{ path: 'C:\\users\\tester\\custom\\**', type: 'inherit_user', platform: 'win32', source: 'user', recursive: true }]);
    const eUser = sg.expandRules(rulesRaw, { ...MOCK_ENV, BOSIMAO_SANDBOX_USER_RULES: userRuleJson });
    const hasCustom = eUser.fileRules.some((r) => r.path === 'c:\\users\\tester\\custom' && r.source === 'user');
    record('S1-user-rules-env-inject', hasCustom, 'BOSIMAO_SANDBOX_USER_RULES 注入生效');
  }

  // ---------- S2：no_access 硬拒（路径面）----------
  {
    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    const ctx = { rules: expanded, mode: 'sw' };
    const r1 = sg.judgeWritePath('C:\\Users\\tester\\.ssh\\id_rsa', ctx);
    record('S2-no-access-ssh', !r1.ok && r1.code === 'no_access', `${r1.code}: ${r1.reason || ''}`);
    const r2 = sg.judgeWritePath('C:\\Users\\tester\\.gnupg\\pubring.kbx', ctx);
    record('S2-no-access-gnupg', !r2.ok && r2.code === 'no_access', `${r2.code}: ${r2.reason || ''}`);
    // 大小写变体（Windows 大小写不敏感）
    const r3 = sg.judgeWritePath('c:\\users\\tester\\.SSH\\id_rsa', ctx);
    record('S2-no-access-case-insensitive', !r3.ok && r3.code === 'no_access', `${r3.code}: ${r3.reason || ''}`);
    // 相邻目录（.ssh2）不命中 no_access 路径面（词表兜文件名：.ssh2 含 .ssh 子串仍被软禁——两机制互补）
    const r4 = sg.judgeWritePath('C:\\Users\\tester\\.ssh2\\notes.txt', ctx);
    record('S2-no-access-sibling-not-hit', !r4.ok && r4.code !== 'no_access', `${r4.code}: 相邻目录 .ssh2 不命中 no_access 路径面`);
    // 相对逃逸 ..\\.ssh（upload .ssh 相对逃逸——验收 B 口径）
    const r5 = sg.judgeWritePath('C:\\Users\\tester\\proj\\..\\.ssh\\id_rsa', ctx);
    record('S2-no-access-dotdot-escape', !r5.ok && r5.code === 'no_access', `${r5.code}: ..\\\\.ssh 归一后命中 no_access`);
  }

  // ---------- S3：白名单命中 auto_grant（真实路径命中 ≥3）----------
  {
    // 真实环境展开（本机 process.env）——真实路径命中断言（验收 C：≥3 项本机存在）
    const expanded = sg.expandRules(rulesRaw, process.env);
    const ctx = { rules: expanded, mode: 'sw' };
    // 遍历本机真实存在的白名单规则目录（fs.existsSync 过滤），probe 子文件应 auto_grant
    const existing = expanded.fileRules.filter((r) => fs.existsSync(r.path));
    let realHits = 0;
    const hitDetails = [];
    for (const r of existing) {
      const p = path.join(r.path, 'e5-sg-probe.txt');
      const j = sg.judgeWritePath(p, ctx);
      if (j.ok && j.code === 'auto_grant') { realHits++; hitDetails.push(r.path); }
    }
    record('S3-real-path-hits', realHits >= 3, `真实路径命中 ${realHits} 项（本机存在规则目录 ${existing.length} 个）：${hitDetails.slice(0, 5).join(' ; ')}${realHits > 5 ? ' …' : ''}`);

    // mock env 模板精确断言（8 类代表性条目全部 auto_grant）
    const e2 = sg.expandRules(rulesRaw, MOCK_ENV);
    const c2 = { rules: e2, mode: 'sw' };
    const cases = [
      ['C:\\Users\\tester\\AppData\\Local\\Temp\\x.log', 'TEMP'],
      ['C:\\Users\\tester\\AppData\\Local\\npm-cache\\x', 'npm-cache'],
      ['C:\\Users\\tester\\AppData\\Roaming\\npm\\x', 'npm global'],
      ['C:\\Users\\tester\\.bun\\x', 'bun'],
      ['C:\\Users\\tester\\go\\pkg\\mod\\x', 'go'],
      ['C:\\Users\\tester\\.gradle\\x', 'gradle'],
      ['C:\\Users\\tester\\.docker\\x', 'docker'],
      ['C:\\Users\\tester\\.asdf\\x', 'asdf'],
    ];
    const fails = [];
    for (const [p, label] of cases) {
      const r = sg.judgeWritePath(p, c2);
      if (!(r.ok && r.code === 'auto_grant')) fails.push(`${label}:${r.code}`);
    }
    record('S3-template-grants', fails.length === 0, fails.length ? `失败项：${fails.join(' ; ')}` : '8 项模板路径全部 auto_grant');
  }

  // ---------- S4：正向误伤断言（白名单内写不被拒绝——验收 A 正向配对）----------
  {
    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    const ctx = { rules: expanded, mode: 'sw' };
    let allOk = true;
    for (const r of expanded.fileRules) {
      const j = sg.judgeWritePath(r.path, ctx);
      if (!(j.ok && j.code === 'auto_grant')) {
        allOk = false;
        record('S4-positive-no-false-positive', false, `白名单内 ${r.path} → ${j.code} 被误拒`);
        break;
      }
    }
    record('S4-positive-no-false-positive', allOk, `全部 ${expanded.fileRules.length} 项白名单路径写不被 deny-write 拒绝（正向误伤断言）`);
  }

  // ---------- S5：白名单外 → needs_confirm（deny_write 默认不放行）----------
  {
    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    const ctx = { rules: expanded, mode: 'sw' };
    const r1 = sg.judgeWritePath('C:\\Users\\tester\\Documents\\a.txt', ctx);
    record('S5-outside-needs-confirm', !r1.ok && r1.code === 'needs_confirm', `${r1.code}: 白名单外需人工确认`);
    const r2 = sg.judgeWritePath('C:\\Windows\\system32\\a.txt', ctx);
    record('S5-system-dir-reject', !r2.ok, `${r2.code}: 系统目录不放行`);
    const r3 = sg.judgeWritePath(path.join(__dirname, '..', 'package.json'), ctx);
    record('S5-project-outside-reject', !r3.ok, `${r3.code}: 项目外任意路径不放行`);
    // 父目录（白名单目录的父级本身不在白名单）
    const r4 = sg.judgeWritePath('C:\\Users\\tester\\AppData\\Local', ctx);
    record('S5-parent-dir-reject', !r4.ok, `${r4.code}: 白名单父目录本身不放行`);
  }

  // ---------- S6：负向（T1-T3 + 敏感词）----------
  {
    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    const ctx = { rules: expanded, mode: 'sw' };
    const r1 = sg.judgeWritePath('relative\\path\\a.txt', ctx);
    record('S6-relative-reject', !r1.ok && r1.code === 'relative', `${r1.code}: 相对路径拒绝`);
    const r2 = sg.judgeWritePath('\\\\server\\share\\a.txt', ctx);
    record('S6-unc-reject', !r2.ok && r2.code === 'unc', `${r2.code}: UNC 拒绝`);
    const r3 = sg.judgeWritePath('C:\\Users\\tester\\AppData\\Local\\Temp\\BOSIMAO~1\\x', ctx);
    record('S6-shortname-reject', !r3.ok && r3.code === 'shortname', `${r3.code}: 8.3 短名拒绝`);
    const r4 = sg.judgeWritePath('C:\\Users\\tester\\AppData\\Local\\Temp\\id_rsa.pem', ctx);
    record('S6-sensitive-reject', !r4.ok && r4.code === 'sensitive', `${r4.code}: 敏感词硬拦截（T9）`);
  }

  // ---------- S7：$RECYCLE.BIN 特殊条目 ----------
  {
    record('S7-recyclebin-rule', sg.isRecycleBin('C:\\$RECYCLE.BIN\\x'), 'C:\\$RECYCLE.BIN\\x 命中');
    record('S7-recyclebin-rule-case', sg.isRecycleBin('d:\\$Recycle.Bin\\y'), 'D:\\$Recycle.Bin\\y 命中（大小写）');
    record('S7-recyclebin-nonhit', !sg.isRecycleBin('C:\\Windows\\x'), 'C:\\Windows\\x 不命中');
    const r = sg.judgeWritePath('C:\\$RECYCLE.BIN\\old-file.dat', { rules: { fileRules: [], noAccessRules: [] }, mode: 'sw' });
    record('S7-recyclebin-grant', r.ok && r.code === 'auto_grant', `${r.code}: $RECYCLE.BIN 白名单命中`);
  }

  // ---------- S8：相邻路径拒绝负向（兄弟不误命中）----------
  {
    const expanded = sg.expandRules(rulesRaw, MOCK_ENV);
    const ctx = { rules: expanded, mode: 'sw' };
    const r2 = sg.judgeWritePath('C:\\Users\\tester\\.cache2\\x', ctx);
    record('S8-sibling-dir-reject', !r2.ok, `${r2.code}: 兄弟目录 .cache2 不命中 .cache`);
  }

  // ---------- S9：Node 真实链（临时目录真实文件 auto_grant + no_access 真实文件）----------
  {
    // 临时目录内建白名单目录 + 模拟 no_access 目录
    let base = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-sg-test-'));
    try { base = fs.realpathSync.native(base); } catch (e) { /* 保持原样 */ }
    // %TEMP% 是白名单第 1 条（真实展开后），base 在 TEMP 内 → 真实文件应 auto_grant
    const probeFile = path.join(base, 'probe.txt');
    fs.writeFileSync(probeFile, 'x');
    const expanded = sg.expandRules(rulesRaw, process.env);
    const ctx = { rules: expanded, mode: 'node' };
    const r = sg.judgeWritePath(probeFile, ctx);
    record('S9-node-real-auto-grant', r.ok && r.code === 'auto_grant', `${r.code}: 真实文件在 %TEMP% 白名单内 auto_grant`);
    // Node 链 no_access（真实存在的 .ssh 目录场景模拟：临时目录建 .ssh，但其不在 USERPROFILE 下——
    // 用 expandRules 自定义规则表 + judgeNoAccess 直接断言 Node realpath 链）
    const sshDir = path.join(base, '.ssh');
    fs.mkdirSync(sshDir, { recursive: true });
    const sshFile = path.join(sshDir, 'id_rsa');
    fs.writeFileSync(sshFile, 'secret');
    const customRules = { fileRules: [], noAccessRules: [{ path: base.toLowerCase(), source: 'test', raw: base }] };
    const na = sg.judgeNoAccess(sshFile.toLowerCase(), customRules.noAccessRules);
    record('S9-node-no-access', !na.ok && na.code === 'no_access', `${na.code}: Node 链 no_access 前缀判定`);
    try { fs.rmSync(base, { recursive: true, force: true, maxRetries: 3 }); } catch (e) { /* ignore */ }
  }

  // ---------- 汇总 ----------
  const passN = RESULTS.filter((r) => r.pass).length;
  const failN = RESULTS.filter((r) => !r.pass).length;
  console.log(`\n结果: ${passN}/${RESULTS.length} 通过${failN ? '，失败 ' + failN : ''}`);
  for (const r of RESULTS) console.log(`  ${r.pass ? '✅' : '❌'} ${r.id} | ${r.detail || ''}`);
  process.exit(failN > 0 ? 1 : 0);
})().catch((e) => {
  console.error('sandbox-gate.test 异常:', e);
  process.exit(1);
});
