/**
 * 频率上限（P5-④ 硬指标，实测生效）：token bucket 按站点计数。
 *  读 ≤30/分/站点；写 ≤6/分/站点；写间隔 ≥5s 且 ±30% 随机抖动。
 */
'use strict';

const { RATE_LIMIT } = require('../extension/shared/constants.js');

const READ_TOKENS = RATE_LIMIT.READ_PER_MIN;
const WRITE_TOKENS = RATE_LIMIT.WRITE_PER_MIN;
const WRITE_MIN_INTERVAL_MS = RATE_LIMIT.WRITE_MIN_INTERVAL_MS;
const JITTER_RANGE = RATE_LIMIT.JITTER_RANGE;

class Bucket {
  constructor(capacity) {
    this.capacity = capacity;
    this.tokens = capacity;
    this.lastRefill = Date.now();
  }
  refill() {
    const now = Date.now();
    const elapsedMin = (now - this.lastRefill) / 60000;
    this.tokens = Math.min(this.capacity, this.tokens + elapsedMin * this.capacity);
    this.lastRefill = now;
  }
  tryTake() {
    this.refill();
    if (this.tokens >= 1) {
      this.tokens -= 1;
      return { ok: true };
    }
    return { ok: false, waitMs: Math.ceil((1 - this.tokens) / (this.capacity / 60000)) };
  }
}

class RateLimiter {
  constructor() {
    this.read = new Map(); // origin → Bucket
    this.write = new Map();
    this.lastWrite = new Map(); // origin → ts
  }

  originOf(url) {
    try { return new URL(url).origin; } catch { return 'unknown'; }
  }

  /** 预检（工具调用入口调用）。kind: 'read' | 'write' */
  check(kind, url) {
    const origin = this.originOf(url);
    if (kind === 'write') return this.checkWrite(origin);
    return this.checkRead(origin);
  }

  checkRead(origin) {
    if (!this.read.has(origin)) this.read.set(origin, new Bucket(READ_TOKENS));
    const b = this.read.get(origin);
    const r = b.tryTake();
    return { ok: r.ok, kind: 'read', origin, waitMs: r.waitMs || 0 };
  }

  checkWrite(origin) {
    if (!this.write.has(origin)) this.write.set(origin, new Bucket(WRITE_TOKENS));
    const b = this.write.get(origin);
    const r = b.tryTake();
    if (!r.ok) return { ok: false, kind: 'write', origin, waitMs: r.waitMs, reason: '写频率超限（≤6/分）' };

    // 写间隔 ≥5s ±30% 抖动
    const last = this.lastWrite.get(origin) || 0;
    const now = Date.now();
    // 每次调用随机抖动基准：interval * (0.7 + random*0.6)
    const jittered = WRITE_MIN_INTERVAL_MS * (0.7 + Math.random() * JITTER_RANGE);
    const nextAllowed = last + jittered;
    if (now < nextAllowed) {
      const wait = Math.ceil(nextAllowed - now);
      return { ok: false, kind: 'write', origin, waitMs: wait, reason: `写间隔未到（需等待 ${wait}ms，含抖动）` };
    }
    this.lastWrite.set(origin, now);
    return { ok: true, kind: 'write', origin, waitMs: 0 };
  }

  stats() {
    const now = Date.now();
    const s = {};
    for (const [o, b] of this.read) {
      s[o] = s[o] || {};
      s[o].readTokens = Math.max(0, b.tokens).toFixed(1);
    }
    for (const [o, b] of this.write) {
      s[o] = s[o] || {};
      s[o].writeTokens = Math.max(0, b.tokens).toFixed(1);
    }
    for (const [o, ts] of this.lastWrite) {
      s[o] = s[o] || {};
      s[o].lastWriteAgeMs = now - ts;
    }
    return s;
  }
}

module.exports = { RateLimiter, Bucket };
