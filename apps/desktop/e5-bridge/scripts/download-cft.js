/** 下载 Chrome for Testing（流式写文件，带进度与断点续传前的简单重试） */
const https = require('node:https');
const fs = require('node:fs');
const path = require('node:path');

const URL = process.argv[2];
const OUT = process.argv[3];
const tmp = OUT + '.part';

function download() {
  return new Promise((resolve, reject) => {
    const req = https.get(URL, (res) => {
      if (res.statusCode !== 200) { reject(new Error('HTTP ' + res.statusCode)); res.resume(); return; }
      const len = parseInt(res.headers['content-length'] || '0', 10);
      const ws = fs.createWriteStream(tmp);
      let got = 0;
      let lastPct = -1;
      res.on('data', (c) => {
        got += c.length;
        const pct = Math.floor((got / len) * 100);
        if (pct !== lastPct && pct % 10 === 0) {
          lastPct = pct;
          process.stderr.write(`\r${pct}%`);
        }
      });
      res.pipe(ws);
      ws.on('finish', () => { process.stderr.write('\n'); fs.renameSync(tmp, OUT); resolve(); });
      ws.on('error', reject);
    });
    req.on('error', reject);
    req.setTimeout(120000, () => { req.destroy(new Error('timeout')); });
  });
}

(async () => {
  try {
    await download();
    console.log('OK ' + OUT + ' ' + fs.statSync(OUT).size + ' bytes');
  } catch (e) {
    try { fs.unlinkSync(tmp); } catch (e2) {}
    console.error('下载失败: ' + e.message);
    process.exit(1);
  }
})();
