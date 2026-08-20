#!/usr/bin/env node
/**
 * smoke-runtime.mjs — E1.1 v0.4 serve 冒烟（安装包验收门）
 *
 * 规格（卡 v1.1 D2）：`hermes serve` 90s 内输出 HERMES_BACKEND_READY（headless serve
 * 即桌面后端，web_server.py:15992/17641）→ exit 0；否则 FAIL。
 * 防端口残留：HERMES_HOME 用独立临时目录 + 90s 超时 + 强杀子进程。
 *
 * 用法：node scripts/smoke-runtime.mjs <runtimeDir> [timeoutMs=90000]
 */
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

const [runtimeDir, timeoutRaw] = process.argv.slice(2)
if (!runtimeDir || !fs.existsSync(path.join(runtimeDir, 'hermes_cli', 'main.py'))) {
  console.error('usage: node scripts/smoke-runtime.mjs <runtimeDir> [timeoutMs=90000]')
  process.exit(2)
}
const timeoutMs = Number(timeoutRaw || 90_000)
const home = fs.mkdtempSync(path.join(os.tmpdir(), 'e1-smoke-'))
const python = ['python.exe', 'Scripts/python.exe']
  .map(n => path.join(runtimeDir, 'venv', n))
  .find(p => fs.existsSync(p))

const child = spawn(python, ['-m', 'hermes_cli.main', 'serve'], {
  cwd: runtimeDir,
  env: { ...process.env, HERMES_HOME: home },
  stdio: ['ignore', 'pipe', 'pipe']
})
let output = ''
const timer = setTimeout(() => {
  console.error(`[smoke-runtime] TIMEOUT after ${timeoutMs}ms (no HERMES_BACKEND_READY)`)
  child.kill()
  process.exit(1)
}, timeoutMs)
const onData = d => {
  output += String(d)
  if (output.includes('HERMES_BACKEND_READY')) {
    clearTimeout(timer)
    console.log('[smoke-runtime] SMOKE_READY_OK')
    child.kill()
    process.exit(0)
  }
}
child.stdout.on('data', onData)
child.stderr.on('data', onData)
child.on('exit', code => {
  if (!output.includes('HERMES_BACKEND_READY')) {
    clearTimeout(timer)
    console.error(`[smoke-runtime] FAIL exit=${code}`)
    console.error(output.slice(-800))
    process.exit(1)
  }
})
