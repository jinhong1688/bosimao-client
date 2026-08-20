#!/usr/bin/env node
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

function collectFiles(root) {
  const files = []
  const visit = dir => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)
      const relative = path.relative(root, full).split(path.sep).join('/')
      if (entry.isDirectory()) visit(full)
      else if (entry.isFile()) files.push(relative)
    }
  }
  visit(root)
  return files.sort()
}

function hashFiles(root, files) {
  const hash = crypto.createHash('sha256')
  for (const relative of files) {
    const name = Buffer.from(relative, 'utf8')
    const data = fs.readFileSync(path.join(root, ...relative.split('/')))
    const nameLength = Buffer.alloc(8)
    const dataLength = Buffer.alloc(8)
    nameLength.writeBigUInt64BE(BigInt(name.length))
    dataLength.writeBigUInt64BE(BigInt(data.length))
    hash.update(nameLength)
    hash.update(name)
    hash.update(dataLength)
    hash.update(data)
  }
  return hash.digest('hex')
}

function waitForExit(pid, timeoutMs = 60_000) {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0)
    } catch {
      return
    }
    Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 100)
  }
  throw new Error('application did not exit before rollback timeout')
}


function stagingOrphans(target, marker) {
  const parent = path.dirname(target)
  const base = path.basename(target)
  if (!fs.existsSync(parent)) return []
  return fs.readdirSync(parent).filter(name => name.startsWith(base + marker) && name !== base + marker + process.pid).map(name => path.join(parent, name))
}
function removeStagingOrphans(target, marker) {
  for (const p of stagingOrphans(target, marker)) fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}
function renameWithRetry(from, to, attempts = 10) {
  let lastErr
  for (let i = 0; i < attempts; i++) {
    try { fs.renameSync(from, to); return } catch (err) { lastErr = err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120 * (i + 1)) }
  }
  throw lastErr
}
function swapIntoPlace(staging, target) {
  const backup = target + '.rollback-old-' + process.pid
  removeStagingOrphans(target, '.rollback-old-')
  fs.rmSync(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
  if (fs.existsSync(target)) renameWithRetry(target, backup)
  try { renameWithRetry(staging, target) } catch (err) {
    if (fs.existsSync(backup)) { try { renameWithRetry(backup, target) } catch {} }
    throw err
  }
  fs.rmSync(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}

export function restorePendingInstall({ installRoot, pendingPath }) {
  const pending = JSON.parse(fs.readFileSync(pendingPath, 'utf8'))
  const snapshot = pending.snapshot
  const files = collectFiles(snapshot.snapshotPath)
  if (files.length !== snapshot.fileCount || hashFiles(snapshot.snapshotPath, files) !== snapshot.treeSha256) {
    throw new Error('rollback snapshot integrity check failed')
  }
  const staging = `${installRoot}.rollback-staging-${process.pid}`
  removeStagingOrphans(installRoot, '.rollback-staging-')
  fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
  fs.cpSync(snapshot.snapshotPath, staging, { recursive: true, force: false, errorOnExist: true })
  swapIntoPlace(staging, installRoot)
  const restored = collectFiles(installRoot)
  if (restored.length !== snapshot.fileCount || hashFiles(installRoot, restored) !== snapshot.treeSha256) {
    throw new Error('restored installation integrity check failed')
  }
  fs.rmSync(pendingPath, { force: true })
  return snapshot
}

async function main() {
  const [installRoot, pendingPath, parentPidRaw, relaunchPath] = process.argv.slice(2)
  if (!installRoot || !pendingPath) throw new Error('rollback helper arguments are incomplete')
  const parentPid = Number(parentPidRaw)
  if (Number.isInteger(parentPid) && parentPid > 0) waitForExit(parentPid)
  restorePendingInstall({ installRoot, pendingPath })
  if (relaunchPath) {
    const { spawn } = await import('node:child_process')
    spawn(relaunchPath, [], { detached: true, stdio: 'ignore' }).unref()
  }
}

if (import.meta.url === new URL(`file://${process.argv[1].replace(/\\/g, '/')}`).href) {
  main().catch(error => {
    const msg = error instanceof Error ? error.message : String(error)
    console.error(msg)
    try {
      const pendingPath = process.argv[3]
      if (pendingPath) {
        const failureFile = path.join(path.dirname(pendingPath), 'rollback-failure.json')
        fs.writeFileSync(failureFile, JSON.stringify({ at: new Date().toISOString(), error: msg }, null, 2) + '\n', 'utf8')
      }
    } catch { /* best effort */ }
    process.exit(1)
  })
}
