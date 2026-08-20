import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

export interface InstallSnapshot {
  schemaVersion: 1
  appVersion: string
  fileCount: number
  treeSha256: string
  snapshotPath: string
}

export interface PendingInstallRollback {
  schemaVersion: 1
  sourceVersion: string
  targetVersion: string
  attempts: number
  snapshot: InstallSnapshot
}

function normalizedRelative(root: string, file: string) {
  return path.relative(root, file).split(path.sep).join('/')
}

function collectFiles(root: string) {
  const files: string[] = []

  const visit = (dir: string) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, entry.name)

      if (entry.isDirectory()) {visit(full)}
      else if (entry.isFile()) {files.push(normalizedRelative(root, full))}
    }
  }

  visit(root)

  return files.sort()
}

function hashFiles(root: string, files: string[]) {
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

function assertOutsideInstallRoot(installRoot: string, protectedDataPath: string) {
  const relative = path.relative(path.resolve(installRoot), path.resolve(protectedDataPath))

  if (!relative || (!relative.startsWith('..') && !path.isAbsolute(relative))) {
    throw new Error('business data must stay outside the install root')
  }
}


function stagingOrphans(target, marker) {
  const parent = path.dirname(target)
  const base = path.basename(target)

  if (!fs.existsSync(parent)) {return []}

  return fs.readdirSync(parent).filter(name => name.startsWith(base + marker) && name !== base + marker + process.pid).map(name => path.join(parent, name))
}

function removeStagingOrphans(target, marker) {
  for (const p of stagingOrphans(target, marker)) {fs.rmSync(p, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })}
}

function renameWithRetry(from, to, attempts = 10) {
  let lastErr

  for (let i = 0; i < attempts; i++) {
    try { fs.renameSync(from, to);

 return } catch (err) { lastErr = err; Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 120 * (i + 1)) }
  }

  throw lastErr
}

function swapIntoPlace(staging, target) {
  const backup = target + '.rollback-old-' + process.pid
  removeStagingOrphans(target, '.rollback-old-')
  fs.rmSync(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })

  if (fs.existsSync(target)) {renameWithRetry(target, backup)}

  try { renameWithRetry(staging, target) } catch (err) {
    if (fs.existsSync(backup)) { try { renameWithRetry(backup, target) } catch {} }
    throw err
  }

  fs.rmSync(backup, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
}

export function freezeInstallSnapshot({
  installRoot,
  rollbackRoot,
  appVersion
}: {
  installRoot: string
  rollbackRoot: string
  appVersion: string
}): InstallSnapshot {
  const source = path.resolve(installRoot)

  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {throw new Error('install root is unavailable')}
  fs.mkdirSync(rollbackRoot, { recursive: true })
  const snapshotPath = path.join(path.resolve(rollbackRoot), 'previous-install')
  const staging = `${snapshotPath}.staging-${process.pid}`
  removeStagingOrphans(snapshotPath, '.staging-')
  fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
  fs.cpSync(source, staging, { recursive: true, force: false, errorOnExist: true })
  swapIntoPlace(staging, snapshotPath)
  const files = collectFiles(snapshotPath)

  if (files.length < 1) {throw new Error('install snapshot is empty')}

  return {
    schemaVersion: 1,
    appVersion: String(appVersion || '').trim(),
    fileCount: files.length,
    treeSha256: hashFiles(snapshotPath, files),
    snapshotPath
  }
}

export function verifyInstallSnapshot(snapshot: InstallSnapshot) {
  if (snapshot.schemaVersion !== 1 || !snapshot.appVersion) {return false}

  if (!fs.existsSync(snapshot.snapshotPath) || !fs.statSync(snapshot.snapshotPath).isDirectory()) {return false}
  const files = collectFiles(snapshot.snapshotPath)

  return files.length === snapshot.fileCount && hashFiles(snapshot.snapshotPath, files) === snapshot.treeSha256
}

export function pendingInstallRollbackPath(rollbackRoot: string) {
  return path.join(path.resolve(rollbackRoot), 'pending-install-rollback.json')
}

