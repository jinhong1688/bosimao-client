/**
 * check-installer-assets.mjs — E1 I1 资产预校验（纯 Node，零依赖）
 *
 * 在打包/构建前校验 E1 占位资产存在且尺寸/色深符合 electron-builder NSIS 规格：
 *   - build/placeholder/installerSidebar.bmp   164×314, 24-bit（MUI2 左侧图）
 *   - build/placeholder/installerHeader.bmp    150×57,  24-bit（MUI2 顶栏图）
 *   - assets/placeholder/icon-placeholder.png  256×256, >50KB（icon 占位）
 *   - assets/splash/splash.html                存在（splash 静态页）
 *
 * 提前红而非安装器编译期红（B-tech R6）。任何一项 FAIL → exit 非 0。
 * 真图路径（build/*.bmp / assets/icon.*）由 T10-2 交付，不在本脚本校验范围。
 *
 * 用法：node scripts/check-installer-assets.mjs
 */
import { existsSync, readFileSync, statSync } from 'node:fs'
import { resolve } from 'node:path'

const DESKTOP_ROOT = resolve(import.meta.dirname, '..')

const checks = [
  {
    name: 'installerSidebar.bmp',
    path: resolve(DESKTOP_ROOT, 'build/placeholder/installerSidebar.bmp'),
    type: 'bmp',
    width: 164,
    height: 314,
    bitDepth: 24
  },
  {
    name: 'installerHeader.bmp',
    path: resolve(DESKTOP_ROOT, 'build/placeholder/installerHeader.bmp'),
    type: 'bmp',
    width: 150,
    height: 57,
    bitDepth: 24
  },
  {
    name: 'icon-placeholder.png',
    path: resolve(DESKTOP_ROOT, 'assets/placeholder/icon-placeholder.png'),
    type: 'png',
    width: 256,
    height: 256,
    minBytes: 50 * 1024
  },
  {
    name: 'splash.html',
    path: resolve(DESKTOP_ROOT, 'assets/splash/splash.html'),
    type: 'exists'
  }
]

const PNG_MAGIC = '89504e470d0a1a0a'

function checkBmp(buffer, { width, height, bitDepth }) {
  if (buffer.length < 54) return `too small (${buffer.length}B)`
  if (buffer.readUInt16LE(0) !== 0x4d42) return `bad magic (not BM)`
  const w = buffer.readInt32LE(18)
  const h = buffer.readInt32LE(22)
  const bpp = buffer.readUInt16LE(28)
  if (w !== width) return `width ${w} != ${width}`
  if (h !== height) return `height ${h} != ${height}`
  if (bpp !== bitDepth) return `bitDepth ${bpp} != ${bitDepth}`
  return null
}

function checkPng(buffer, { width, height, minBytes }) {
  if (buffer.length < 33) return `too small (${buffer.length}B)`
  if (buffer.subarray(0, 8).toString('hex') !== PNG_MAGIC) return 'bad PNG magic'
  const w = buffer.readUInt32BE(16)
  const h = buffer.readUInt32BE(20)
  if (w !== width) return `width ${w} != ${width}`
  if (h !== height) return `height ${h} != ${height}`
  if (buffer.length < minBytes) return `size ${buffer.length}B < ${minBytes}B`
  return null
}

let failed = 0

for (const check of checks) {
  if (!existsSync(check.path)) {
    console.log(`FAIL  ${check.name}: missing (${check.path})`)
    failed++
    continue
  }

  let error = null
  if (check.type === 'bmp') {
    error = checkBmp(readFileSync(check.path), check)
  } else if (check.type === 'png') {
    error = checkPng(readFileSync(check.path), check)
  } else if (check.type === 'exists') {
    if (statSync(check.path).size === 0) error = 'empty file'
  }

  if (error) {
    console.log(`FAIL  ${check.name}: ${error}`)
    failed++
  } else {
    console.log(`PASS  ${check.name}`)
  }
}

if (failed > 0) {
  console.error(`check-installer-assets: ${failed} FAILED`)
  process.exit(1)
}

console.log('check-installer-assets: ALL PASS')
