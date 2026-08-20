/**
 * 高危写操作词表（P5-⑥ 硬拦截）：命中即拒绝，不进入人工确认流程。
 * UMD：Node require / 浏览器 importScripts 双兼容（浏览器挂 globalThis.BosimaoShared.highRisk）
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.highRisk = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const HIGH_RISK_WORDS = [
    // 价格/交易类
    '改价', '调价', '批量改价', '折扣', '满减设置',
    // 资金/退款/支付类
    '退款', '全额退款', '部分退款', '支付', '付款', '收款', '转账', '提现', '担保交易',
    // 删除/下架类
    '删除', '删除商品', '下架', '批量下架', '关店', '注销', '清空', '清仓', '停止服务',
    // 批量类
    '批量', '批量编辑', '批量发货',
    // 申诉/处罚类
    '申诉', '举报', '投诉', '违规处理',
    // 英文
    'price', 'refund', 'pay', 'transfer', 'delete', 'batch', 'close', 'withdraw',
    'settle', 'dispute', 'relist',
  ];

  /** 检测文本是否命中高危词，返回命中的词 */
  function hitHighRisk(text) {
    if (!text) return null;
    const t = String(text).toLowerCase();
    for (let i = 0; i < HIGH_RISK_WORDS.length; i++) {
      if (t.includes(HIGH_RISK_WORDS[i].toLowerCase())) return HIGH_RISK_WORDS[i];
    }
    return null;
  }

  return { HIGH_RISK_WORDS, hitHighRisk };
});
