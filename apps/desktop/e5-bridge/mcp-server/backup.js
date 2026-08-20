/**
 * 修改备份模块（E5.4，D4 五要素，N1 落案：宿主 = MCP server 侧——Node 有 fs，扩展 SW 无 fs）。
 *
 * 五要素：
 *   ① 位置   BOSIMAO_DATA_DIR\.modify_backup\（缺省 %LOCALAPPDATA%\bosimao\e5\.modify_backup\）
 *   ② 命名   SHA256(原路径小写).<YYYYMMDDTHHMMSS>.<vN>.bak + meta/<同名>.json
 *            同名原文件多次覆盖 = 同 hash 前缀 + 递增版本号 v1/v2
 *   ③ 配额   100MB（modify_backup_max_size）LRU：总字节超限 → 按 mtime 淘汰最旧（先删 .bak 再删 meta）
 *   ④ 会话绑定 meta.sessionId 记录备份所属会话；跨会话恢复（sessionId ≠ 备份会话）→ needs_confirm（强制人审）
 *   ⑤ 恢复   file_restore MCP 工具调用本模块 restore（状态机见下）
 *
 * 状态机（§3.4）：
 *   写操作（白名单内路径）→ ① 原文件存在？→ 是：复制到 .modify_backup 并写 meta（备份成功才允许变更）
 *   → ② 备份成功？→ 是：执行写/删除；否：抛错（code:'backup-failed'）
 *   → ③ 恢复：restore → 校验 meta.hash === 当前文件 hash？（若文件仍在）→ ④ 复制备份到原路径 → 恢复后 hash 相等断言
 *
 * 负向保护：备份目录自身 no_access+realpath 保护由调用方（sandbox-gate）保证——.modify_backup 不出现在
 * 上传/恢复路径之外；restore 目标必须等于 meta.sourcePath（原位置恢复，防任意路径覆盖）。
 */
'use strict';

const crypto = require('node:crypto');
const fs = require('node:fs');
const path = require('node:path');

