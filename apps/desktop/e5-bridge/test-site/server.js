/**
 * 波斯猫 E5 测试站点：模拟商家后台"已登录"页面。
 * 用途：
 *  - P1 快照：页面含登录态可见用户信息（"欢迎回来，波斯猫测试用户-001"）
 *  - P2 点击：普通按钮点击后状态变化可观察
 *  - P3 表单：输入回显
 *  - P6 熔断：/risk.html + 页面内"触发风控验证"按钮
 *  - 高危拦截：页面含"退款"按钮（验证硬拦截）
 *  - E5.3 P7：/page2.html（导航 back/forward + A-2 负向用）、/dialog.html（dialog dismiss 用）、
 *    index 表单区 select/checkbox/file input（browser_form select/check/upload e2e 用）
 * 监听 127.0.0.1:5173
 */
'use strict';

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');

const HOST = '127.0.0.1';
const PORT = 5173;

const INDEX = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"><title>波斯猫测试店铺后台</title>
<style>
  body { font-family: system-ui, sans-serif; margin: 0; padding: 24px; background: #f5f6f8; }
  header { background: #fff; border-radius: 8px; padding: 16px 24px; display: flex; justify-content: space-between; align-items: center; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .user-box { color: #333; font-weight: 600; }
  .card { background: #fff; border-radius: 8px; padding: 16px 24px; margin-top: 16px; box-shadow: 0 1px 3px rgba(0,0,0,.08); }
  .goods { display: flex; justify-content: space-between; padding: 10px 0; border-bottom: 1px solid #eee; }
  .btn { display: inline-block; padding: 8px 16px; border: 1px solid #ccc; border-radius: 6px; cursor: pointer; background: #fff; margin-right: 8px; }
  .btn:active { background: #eef; }
  .btn-danger { color: #c00; border-color: #c00; }
  input { padding: 8px; border: 1px solid #ccc; border-radius: 6px; width: 240px; }
  .notice { margin-top: 8px; color: #1a7f37; font-weight: 600; }
  #risk-box { display: none; margin-top: 12px; padding: 12px; border: 1px solid #c00; color: #c00; border-radius: 6px; }
  .title { font-size: 18px; margin: 0 0 8px; }
</style>
</head>
<body>
<header>
  <div class="title">波斯猫测试店铺后台</div>
  <div class="user-box" data-testid="user-info">欢迎回来，波斯猫测试用户-001（店铺：测试旗舰店）</div>
</header>

<div class="card">
  <h3>今日概览</h3>
  <div class="goods"><span>订单数</span><span data-testid="stat-orders">128</span></div>
  <div class="goods"><span>销售额（元）</span><span data-testid="stat-sales">12680.50</span></div>
  <div class="goods"><span>待发货</span><span data-testid="stat-pending">7</span></div>
</div>

<div class="card">
  <h3>交互测试区</h3>
  <button class="btn" id="btn-normal" data-testid="btn-normal">普通按钮-点我有反馈</button>
  <button class="btn" id="btn-risk" data-testid="btn-risk">触发风控验证（模拟）</button>
  <button class="btn btn-danger" id="btn-refund" data-testid="btn-refund">退款按钮（高危示例）</button>
  <div class="notice" id="click-result"></div>
  <div id="risk-box" data-testid="risk-box">安全验证：请完成滑块验证以继续操作（风控信号模拟）</div>
</div>

<div class="card">
  <h3>表单测试区</h3>
  <label for="nickname">修改店铺昵称（测试）</label>
  <input id="nickname" data-testid="input-nickname" placeholder="输入新昵称" />
  <button class="btn" id="btn-submit" data-testid="btn-submit">提交</button>
  <div class="notice" id="form-result"></div>
</div>

<div class="card">
  <h3>表单多样性测试区（E5.3）</h3>
  <label for="sel-shipping">发货方式（select）</label>
  <select id="sel-shipping" data-testid="sel-shipping">
    <option value="express">顺丰速运</option>
    <option value="standard">标准快递</option>
    <option value="economy">经济件</option>
  </select>
  <label><input type="checkbox" id="chk-agree" data-testid="chk-agree" /> 同意自动发货（check）</label>
  <label for="file-upload">上传商品图（upload，仅原生 input[type=file]）</label>
  <input type="file" id="file-upload" data-testid="file-upload" />
  <div class="notice" id="form-multi-result"></div>
</div>

<script>
  document.getElementById('btn-normal').addEventListener('click', function () {
    document.getElementById('click-result').textContent = '已点击普通按钮（页面状态变化可见）';
  });
  document.getElementById('btn-risk').addEventListener('click', function () {
    var box = document.getElementById('risk-box');
    box.style.display = 'block';
    box.textContent = '安全验证：检测到异常操作频率，请完成验证码（CAPTCHA）以继续';
  });
  document.getElementById('btn-refund').addEventListener('click', function () {
    document.getElementById('click-result').textContent = '触发退款流程（高危，扩展应硬拦截）';
  });
  document.getElementById('btn-submit').addEventListener('click', function () {
    var v = document.getElementById('nickname').value;
    document.getElementById('form-result').textContent = '表单回显：' + v;
  });
  document.getElementById('sel-shipping').addEventListener('change', function () {
    document.getElementById('form-multi-result').textContent = '已选择：' + this.value;
  });
  document.getElementById('chk-agree').addEventListener('change', function () {
    document.getElementById('form-multi-result').textContent = '勾选状态：' + (this.checked ? '已同意' : '未同意');
  });
</script>
</body>
</html>`;

const PAGE2 = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"><title>第二页（E5.3 导航/负向用例）</title>
</head>
<body>
<h1>第二页</h1>
<button id="btn-page2" data-testid="btn-page2">第二页按钮</button>
<div data-testid="page2-tag">PAGE2</div>
</body>
</html>`;

const DIALOG_HTML = `<!DOCTYPE html>
<html lang="zh-CN">
<head>
<meta charset="UTF-8"><title>弹窗测试页（E5.3）</title>
</head>
<body>
<h1>弹窗测试页</h1>
<script>
  // 延迟 300ms 弹窗：确保页面 load 事件先完成（alert 会阻塞脚本，立即弹会导致 readyState 卡住）
  setTimeout(function () { alert('测试弹窗内容'); }, 300);
</script>
</body>
</html>`;

const RISK_HTML = `<!DOCTYPE html>
<html lang="zh-CN"><head><meta charset="UTF-8"><title>风控警告</title></head>
<body>
<h1>账号异常风险提示</h1>
<p>检测到异常登录，请进行身份验证后重试。为保障账户安全，本次会话已临时限制操作。</p>
</body></html>`;

const server = http.createServer((req, res) => {
  if (req.url === '/risk.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(RISK_HTML);
    return;
  }
  if (req.url === '/page2.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(PAGE2);
    return;
  }
  if (req.url === '/dialog.html') {
    res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
    res.end(DIALOG_HTML);
    return;
  }
  if (req.url === '/favicon.ico') {
    res.writeHead(204); res.end();
    return;
  }
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8' });
  res.end(INDEX);
});

server.listen(PORT, HOST, () => {
  console.log(`[test-site] http://${HOST}:${PORT}`);
});
