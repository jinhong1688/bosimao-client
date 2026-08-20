/**
 * 站点白名单（域 glob）。P5-⑤：每次操作前校验 tab 的 location.origin ∈ 白名单。
 * UMD：Node require / 浏览器 importScripts 双兼容（浏览器挂 globalThis.BosimaoShared.whitelist）
 *
 * 匹配规则：
 *  - 精确域：'example.com' → 匹配 example.com 及其任意子域
 *  - 通配子域：'*.example.com' → 匹配子域与裸域
 *  - 端口可带：'127.0.0.1:*' → 匹配任意端口；'localhost' 同理
 *  - 条目可带 'https://' 前缀限定 scheme
 *
 * MVP 初始清单：本地测试站点 + example.com 公开测试页。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.whitelist = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const DEFAULT_WHITELIST = [
    '127.0.0.1:*',
    'localhost:*',
    'example.com',
    '*.example.com',
  ];

  /** 单条模式编译 → 匹配函数 */
  function compile(pattern) {
    let p = String(pattern).trim().toLowerCase();
    let scheme = null;
    const mScheme = p.match(/^(https?):\/\/(.+)$/);
    if (mScheme) {
      scheme = mScheme[1];
      p = mScheme[2];
    }
    const isSubdomainWildcard = p.startsWith('*.');
    const bare = isSubdomainWildcard ? p.slice(2) : p;

    let hostname = bare;
    let port = null;
    if (bare.includes(':*')) {
      hostname = bare.slice(0, -2);
      port = '*';
    } else if (bare.includes(':')) {
      const idx = bare.lastIndexOf(':');
      hostname = bare.slice(0, idx);
      port = bare.slice(idx + 1);
    }

    return function (origin) {
      if (!origin) return false;
      const o = String(origin).toLowerCase();
      if (scheme && !o.startsWith(scheme + '://')) return false;
      let url;
      try { url = new URL(o); } catch (e) { return false; }
      if (scheme && url.protocol !== scheme + ':') return false;
      const h = url.hostname;
      const pt = url.port || (url.protocol === 'https:' ? '443' : '80');
      if (port && port !== '*' && pt !== port) return false;
      if (isSubdomainWildcard) {
        return h === bare || h.endsWith('.' + bare);
      }
      return h === hostname || h.endsWith('.' + hostname);
    };
  }

  /** 白名单管理器（支持运行时替换清单） */
  function Whitelist(patterns) {
    this.set(patterns || DEFAULT_WHITELIST);
  }
  Whitelist.prototype.set = function (patterns) {
    this.patterns = (patterns || []).map(function (p) {
      return { raw: p, match: compile(p) };
    });
  };
  Object.defineProperty(Whitelist.prototype, 'patternsRaw', {
    get: function () { return this.patterns.map(function (p) { return p.raw; }); },
  });
  Whitelist.prototype.isAllowed = function (origin) {
    if (!origin) return false;
    return this.patterns.some(function (p) { return p.match(origin); });
  };

  return { Whitelist, DEFAULT_WHITELIST, compile };
});
