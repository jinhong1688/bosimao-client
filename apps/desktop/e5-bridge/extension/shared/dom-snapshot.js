/**
 * DOM 第二路快照/受限选择器查询（E5.3，D6/D7/D8 落案）。
 * UMD：Node require（单测）/ 浏览器 importScripts（background.js SW）双兼容。
 *
 * 职责（纯函数 + 页面注入函数源字符串，不在 SW 外执行任何 JS）：
 *  - parseSelector：受限选择器语法解析（role/text/label/placeholder/testid/css/index，'|' 分隔），
 *    禁任意 JS（字符集白名单 + 表达式关键字拒绝）——D8/绕过路径⑦
 *  - COLLECT_FN：DOM 第二路快照页面注入函数（可见可交互节点 + xpath + 描述），SW 侧经
 *    DOM.performSearch(backquote xpath) → nodeId → describeNode → backendNodeId → d<seq> refs（§4.2）
 *  - QUERY_FN：受限选择器定位 + 轻量读值（attr/text/visible/enabled/value 五选一，D8），
 *    一次注入返回 定位 + 读值（读值复用定位注入，成本≈0）
 *
 * 页面注入函数自包含（无闭包依赖），只在目标页文档上下文运行，永不执行任意 JS。
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else if (typeof globalThis !== 'undefined') {
    globalThis.BosimaoShared = globalThis.BosimaoShared || {};
    globalThis.BosimaoShared.domSnapshot = factory();
  }
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const SELECTOR_KINDS = ['role', 'text', 'label', 'placeholder', 'testid', 'css', 'index'];
  // css 简写字符集白名单（防注入：禁 () ; {} 等表达式字符）
  const CSS_ALLOW = /^[A-Za-z0-9_\-.#:\[\]="' >,]+$/;
  // 表达式关键字/结构拒绝（禁任意 JS）
  const JS_FORBIDDEN = /[();{}`]|=>|\b(eval|function|return|new|import|await)\b/i;

  /**
   * 受限选择器解析。输入 'role:button|text:提交|index:2'。
   * 返回 { parts, css, index }；语法不支持/含表达式 → 抛中文错误。
   */
  function parseSelector(selector) {
    if (typeof selector !== 'string' || !selector.trim()) {
      throw new Error('选择器不能为空');
    }
    const parts = [];
    for (const segRaw of String(selector).split('|')) {
      const seg = segRaw.trim();
      if (!seg) throw new Error('选择器包含空段（检查连续的 |）');
      const m = seg.match(/^([a-zA-Z]+):(.*)$/);
      if (!m) throw new Error(`选择器语法不支持: ${seg}（支持 role/text/label/placeholder/testid/css/index，用 | 分隔）`);
      const kind = m[1].toLowerCase();
      const value = m[2];
      if (!SELECTOR_KINDS.includes(kind)) throw new Error(`选择器类型不支持: ${kind}`);
      if (kind !== 'index' && !value) throw new Error(`选择器「${kind}」缺少值`);
      if (kind === 'index') {
        if (!/^\d+$/.test(value)) throw new Error('index 必须是数字');
      } else if (JS_FORBIDDEN.test(value)) {
        throw new Error('选择器包含不允许的表达式（仅支持受限语法，禁止任意 JS）');
      }
      if (kind === 'css' && !CSS_ALLOW.test(value)) {
        throw new Error('css 选择器包含不允许的字符（仅支持标签/类/id/属性/子代/后代简写）');
      }
      parts.push({ kind, value });
    }
    const css = parts.find((p) => p.kind === 'css');
    const indexPart = parts.find((p) => p.kind === 'index');
    const index = indexPart ? Number(indexPart.value) : 0;
    if (index > 0 && parts.filter((p) => p.kind !== 'index').length === 0) {
      throw new Error('index 需配合定位条件使用（如 role:button|index:2）');
    }
    if (parts.length === 0) throw new Error('选择器不能为空');
    return { parts, css: css ? css.value : null, index };
  }

  /**
   * DOM 第二路快照页面注入函数（自包含，返回可见可交互节点候选数组）。
   * 每节点：{ css, tag, role, name, value?, checked?, selected?, disabled? }
   * css = 唯一 CSS 路径（:nth-child 链），SW 侧经 CDP DOM.querySelector 反查 backendNodeId（§4.2）。
   * 注：不用 XPath + DOM.performSearch（实测 Edge 151 上 performSearch 恒返回 0）。
   */
  const COLLECT_FN = `function collectDom(limit) {
    var cssPathFor = function (el) {
      if (el.id) { try { return '#' + CSS.escape(el.id); } catch (e) { /* fallthrough */ } }
      var parts = [];
      var node = el;
      while (node && node.nodeType === 1) {
        var t = node.tagName.toLowerCase();
        var i = 1;
        var sib = node.previousElementSibling;
        while (sib) { i++; sib = sib.previousElementSibling; }
        parts.unshift(t + ':nth-child(' + i + ')');
        node = node.parentElement;
      }
      return parts.join(' > ');
    };
    var inferRole = function (el) {
      var t = el.tagName.toLowerCase();
      if (t === 'button' || t === 'a') return 'button';
      if (t === 'input') {
        var ty = String(el.type || 'text').toLowerCase();
        if (ty === 'checkbox') return 'checkbox';
        if (ty === 'radio') return 'radio';
        if (ty === 'file') return 'file';
        if (ty === 'submit') return 'button';
        return 'textbox';
      }
      if (t === 'select') return 'combobox';
      if (t === 'textarea') return 'textbox';
      if (t === 'option') return 'option';
      if (t === 'label') return 'label';
      return 'generic';
    };
    var TAGS = 'button,a[href],input,select,textarea,label,option,[role],[tabindex],[data-testid]';
    var els = document.querySelectorAll(TAGS);
    var out = [];
    var cap = (limit && limit > 0) ? limit : 400;
    for (var i = 0; i < els.length; i++) {
      if (out.length >= cap) break;
      var el = els[i];
      if (!el.ownerDocument) continue;
      var rects = el.getClientRects();
      if (!rects || !rects.length) continue;
      var r0 = rects[0];
      if (!r0 || (r0.width === 0 && r0.height === 0)) continue;
      var cs = el.ownerDocument.defaultView.getComputedStyle(el);
      if (!cs || cs.visibility === 'hidden' || cs.display === 'none') continue;
      var name = el.getAttribute('aria-label') || el.getAttribute('title') || '';
      if (!name) {
        if (el.tagName === 'LABEL') name = (el.textContent || '').trim();
        else if (el.tagName === 'INPUT' || el.tagName === 'SELECT' || el.tagName === 'TEXTAREA') {
          name = el.getAttribute('placeholder') || '';
          if (!name) {
            var lbl = null;
            if (el.id) lbl = el.ownerDocument.querySelector('label[for="' + String(el.id).replace(/"/g, '\\\\"') + '"]');
            if (!lbl) lbl = el.closest ? el.closest('label') : null;
            if (lbl) name = (lbl.textContent || '').trim();
          }
        } else {
          var txt = (el.textContent || '').trim();
          name = txt.length > 120 ? txt.slice(0, 120) + '…' : txt;
        }
      }
      var node = {
        css: cssPathFor(el),
        tag: el.tagName.toLowerCase(),
        role: el.getAttribute('role') || inferRole(el),
        name: String(name || '').slice(0, 120),
      };
      if (typeof el.value === 'string' && el.value !== '') node.value = String(el.value).slice(0, 80);
      if (el.checked === true) node.checked = true;
      if (el.selected === true) node.selected = true;
      if (el.disabled === true) node.disabled = true;
      out.push(node);
    }
    return out;
  }`;

  /**
   * 受限选择器定位 + 轻量读值页面注入函数（自包含，D8）。
   * 输入：parts=[{kind,value}...]，css（querySelectorAll 基础集），read（attr/text/visible/enabled/value），attr，index。
   * 返回：{ matchCount, css, readResult:{kind,val} }（无匹配时 css=null）。
   */
  const QUERY_FN = `function queryDom(parts, cssSel, read, attr, index) {
    var cssPathFor = function (el) {
      if (el.id) { try { return '#' + CSS.escape(el.id); } catch (e) { /* fallthrough */ } }
      var parts2 = [];
      var node = el;
      while (node && node.nodeType === 1) {
        var t = node.tagName.toLowerCase();
        var i = 1;
        var sib = node.previousElementSibling;
        while (sib) { i++; sib = sib.previousElementSibling; }
        parts2.unshift(t + ':nth-child(' + i + ')');
        node = node.parentElement;
      }
      return parts2.join(' > ');
    };
    var norm = function (s) { return String(s == null ? '' : s).replace(/\\s+/g, ' ').trim(); };
    var visible = function (el) {
      var rects = el.getClientRects();
      if (!rects || !rects.length) return false;
      var cs = el.ownerDocument.defaultView.getComputedStyle(el);
      return !!cs && cs.visibility !== 'hidden' && cs.display !== 'none';
    };
    var baseSel = cssSel || 'button,a[href],input,select,textarea,label,option,[role],[data-testid],[placeholder]';
    var base;
    try { base = document.querySelectorAll(baseSel); } catch (e) { return { matchCount: 0, xpath: null, readResult: null }; }
    var matches = [];
    for (var i = 0; i < base.length; i++) {
      var el = base[i];
      var ok = true;
      for (var j = 0; j < parts.length; j++) {
        var p = parts[j];
        if (p.kind === 'css' || p.kind === 'index') continue;
        if (p.kind === 'role') {
          var r = norm(el.getAttribute('role')).toLowerCase();
          var t = el.tagName.toLowerCase();
          var rv = p.value.toLowerCase();
          var hit = r === rv
            || (rv === 'button' && (t === 'button' || t === 'a'))
            || (rv === 'textbox' && (t === 'input' || t === 'textarea'))
            || (rv === 'combobox' && t === 'select')
            || (rv === 'checkbox' && t === 'input' && el.type === 'checkbox');
          if (!hit) { ok = false; break; }
        } else if (p.kind === 'text') {
          var hay = norm(el.textContent) + ' ' + norm(el.getAttribute('aria-label')) + ' ' + (typeof el.value === 'string' ? norm(el.value) : '');
          if (hay.indexOf(p.value) < 0) { ok = false; break; }
        } else if (p.kind === 'label') {
          var lbl = null;
          if (el.id) lbl = el.ownerDocument.querySelector('label[for="' + String(el.id).replace(/"/g, '\\\\"') + '"]');
          if (!lbl && el.closest) lbl = el.closest('label');
          var ltxt = lbl ? norm(lbl.textContent) : '';
          var al = norm(el.getAttribute('aria-label')) + ' ' + norm(el.getAttribute('title'));
          if (ltxt.indexOf(p.value) < 0 && al.indexOf(p.value) < 0) { ok = false; break; }
        } else if (p.kind === 'placeholder') {
          if (norm(el.getAttribute('placeholder')) !== p.value) { ok = false; break; }
        } else if (p.kind === 'testid') {
          if (el.getAttribute('data-testid') !== p.value) { ok = false; break; }
        }
      }
      if (ok) matches.push(el);
    }
    var matchCount = matches.length;
    var target = matches.length ? matches[(index || 0) < matches.length ? (index || 0) : matches.length - 1] : null;
    var val = null;
    if (target && read) {
      if (read === 'attr') val = target.getAttribute(attr);
      else if (read === 'text') val = norm(target.textContent).slice(0, 500) || null;
      else if (read === 'visible') val = visible(target);
      else if (read === 'enabled') val = !target.disabled;
      else if (read === 'value') val = typeof target.value === 'string' ? target.value : null;
    }
    return { matchCount: matchCount, css: target ? cssPathFor(target) : null, readResult: { kind: read || null, val: val } };
  }`;

  /** 组装快照注入表达式：(${COLLECT_FN})(limit) */
  function collectExpression(limit) {
    return `(${COLLECT_FN})(${Number(limit) || 400})`;
  }

  /** 组装查询注入表达式：(${QUERY_FN})(parts, css, read, attr, index) */
  function queryExpression(selector, read, attr) {
    const parsed = parseSelector(selector);
    const parts = parsed.parts.filter((p) => p.kind !== 'css' && p.kind !== 'index');
    return `(${QUERY_FN})(${JSON.stringify(parts)}, ${JSON.stringify(parsed.css)}, ${JSON.stringify(read || null)}, ${JSON.stringify(attr || null)}, ${parsed.index})`;
  }

  return { parseSelector, COLLECT_FN, QUERY_FN, collectExpression, queryExpression, SELECTOR_KINDS };
});