export function writePendingInstallRollback(rollbackRoot: string, snapshot: InstallSnapshot, targetVersion: string) {
  if (!verifyInstallSnapshot(snapshot)) {throw new Error('rollback snapshot integrity check failed')}

  const pending: PendingInstallRollback = {
    schemaVersion: 1,
    sourceVersion: snapshot.appVersion,
    targetVersion: String(targetVersion || '').trim(),
    attempts: 0,
    snapshot
  }

  if (!pending.targetVersion) {throw new Error('targetVersion is required')}
  fs.mkdirSync(rollbackRoot, { recursive: true })
  const pendingPath = pendingInstallRollbackPath(rollbackRoot)
  fs.writeFileSync(pendingPath, `${JSON.stringify(pending, null, 2)}\n`, 'utf8')

  return pendingPath
}

export function readPendingInstallRollback(rollbackRoot: string): PendingInstallRollback | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(pendingInstallRollbackPath(rollbackRoot), 'utf8'))

    if (parsed?.schemaVersion !== 1 || !parsed.snapshot || !parsed.targetVersion) {return null}

    return parsed as PendingInstallRollback
  } catch {
    return null
  }
}

export function incrementInstallBootAttempt(rollbackRoot: string) {
  const pending = readPendingInstallRollback(rollbackRoot)

  if (!pending) {return null}
  pending.attempts += 1
  fs.writeFileSync(pendingInstallRollbackPath(rollbackRoot), `${JSON.stringify(pending, null, 2)}\n`, 'utf8')

  return pending
}


export function pendingInstallRequiresRollback(pending: PendingInstallRollback, runningVersion: string) {
  return pending.targetVersion !== String(runningVersion || '').trim() || pending.attempts > 1
}

export function createInstallVerificationGate() {
  let expired = false
  let rollbackRequested = false

  return {
    expire() {
      expired = true
    },
    requestRollback() {
      rollbackRequested = true
    },
    canCommit() {
      return !expired && !rollbackRequested
    }
  }
}

export function clearPendingInstallRollback(rollbackRoot: string) {
  fs.rmSync(pendingInstallRollbackPath(rollbackRoot), { force: true })
  fs.rmSync(path.join(path.resolve(rollbackRoot), 'previous-install'), { recursive: true, force: true })
}

async function collectFilesAsync(root: string) {
  const files: string[] = []

  const visit = async (dir: string) => {
    const entries = await fs.promises.readdir(dir, { withFileTypes: true })

    for (const entry of entries) {
      const full = path.join(dir, entry.name)

      if (entry.isDirectory()) {await visit(full)}
      else if (entry.isFile()) {files.push(normalizedRelative(root, full))}
    }
  }

  await visit(root)

  return files.sort()
}

function yieldToEventLoop() {
  return new Promise(resolve => setImmediate(resolve))
}

async function hashFilesAsync(root: string, files: string[], onProgress?: (percent: number) => void) {
  const hash = crypto.createHash('sha256')
  const total = Math.max(1, files.length)

  for (let i = 0; i < files.length; i++) {
    const relative = files[i]
    const name = Buffer.from(relative, 'utf8')
    const data = await fs.promises.readFile(path.join(root, ...relative.split('/')))
    const nameLength = Buffer.alloc(8)
    const dataLength = Buffer.alloc(8)
    nameLength.writeBigUInt64BE(BigInt(name.length))
    dataLength.writeBigUInt64BE(BigInt(data.length))
    hash.update(nameLength)
    hash.update(name)
    hash.update(dataLength)
    hash.update(data)

    if (i % 8 === 7 || i === files.length - 1) {
      await yieldToEventLoop()
      onProgress?.(Math.round(((i + 1) / total) * 100))
    }
  }

  return hash.digest('hex')
}

export interface FreezeProgress {
  phase: 'copy' | 'hash'
  percent: number
}

