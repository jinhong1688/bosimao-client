/**
 * 凭据/敏感信息遮罩（P5-① 凭据不落盘 / 日志脱敏）。
 * UMD：Node require / 浏览器 importScripts 双兼容（浏览器挂 globalThis.BosimaoShared.mask）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.mask = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SENSITIVE_KEYS = /(cookie|cookies|password|passwd|secret|token|apikey|api_key|access[_-]?key|authorization|credential|session[_-]?id|private[_-]?key|refresh[_-]?token)/i;

  /** 对字符串遮罩：保留前 4 + 尾 2 */
  function maskSecret(v) {
    if (v == null) return v;
    const s = String(v);
    if (s.length <= 8) return '****';
    return s.slice(0, 4) + '****' + s.slice(-2);
  }

  /** 递归遮罩对象中的敏感字段值 */
  function maskObject(obj) {
    if (obj == null || typeof obj !== 'object') return obj;
    const out = Array.isArray(obj) ? [] : {};
    for (const k of Object.keys(obj)) {
      const v = obj[k];
      if (SENSITIVE_KEYS.test(k) && typeof v === 'string' && v.length > 4) {
        out[k] = maskSecret(v);
      } else if (v && typeof v === 'object') {
        out[k] = maskObject(v);
      } else {
        out[k] = v;
      }
    }
    return out;
  }

  /** 从任意文本中剥离常见长 token/敏感键值 */
  function maskText(text) {
    if (typeof text !== 'string') return text;
    return text
      .replace(/(eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,})/g, (m) => maskSecret(m))
      .replace(/([A-Za-z0-9+/=]{24,})/g, (m) => maskSecret(m))
      .replace(/(password|passwd|token|secret|apikey)(["']?\s*[:=]\s*["']?)([^\s"',;]+)/gi, (m, k, sep, v) => k + sep + maskSecret(v));
  }

  return { maskSecret, maskObject, maskText, SENSITIVE_KEYS };
});
