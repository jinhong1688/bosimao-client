#!/usr/bin/env node
/**
 * test-runtime-negative.mjs — E1.1 v0.4 负向用例（回归照妖镜，卡验收 B MUST）
 *
 * 用例（质疑 2/7 放行条件）：
 *  1. 负向 1（目录缺失）：最小构造源 = 完整 venv + 删 plugins 的骨架 → stage verify
 *     必须 FAIL 且错误信息含 "plugins"
 *  2. 负向 2（空包绕过）：plugins/ 只有空 __init__.py（无 memory 子模块）→ 必须 FAIL
 *     （防"import plugins 过但 from plugins.memory 炸"的浅层绕过）
 *
 * 构造纪律：最小构造源在临时目录生成（禁改正式 cache）；stage dest 独立（禁踩踏）。
 * 用法：node scripts/test-runtime-negative.mjs <cacheDir> [tmpBase]
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { deepProbeRuntime } from './stage-bundled-runtime.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(here, '..')
const cacheDir = path.resolve(process.argv[2] || '')
if (!fs.existsSync(path.join(cacheDir, 'hermes_cli', 'main.py'))) {
  console.error('usage: node scripts/test-runtime-negative.mjs <cacheDir> [tmpBase]')
  process.exit(2)
}
const tmpBase = path.resolve(process.argv[3] || fs.mkdtempSync(path.join(os.tmpdir(), 'e1-neg-')))
const pkg = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'))
const copyDir = (src, dst) => fs.cpSync(src, dst, { recursive: true, force: true })

let failures = 0
const results = []

/** 构造最小源：完整副本 - plugins 变体 */
function buildSource(variant) {
  const src = path.join(tmpBase, `src-${variant}`)
  fs.rmSync(src, { recursive: true, force: true })
  fs.mkdirSync(src, { recursive: true })
  for (const entry of fs.readdirSync(cacheDir)) {
    if (entry === 'venv' || entry === '.venv') {
      // venv 精简复制：只带 python.exe + Lib/site-packages（够 import 即可）
      fs.cpSync(path.join(cacheDir, entry), path.join(src, entry), { recursive: true, force: true })
    } else if (entry !== 'plugins') {
      fs.cpSync(path.join(cacheDir, entry), path.join(src, entry), { recursive: true, force: true })
    }
  }
  if (variant === 'missing') {
    // 负向 1：完全不复制 plugins
  } else if (variant === 'empty') {
    // 负向 2：空 plugins 包
    fs.mkdirSync(path.join(src, 'plugins'), { recursive: true })
    fs.writeFileSync(path.join(src, 'plugins', '__init__.py'), '')
  } else {
    fs.cpSync(path.join(cacheDir, 'plugins'), path.join(src, 'plugins'), { recursive: true, force: true })
  }
  return src
}

function runCase(name, variant) {
  const src = buildSource(variant)
  try {
    // 直接测 E1.1 核心可用性门（deepProbeRuntime）——与 F1 release 校验解耦：
    // 照妖镜 = 深探针（web_server 事故同构失败点），release 门是另一条发布门（F1）。
    deepProbeRuntime(src)
    results.push(`${name}: UNEXPECTED-PASS (probe did not fail)`)
    failures += 1
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (message.toLowerCase().includes('plugins')) {
      results.push(`${name}: FAIL-OK (error mentions plugins)`)
    } else {
      results.push(`${name}: FAIL-BUT-WRONG-REASON (${message.slice(0, 120)})`)
      failures += 1
    }
  }
}

runCase('negative-1-missing-plugins', 'missing')
runCase('negative-2-empty-plugins', 'empty')

console.log(results.join('\n'))
console.log(failures === 0 ? 'NEGATIVE_CASES_PASS' : `NEGATIVE_CASES_FAIL (${failures})`)
process.exit(failures === 0 ? 0 : 1)
