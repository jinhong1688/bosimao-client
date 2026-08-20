/**
 * E5.2 测试辅助：通过 CDP 控制扩展 SW（注入 storage.session / 模拟 SW 重启 / 读取恢复后内存态）。
 *
 * 用途：验收 C（SW 持久化恢复）+ D7（熔断持久化恢复后仍生效）的机器断言前置。
 * 依赖：
 *   - Chrome/Edge 启动时带 --remote-debugging-port=<port> + 自定义 --user-data-dir（Chrome 136+ 强制，否则调试开关被忽略）；
 *   - 扩展 SW 上下文访问 chrome.storage.session（TRUSTED_CONTEXTS 默认值，SW 属于可信上下文）。
 * 零外部依赖：Node 22+ 全局 WebSocket。
 *
 * 说明（重要）：storage.session 在 SW 终止/重启时保留，但在扩展 reload/更新/禁用时清空
 * （Chrome 官方文档）。因此"模拟 SW 回收重启"使用 simulateSwRestart（清内存 + 重跑 restoreState），
 * 不触发 chrome.runtime.reload()。
 */
'use strict';

const http = require('node:http');

const MAX_TARGET_WAIT_MS = 15000;

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function httpGetJson(url) {
  return new Promise((resolve, reject) => {
    http.get(url, (res) => {
      let buf = '';
      res.on('data', (d) => (buf += d));
      res.on('end', () => {
        try { resolve(JSON.parse(buf)); } catch (e) { reject(e); }
      });
    }).on('error', reject);
  });
}

/** 在 /json/list 中定位扩展 service worker target（chrome-extension://<id>/background.js） */
async function findSwTarget(dbgPort, extId) {
  const t0 = Date.now();
  const want = `chrome-extension://${extId}/`;
  let lastErr = null;
  while (Date.now() - t0 < MAX_TARGET_WAIT_MS) {
    let list;
    try { list = await httpGetJson(`http://127.0.0.1:${dbgPort}/json/list`); }
    catch (e) { lastErr = e; await sleep(500); continue; }
    const hit = (list || []).find((t) =>
      (t.type === 'service_worker' || t.type === 'worker') &&
      t.url && t.url.startsWith(want) && t.webSocketDebuggerUrl);
    if (hit) return hit;
    await sleep(500);
  }
  throw new Error(`CDP 未找到扩展 SW target（ext=${extId}, port=${dbgPort}）${lastErr ? ': ' + lastErr.message : ''}`);
}

/** 极简 CDP 客户端（Node 22 全局 WebSocket，零依赖） */
class CdpClient {
  constructor(wsUrl) {
    this.seq = 0;
    this.pending = new Map();
    this.ws = new WebSocket(wsUrl);
  }
  open() {
    return new Promise((resolve, reject) => {
      this.ws.onopen = () => resolve();
      this.ws.onerror = () => reject(new Error('CDP WebSocket 连接失败'));
      this.ws.onmessage = (ev) => {
        let m;
        try { m = JSON.parse(ev.data); } catch { return; }
        if (m.id && this.pending.has(m.id)) {
          const p = this.pending.get(m.id);
          this.pending.delete(m.id);
          if (m.error) p.reject(new Error(m.error.message || JSON.stringify(m.error)));
          else p.resolve(m.result || {});
        }
      };
    });
  }
  send(method, params) {
    const id = ++this.seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error(`CDP 超时: ${method}`));
      }, 15000);
      this.pending.set(id, {
        resolve: (v) => { clearTimeout(timer); resolve(v); },
        reject: (e) => { clearTimeout(timer); reject(e); },
      });
      this.ws.send(JSON.stringify({ id, method, params: params || {} }));
    });
  }
  async evaluate(expression, awaitPromise = false) {
    const r = await this.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise });
    if (r.exceptionDetails) {
      const d = r.exceptionDetails.exception && r.exceptionDetails.exception.description;
      throw new Error('CDP evaluate 异常: ' + (d || JSON.stringify(r.exceptionDetails)));
    }
    return r.result && r.result.value;
  }
  close() { try { this.ws.close(); } catch { /* ignore */ } }
}

/** 连接扩展 SW target，返回 CdpClient */
async function connectSw(dbgPort, extId) {
  const target = await findSwTarget(dbgPort, extId);
  const cdp = new CdpClient(target.webSocketDebuggerUrl);
  await cdp.open();
  return cdp;
}

/** 注入 seed 状态到 storage.session（模拟 SW 回收前已持久化的数据） */
async function seedStorage(cdp, seedObj) {
  return cdp.evaluate(`chrome.storage.session.set(${JSON.stringify(seedObj)}).then(() => true)`, true);
}

/**
 * 模拟 SW 重启：清空内存态后重新执行 restoreState()。
 * 等价于 SW 被回收后重新激活时的恢复路径（memory 从零开始 → 从 storage.session 读回）。
 *
 * 说明：storage.session 在 SW 终止/重启时保留（Chrome 官方保证），但在扩展 reload/更新时清空
 * （Chrome docs: "cleared when extension is disabled, reloaded, updated, browser restarted"）。
 * 因此不触发 chrome.runtime.reload()，而是直接重建内存态以验证恢复逻辑本身。
 */
async function simulateSwRestart(cdp) {
  const restored = await cdp.evaluate(`
    (async () => {
      tabSessions.clear();
      snapshotCache.clear();
      snapshotBytes.clear();
      snapshotBytesTotal = 0;
      circuitOpen = null;
      operationLog = [];
      stateRestored = false;
      await restoreState();
      return stateRestored;
    })()
  `, true);
  return restored === true;
}

/** 读取扩展 SW 内存态（background.js 顶层 let/const，全局词法绑定，裸标识符可访问） */
async function readSwState(cdp) {
  return cdp.evaluate(`(() => {
    return {
      stateRestored: stateRestored === true,
      sessions: Array.from(tabSessions.keys()),
      snapshotCount: snapshotCache.size,
      snapshotIds: Array.from(snapshotCache.keys()),
      logCount: operationLog.length,
      circuit: circuitOpen,
    };
  })()`, false);
}

module.exports = {
  findSwTarget,
  connectSw,
  seedStorage,
  simulateSwRestart,
  readSwState,
  sleep,
};
