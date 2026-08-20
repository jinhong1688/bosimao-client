/**
 * Edge/Chrome 浏览器扩展强制安装策略写入脚本（国内安装器引导）。
 * 用法：
 *   node scripts/edge-policy-install.js                # 写入 ExtensionInstallForcelist
 *   node scripts/edge-policy-install.js --uninstall    # 移除策略
 *   node scripts/edge-policy-install.js --browser=edge # 指定浏览器（edge | chrome，默认两者都写）
 *
 * 背景：Chrome 137+ 禁 sideload `--load-extension`，国内无法引导用户开发者模式加载；
 * 本脚本写 HKCU 策略注册表 ExtensionInstallForcelist，强制 Edge/Chrome 安装波斯猫扩展。
 *
 * 注意：
 *  - 策略更新后需重启浏览器生效（edge://policy 可见，重启后强制安装）。
 *  - 本策略是"安装引导"：扩展本体仍随安装器/Web Store 分发（update URL 或 CRX 路径）。
 *  - 扩展 ID 由固定 key 钉死，不得变更（elnmjeahekoofhdfjdbmbkidejihefbe）。
 */
'use strict';

const { spawnSync } = require('node:child_process');
const { EXTENSION_ID } = require('../extension/shared/constants.js');

// update URL：Chrome Web Store 更新源。扩展在商店上架后策略即从商店强制安装。
// 若商店未上架，可用本地 CRX 路径（见 --crx 参数）。
const CWS_UPDATE_URL = 'https://clients2.google.com/service/update2/crx';

const args = process.argv.slice(2);
const uninstall = args.includes('--uninstall');
const crxArg = args.find((a) => a.startsWith('--crx='));
const browsers = (() => {
  const b = args.find((a) => a.startsWith('--browser='));
  if (b) return b.slice(10) === 'edge' ? ['edge'] : ['chrome'];
  return ['edge', 'chrome'];
})();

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

function policyKey(browser) {
  // Chrome 用户策略路径：HKCU\Software\Policies\Google\Chrome
  // Edge 用户策略路径：  HKCU\Software\Policies\Microsoft\Edge
  const vendor = browser === 'edge' ? 'Microsoft' : 'Google';
  const name = browser === 'edge' ? 'Edge' : 'Chrome';
  return `HKCU:\\Software\\Policies\\${vendor}\\${name}`;
}

function install(browser) {
  const base = policyKey(browser);
  const listKey = `${base}\\ExtensionInstallForcelist`;
  // 值格式：`<ext-id>;<update-url>`，值名从 1 递增
  const value = `${EXTENSION_ID};${crxArg ? crxArg.slice(6) : CWS_UPDATE_URL}`;
  ps(`
    $base = '${base}'
    $list = $base + '\\ExtensionInstallForcelist'
    if (-not (Test-Path $list)) { New-Item -Path $list -Force | Out-Null }
    $exists = (Get-ItemProperty -Path $list -ErrorAction SilentlyContinue).PSObject.Properties | Where-Object { $_.Value -like '${EXTENSION_ID};*' }
    if ($exists) {
      Write-Output ('policy already set: ' + $list + '\\' + $exists.Name)
    } else {
      $n = 1
      while (Test-Path ($list + '\\' + $n)) { $n++ }
      New-ItemProperty -Path $list -Name $n -Value '${value.replace(/'/g, "''")}' -PropertyType String -Force | Out-Null
      Write-Output ('policy set: ' + $list + '\\' + $n + ' = ' + '${value.replace(/'/g, "''")}')
    }
  `);
  console.log(`[ok] Edge 策略 ExtensionInstallForcelist (${browser}) 已写入`);
}

function uninstallAll(browser) {
  const base = policyKey(browser);
  ps(`
    $list = '${base}\\ExtensionInstallForcelist'
    if (Test-Path $list) {
      $props = Get-ItemProperty -Path $list
      $props.PSObject.Properties | Where-Object { $_.Value -like '${EXTENSION_ID};*' } | ForEach-Object {
        Remove-ItemProperty -Path $list -Name $_.Name -Force -ErrorAction SilentlyContinue
        Write-Output ('policy removed: ' + $_.Name)
      }
    } else {
      Write-Output 'no policy key'
    }
  `);
  console.log(`[ok] Edge 策略已移除 (${browser})`);
}

for (const b of browsers) {
  if (uninstall) uninstallAll(b);
  else install(b);
}

console.log(`\n提示：策略生效需重启浏览器。验证：edge://policy（或 chrome://policy）查看 ExtensionInstallForcelist。
  扩展 ID: ${EXTENSION_ID}
  更新源: ${crxArg ? crxArg.slice(6) : CWS_UPDATE_URL}`);
