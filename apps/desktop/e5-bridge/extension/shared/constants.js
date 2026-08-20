/* global self */
/**
 * 波斯猫 E5 Chrome 桥接 · 全局常量（UMD：Node require / 浏览器 importScripts 双兼容）
 * 浏览器侧挂载到 globalThis.BosimaoShared.constants
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory(require('./protocol.js'));
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.constants = factory(null);
  }
})(typeof self !== 'undefined' ? self : this, function (protocol) {
  'use strict';

  const HOST_NAME = 'com.bosimao.bridge';
  const EXTENSION_ID = 'elnmjeahekoofhdfjdbmbkidejihefbe';
  const LOCKFILE_NAME = 'bridge.lock';
  const HOST_MANIFEST_NAME = 'com.bosimao.bridge.json';
  // 双字段协议版本（E5.2 收敛，禁独立定义）：Node 侧单一来源 = protocol.js；
  // 浏览器侧（SW）无 CommonJS，内联同值——scripts/version-check.js 断言两者一致，防漂移。
  const EXTENSION_HOST_PROTOCOL_VERSION = protocol ? protocol.EXTENSION_HOST_PROTOCOL_VERSION : 2;
  const HOST_SERVER_PROTOCOL_VERSION = protocol ? protocol.HOST_SERVER_PROTOCOL_VERSION : 2;

  // native messaging 帧上限参考（Chrome：host→extension 单帧 1MB 出方向）
  const NATIVE_FRAME_MAX = 1024 * 1024;
  // MCP server 应答帧 guard（MVP 不实现分片，超限报错，记录已知坑）
  const RESPONSE_FRAME_GUARD = 900 * 1024;

  // 频率上限（P5 硬指标）
  const RATE_LIMIT = {
    READ_PER_MIN: 30,
    WRITE_PER_MIN: 6,
    WRITE_MIN_INTERVAL_MS: 5000,
    JITTER_RANGE: 0.6,
  };

  // 熔断特征词（页面文本/URL 命中即熔断）。
  // 注意：信号要足够特异，避免正常页面含"风控/风险"字样误触发（已知坑）。
  // 采用强信号：验证码/captcha/安全验证/异常登录/账号异常/操作频繁等。
  const CIRCUIT = {
    TRIP_SIGNALS: [
      '验证码', 'captcha', '安全验证', '异常登录', '账号异常',
      '操作频繁', '请稍后再试', 'rate limit', 'too many requests',
      'device verification', 'account suspended', 'device not recognized',
    ],
    COOLDOWN_MS: 60 * 1000,
  };

  const HIGH_RISK_WORDS = [
    '改价', '调价', '批量', '退款', '支付', '付款', '转账', '删除', '下架', '关店',
    '清仓', '提现', '申诉', '发布违规', 'price', 'refund', 'pay', 'transfer',
    'delete', 'batch', 'close', 'withdraw',
  ];

  return {
    HOST_NAME, EXTENSION_ID, LOCKFILE_NAME, HOST_MANIFEST_NAME,
    EXTENSION_HOST_PROTOCOL_VERSION, HOST_SERVER_PROTOCOL_VERSION,
    NATIVE_FRAME_MAX, RESPONSE_FRAME_GUARD,
    RATE_LIMIT, CIRCUIT, HIGH_RISK_WORDS,
  };
});