export async function freezeInstallSnapshotAsync({
  installRoot,
  rollbackRoot,
  appVersion,
  onProgress
}: {
  installRoot: string
  rollbackRoot: string
  appVersion: string
  onProgress?: (progress: FreezeProgress) => void
}): Promise<InstallSnapshot> {
  const source = path.resolve(installRoot)

  if (!fs.existsSync(source) || !fs.statSync(source).isDirectory()) {throw new Error('install root is unavailable')}
  await fs.promises.mkdir(rollbackRoot, { recursive: true })
  const snapshotPath = path.join(path.resolve(rollbackRoot), 'previous-install')
  const staging = `${snapshotPath}.staging-${process.pid}`
  removeStagingOrphans(snapshotPath, '.staging-')
  fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })

  const files = await collectFilesAsync(source)
  const total = Math.max(1, files.length)

  // copy phase: 0-60%
  let copied = 0
  const madeDirs = new Set<string>()

  for (const relative of files) {
    const target = path.join(staging, ...relative.split('/'))
    const targetDir = path.dirname(target)

    if (!madeDirs.has(targetDir)) {
      await fs.promises.mkdir(targetDir, { recursive: true })
      madeDirs.add(targetDir)
    }

    await fs.promises.copyFile(path.join(source, ...relative.split('/')), target)
    copied += 1

    if (copied % 24 === 0 || copied === total) {
      await yieldToEventLoop()
      onProgress?.({ phase: 'copy', percent: Math.round((copied / total) * 60) })
    }
  }

  swapIntoPlace(staging, snapshotPath)

  // hash phase: 60-100%
  const treeSha256 = await hashFilesAsync(snapshotPath, files, percent => {
    onProgress?.({ phase: 'hash', percent: 60 + Math.round(percent * 40 / 100) })
  })

  if (files.length < 1) {throw new Error('install snapshot is empty')}

  return {
    schemaVersion: 1,
    appVersion: String(appVersion || '').trim(),
    fileCount: files.length,
    treeSha256,
    snapshotPath
  }
}

export async function verifyInstallSnapshotAsync(snapshot: InstallSnapshot) {
  if (snapshot.schemaVersion !== 1 || !snapshot.appVersion) {return false}

  if (!fs.existsSync(snapshot.snapshotPath) || !fs.statSync(snapshot.snapshotPath).isDirectory()) {return false}
  const files = await collectFilesAsync(snapshot.snapshotPath)

  return files.length === snapshot.fileCount && (await hashFilesAsync(snapshot.snapshotPath, files)) === snapshot.treeSha256
}

export async function writePendingInstallRollbackAsync(rollbackRoot: string, snapshot: InstallSnapshot, targetVersion: string) {
  if (!(await verifyInstallSnapshotAsync(snapshot))) {throw new Error('rollback snapshot integrity check failed')}

  const pending: PendingInstallRollback = {
    schemaVersion: 1,
    sourceVersion: snapshot.appVersion,
    targetVersion: String(targetVersion || '').trim(),
    attempts: 0,
    snapshot
  }

  if (!pending.targetVersion) {throw new Error('targetVersion is required')}
  await fs.promises.mkdir(rollbackRoot, { recursive: true })
  const pendingPath = pendingInstallRollbackPath(rollbackRoot)
  await fs.promises.writeFile(pendingPath, `${JSON.stringify(pending, null, 2)}\n`, 'utf8')

  return pendingPath
}

export function restoreInstallSnapshot({
  installRoot,
  snapshot,
  protectedDataPath
}: {
  installRoot: string
  snapshot: InstallSnapshot
  protectedDataPath: string
}) {
  assertOutsideInstallRoot(installRoot, protectedDataPath)

  if (!verifyInstallSnapshot(snapshot)) {throw new Error('rollback snapshot integrity check failed')}
  const install = path.resolve(installRoot)
  const staging = `${install}.rollback-staging-${process.pid}`
  removeStagingOrphans(install, '.rollback-staging-')
  fs.rmSync(staging, { recursive: true, force: true, maxRetries: 5, retryDelay: 120 })
  fs.cpSync(snapshot.snapshotPath, staging, { recursive: true, force: false, errorOnExist: true })
  swapIntoPlace(staging, install)
  const files = collectFiles(install)

  if (files.length !== snapshot.fileCount || hashFiles(install, files) !== snapshot.treeSha256) {
    throw new Error('restored installation integrity check failed')
  }

  return snapshot
}
