/**
 * 写操作人工确认门（P5-⑥）：写工具首次调用 → PENDING_CONFIRM + token；
 * 人工批准（browser_confirm approve=true）后才真正执行。
 * 高危词命中在扩展侧/本侧双重拦截，不进入确认流程（P5-⑥ 硬拦截）。
 */
'use strict';

const crypto = require('node:crypto');

class ConfirmGate {
  constructor() {
    this.pending = new Map(); // token → { method, params, ts, origin }
    this.TTL_MS = 5 * 60 * 1000;
  }

  /** 写操作需确认 → 返回 PENDING_CONFIRM 响应体 */
  require(method, params, url) {
    const token = crypto.randomBytes(16).toString('hex');
    this.pending.set(token, { method, params, ts: Date.now(), url });
    return {
      status: 'PENDING_CONFIRM',
      confirmToken: token,
      message: '写操作需人工确认。调用 browser_confirm 并携带 confirmToken，approve=true 后才会执行。',
      method,
    };
  }

  /** 批准/拒绝。返回 { ok, entry } 或 { ok:false, error } */
  resolve(token, approve) {
    if (!token) return { ok: false, error: '缺少 confirmToken' };
    const entry = this.pending.get(token);
    if (!entry) return { ok: false, error: 'confirmToken 无效或已过期' };
    this.pending.delete(token);
    if (approve !== true) {
      return { ok: false, approved: false, error: '人工拒绝该写操作' };
    }
    return { ok: true, approved: true, entry };
  }

  /** 供写工具重放：把 confirmToken 转成已批准执行（带 entry） */
  consume(token) {
    return this.resolve(token, true);
  }
}

module.exports = { ConfirmGate };
