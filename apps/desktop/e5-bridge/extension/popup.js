// popup：人工查看状态 / 复位熔断
const $ = (id) => document.getElementById(id);

function setText(id, text, cls) {
  const el = $(id);
  el.textContent = text;
  el.className = cls || '';
}

function refresh() {
  chrome.runtime.sendMessage({ type: 'popup_status' }, (res) => {
    if (chrome.runtime.lastError) {
      setText('host', 'SW 不可达', 'bad');
      return;
    }
    setText('host', res.hostReady ? '已连接' : '未连接', res.hostReady ? 'ok' : 'bad');
    setText('whitelist', res.activeTab
      ? (res.activeTab.allowed ? '放行' : '拒绝') + ' ' + (res.activeTab.origin || '')
      : '无活动 tab', res.activeTab && res.activeTab.allowed ? 'ok' : 'warn');
    if (res.circuit) {
      setText('circuit', '已熔断: ' + res.circuit.reason, 'bad');
      $('resetCircuit').classList.remove('hidden');
    } else {
      setText('circuit', '正常', 'ok');
      $('resetCircuit').classList.add('hidden');
    }
    setText('sessions', String(res.sessions ? res.sessions.length : 0));
  });
}

$('resetCircuit').addEventListener('click', () => {
  chrome.runtime.sendMessage({ type: 'popup_reset_circuit' }, () => refresh());
});

// 轮询 + 初始加载
refresh();
setInterval(refresh, 1500);