/** 文件 SHA-256（内容 hash，恢复后相等断言用） */
function sha256File(file) {
  const buf = fs.readFileSync(file);
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** 路径 hash：SHA-256(原绝对路径小写)（命名前缀；Windows 大小写不敏感） */
function pathHash(p) {
  return crypto.createHash('sha256').update(String(p).toLowerCase()).digest('hex');
}

/** 时间戳 YYYYMMDDTHHMMSS（本地时间，命名用） */
function stampNow() {
  const d = new Date();
  const p = (n) => String(n).padStart(2, '0');
  return `${d.getFullYear()}${p(d.getMonth() + 1)}${p(d.getDate())}T${p(d.getHours())}${p(d.getMinutes())}${p(d.getSeconds())}`;
}

class ModifyBackup {
  /**
   * @param {string} dir      .modify_backup 根目录
   * @param {number} maxBytes 配额（缺省 104857600 = 100MB）
   */
  constructor(dir, maxBytes) {
    this.dir = dir;
    this.metaDir = path.join(dir, 'meta');
    this.maxBytes = maxBytes || 104857600;
    fs.mkdirSync(this.metaDir, { recursive: true });
  }

  /**
   * 备份源文件（状态机 ①②：备份成功才允许变更——失败抛错由调用方阻断写入）。
   * 返回 { backupId, file, meta }；源不存在/非文件返回 null。
   */
  backupFile(sourcePath, sessionId) {
    let st;
    try { st = fs.statSync(sourcePath); } catch (e) { return null; }
    if (!st.isFile()) return null;
    const hash = pathHash(sourcePath);
    const list = this.listBackups(sourcePath);
    const version = list.length + 1;
    const name = `${hash}.${stampNow()}.v${version}.bak`;
    const file = path.join(this.dir, name);
    try {
      fs.copyFileSync(sourcePath, file);
    } catch (e) {
      throw new Error(`备份失败（${e.message}），已阻断写入`);
    }
    const meta = {
      backupId: name,
      sessionId: sessionId || null,
      sourcePath: String(sourcePath).toLowerCase(),
      contentHash: sha256File(file),   // 备份内容 hash（恢复后断言 = 原文件内容）
      createdAt: new Date().toISOString(),
      version,
      size: st.size,
    };
    fs.writeFileSync(path.join(this.metaDir, `${name}.json`), JSON.stringify(meta, null, 2));
    this.evict(); // 新备份后触发配额淘汰
    return { backupId: name, file, meta };
  }

  /** 列出某路径的全部备份版本（按版本号升序） */
  listBackups(sourcePath) {
    const src = String(sourcePath).toLowerCase();
    const out = [];
    let names;
    try { names = fs.readdirSync(this.metaDir); } catch (e) { return out; }
    for (const f of names) {
      if (!f.endsWith('.json')) continue;
      try {
        const meta = JSON.parse(fs.readFileSync(path.join(this.metaDir, f), 'utf8'));
        if (meta.sourcePath === src) out.push(meta);
      } catch (e) { /* meta 损坏跳过 */ }
    }
    return out.sort((a, b) => a.version - b.version);
  }

  /** 配额 LRU（要素 ③）：总字节 > maxBytes → 按 mtime 淘汰最旧（先 .bak 后 meta）。返回淘汰后总字节 */
  evict() {
    const files = [];
    let total = 0;
    let names;
    try { names = fs.readdirSync(this.dir); } catch (e) { return 0; }
    for (const f of names) {
      const fp = path.join(this.dir, f);
      let st;
      try { st = fs.statSync(fp); } catch (e) { continue; }
      if (!st.isFile()) continue;
      files.push({ file: f, size: st.size, mtime: st.mtimeMs });
      total += st.size;
    }
    files.sort((a, b) => a.mtime - b.mtime);
    while (total > this.maxBytes && files.length > 0) {
      const oldest = files.shift();
      total -= oldest.size;
      try { fs.unlinkSync(path.join(this.dir, oldest.file)); } catch (e) { /* ignore */ }
      try { fs.unlinkSync(path.join(this.metaDir, `${oldest.file}.json`)); } catch (e) { /* ignore */ }
    }
    return total;
  }

  /** 当前备份总字节 */
  currentBytes() {
    let total = 0;
    let names;
    try { names = fs.readdirSync(this.dir); } catch (e) { return 0; }
    for (const f of names) {
      try { total += fs.statSync(path.join(this.dir, f)).size; } catch (e) { /* ignore */ }
    }
    return total;
  }

  /**
   * 恢复（状态机 ③④）：
   *  - 跨会话（meta.sessionId ≠ 当前 sessionId 且未 allowCrossSession）→ needs_confirm（强制人审）
   *  - 目标必须等于 meta.sourcePath（原位置恢复；防任意路径覆盖）
   *  - 恢复前若目标存在 → 先备份当前内容（覆盖可回滚；备份失败则阻断恢复）
   *  - 恢复后返回备份内容 hash（调用方断言与备份 meta.contentHash 相等）
   * 返回 { ok:true, hash, meta } 或 { ok:false, code, reason }
   */
  restore({ backupId, targetPath, sessionId, allowCrossSession }) {
    const bakFile = path.join(this.dir, backupId);
    if (!fs.existsSync(bakFile)) return { ok: false, code: 'not-found', reason: '备份不存在' };
    let meta;
    try { meta = JSON.parse(fs.readFileSync(path.join(this.metaDir, `${backupId}.json`), 'utf8')); }
    catch (e) { return { ok: false, code: 'meta-corrupt', reason: '备份元数据损坏' }; }
    // 会话绑定（要素 ④）：跨会话强制人审
    if (sessionId && meta.sessionId && meta.sessionId !== sessionId && !allowCrossSession) {
      return { ok: false, code: 'needs_confirm', reason: `跨会话恢复需人工确认（备份会话 ${meta.sessionId} ≠ 当前会话 ${sessionId}）。` };
    }
    // 目标必须等于原备份路径（原位置恢复）
    if (String(targetPath).toLowerCase() !== meta.sourcePath) {
      return { ok: false, code: 'outside', reason: '恢复目标必须等于原备份路径（防任意路径覆盖）。' };
    }
    // 恢复前备份目标当前内容（覆盖可回滚；目标不存在=删除场景，跳过）
    if (fs.existsSync(targetPath)) {
      this.backupFile(targetPath, sessionId || meta.sessionId);
    }
    try {
      fs.mkdirSync(path.dirname(targetPath), { recursive: true });
      fs.copyFileSync(bakFile, targetPath);
    } catch (e) {
      return { ok: false, code: 'restore-failed', reason: `恢复失败：${e.message}` };
    }
    const hash = sha256File(targetPath);
    return { ok: true, hash, meta };
  }
}

module.exports = { ModifyBackup, sha256File, pathHash };
