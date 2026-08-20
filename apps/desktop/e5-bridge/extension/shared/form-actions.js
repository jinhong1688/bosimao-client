/**
 * 表单多样性操作注入函数（E5.3，§1.2.6：select/check/upload）。
 * UMD：Node require / 浏览器 importScripts 双兼容。
 *
 * 仅提供页面注入函数源字符串（自包含，在目标页文档上下文运行）：
 *  - SELECT_FN：select 元素按 value/label 选值，返回 { changed, value }（applied 核对用）
 *  - CHECK_FN：checkbox/radio 勾选/取消，返回 { applied, checked }
 * upload 不注入页面 JS——用 CDP DOM.setFileInputFiles 设文件（禁任意文件读取，仅白名单路径），
 * 自定义上传控件（点击弹选择器）不支持，返回中文提示请人工上传。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.formActions = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  /**
   * select 选值（v：option 的 value 或 label 文本）。
   * 返回 { changed, value }：changed=false 表示没找到目标选项（未应用）。
   */
  const SELECT_FN = `function selectOption(v) {
    var el = this;
    if (el.tagName !== 'SELECT') return { changed: false, value: null, reason: 'not-a-select' };
    var target = null;
    for (var i = 0; i < el.options.length; i++) {
      var opt = el.options[i];
      if (String(opt.value) === String(v) || opt.text === String(v)) { target = opt; break; }
    }
    if (!target) return { changed: false, value: el.value, reason: 'option-not-found' };
    el.value = target.value;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { changed: true, value: el.value };
  }`;

  /**
   * checkbox/radio 勾选/取消（v：true=勾选）。
   * 返回 { applied, checked }。
   */
  const CHECK_FN = `function setChecked(v) {
    var el = this;
    if (el.tagName !== 'INPUT' || (el.type !== 'checkbox' && el.type !== 'radio')) {
      return { applied: false, checked: false, reason: 'not-checkable' };
    }
    el.checked = v === true;
    el.dispatchEvent(new Event('change', { bubbles: true }));
    el.dispatchEvent(new Event('input', { bubbles: true }));
    return { applied: el.checked === (v === true), checked: el.checked };
  }`;

  /** 组装 select 注入表达式 */
  function selectExpression(value) {
    return `(${SELECT_FN})(${JSON.stringify(String(value == null ? '' : value))})`;
  }

  /** 组装 check 注入表达式 */
  function checkExpression(checked) {
    return `(${CHECK_FN})(${checked === true})`;
  }

  return { SELECT_FN, CHECK_FN, selectExpression, checkExpression };
});
