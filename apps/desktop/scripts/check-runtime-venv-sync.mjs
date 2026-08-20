#!/usr/bin/env node
/**
 * check-runtime-venv-sync.mjs — E1.1 v0.3/v0.4 venv 同步断言（质疑 1 P0）
 *
 * 断言 cache venv 与 dev venv 的顶层包集合差异；允许差异须在 allowlist
 * （dev-only / 功能可选大包，显式记录）内，超出 = FAIL。
 * 用法：node scripts/check-runtime-venv-sync.mjs <cacheDir> <devVenvSitePackages>
 */
import fs from 'node:fs'
import path from 'node:path'

const [cacheDir, devSitePackages] = process.argv.slice(2)
if (!cacheDir || !devSitePackages) {
  console.error('usage: node scripts/check-runtime-venv-sync.mjs <cacheDir> <devVenvSitePackages>')
  process.exit(2)
}
const cacheSite = path.join(cacheDir, 'venv', 'Lib', 'site-packages')
if (!fs.existsSync(cacheSite) || !fs.existsSync(devSitePackages)) {
  console.error('site-packages not found on either side')
  process.exit(2)
}
const list = dir => fs.readdirSync(dir).filter(n => !/dist-info|__pycache__/.test(n)).sort()
const dev = new Set(list(devSitePackages))
const cache = new Set(list(cacheSite))
const missing = [...dev].filter(n => !cache.has(n))

// 显式批准的差异（D1 复审：功能可选依赖 + dev-only——启用对应功能需重建 venv）
const ALLOWED_MISSING = new Set([
  // dev-only（开发工具/editable 安装）
  '__editable__.hermes_agent-0.19.0.pth', '__editable___hermes_agent_0_19_0_finder.py',
  '_pytest', 'debugpy',
  // 功能可选大包（启动不需；启用 av/ML/AWS/telegram 等功能时需重建 venv）
  'av', 'av.libs', 'boto3', 'botocore', 'ctranslate2', 'google',
  'hf_xet', 'huggingface_hub', 'numpy', 'numpy.libs', 'onnxruntime',
  'telegram', 'tokenizers'
])

const unexpected = missing.filter(n => !ALLOWED_MISSING.has(n))
console.log(`dev=${dev.size} cache=${cache.size} missing=${missing.length} unexpected=${unexpected.length}`)
if (unexpected.length) {
  console.error('UNEXPECTED VENV GAPS:', unexpected.join(', '))
  process.exit(1)
}
console.log(`VENV_SYNC_OK (approved gaps: ${missing.length - unexpected.length})`)
