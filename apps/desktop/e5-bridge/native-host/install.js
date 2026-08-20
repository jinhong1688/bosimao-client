/**
 * Windows native messaging host 安装脚本（HKCU 注册表，无需管理员）。
 * 用法：
 *   node native-host/install.js            # 注册
 *   node native-host/install.js --uninstall # 反注册
 *
 * 注册表操作走 PowerShell cmdlet（reg.exe 在部分安全策略下被禁用）。
 * 写入：
 *  - native-host/host-manifest.generated.json（path 指向 native-host.exe，allowed_origins 钉死扩展 ID）
 *  - HKCU\Software\Google\Chrome\NativeMessagingHosts\com.bosimao.bridge = manifest 路径
 *
 * 注：host 必须是真实可执行文件（.exe）。用 Node SEA 打包：native-host/build-exe.js
 */
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { spawnSync } = require('node:child_process');
const { HOST_NAME, EXTENSION_ID } = require('../extension/shared/constants.js');

const root = path.join(__dirname, '..');
const manifestPath = path.join(__dirname, 'host-manifest.generated.json');
const hostPath = path.join(__dirname, 'native-host.exe');
const REG_KEY = `HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts\\${HOST_NAME}`;

function buildManifest() {
  return {
    name: HOST_NAME,
    description: '波斯猫 E5 Chrome 桥接 native host（本地链路，无云端透传）',
    path: hostPath,
    type: 'stdio',
    allowed_origins: [`chrome-extension://${EXTENSION_ID}/`],
  };
}

function ps(script) {
  const r = spawnSync('powershell', ['-NoProfile', '-NonInteractive', '-Command', script], {
    encoding: 'utf8',
    windowsHide: true,
  });
  if (r.status !== 0) {
    console.error('PowerShell 执行失败:', (r.stderr || r.stdout || '').trim());
    process.exit(1);
  }
  return r.stdout;
}

function reg(action) {
  if (action === 'install') {
    ps(`
      foreach ($base in @(
        'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts',
        'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
        'HKCU:\\Software\\Wow6432Node\\Google\\Chrome\\NativeMessagingHosts',
        'HKCU:\\Software\\Wow6432Node\\Microsoft\\Edge\\NativeMessagingHosts',
        'HKCU:\\Software\\Chromium\\NativeMessagingHosts'
      )) {
        $key = $base + '\\${HOST_NAME}'
        if (-not (Test-Path $key)) { New-Item -Path $key -Force | Out-Null }
        New-ItemProperty -Path $key -Name '(Default)' -Value '${manifestPath.replace(/'/g, "''")}' -PropertyType String -Force | Out-Null
        Write-Output ('installed ' + $key)
      }
    `);
    console.log('[ok] 注册表(Chrome+Edge+WOW6432Node+Chromium):', REG_KEY);
  } else {
    ps(`
      foreach ($base in @(
        'HKCU:\\Software\\Google\\Chrome\\NativeMessagingHosts',
        'HKCU:\\Software\\Microsoft\\Edge\\NativeMessagingHosts',
        'HKCU:\\Software\\Wow6432Node\\Google\\Chrome\\NativeMessagingHosts',
        'HKCU:\\Software\\Wow6432Node\\Microsoft\\Edge\\NativeMessagingHosts',
        'HKCU:\\Software\\Chromium\\NativeMessagingHosts'
      )) {
        $key = $base + '\\${HOST_NAME}'
        if (Test-Path $key) { Remove-Item -Path $key -Recurse -Force -Confirm:$false }
      }
      Write-Output 'removed'
    `);
    console.log('[ok] 已删除注册表(Chrome+Edge+WOW6432Node+Chromium)');
  }
}

const uninstall = process.argv.includes('--uninstall');
const manifest = buildManifest();
if (!fs.existsSync(hostPath)) {
  console.error('缺少 native-host.exe（请先运行 node native-host/build-exe.js）:', hostPath);
  process.exit(1);
}
if (uninstall) {
  reg('uninstall');
} else {
  fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2), { encoding: 'utf8' });
  console.log('[ok] 写入 host manifest:', manifestPath);
  reg('install');
}
