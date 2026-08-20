import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { test } from 'vitest'

import {
  clearPendingInstallRollback,
  createInstallVerificationGate,
  freezeInstallSnapshot,
  freezeInstallSnapshotAsync,
  incrementInstallBootAttempt,
  pendingInstallRequiresRollback,
  pendingInstallRollbackPath,
  readPendingInstallRollback,
  restoreInstallSnapshot,
  verifyInstallSnapshot,
  verifyInstallSnapshotAsync,
  writePendingInstallRollback,
  writePendingInstallRollbackAsync
} from './app-install-rollback'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-install-rollback-'))
  const installRoot = path.join(root, 'install')
  const rollbackRoot = path.join(root, 'rollback')
  const businessData = path.join(root, 'business-data')
  fs.mkdirSync(path.join(installRoot, 'resources', 'bosimao-runtime'), { recursive: true })
  fs.mkdirSync(businessData, { recursive: true })
  fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'OLD-CLIENT')
  fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'OLD-KERNEL')
  fs.writeFileSync(path.join(businessData, 'ledger.json'), '{"orders":7}')

  return { root, installRoot, rollbackRoot, businessData }
}

test('destructive failed upgrade restores old client and old bundled kernel while preserving business data', () => {
  const f = fixture()

  try {
    const snapshot = freezeInstallSnapshot({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    writePendingInstallRollback(f.rollbackRoot, snapshot, '0.2.0')

    fs.writeFileSync(path.join(f.installRoot, 'Bosimao.exe'), 'NEW-BROKEN-CLIENT')
    fs.writeFileSync(path.join(f.installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'NEW-BROKEN-KERNEL')
    fs.writeFileSync(path.join(f.businessData, 'ledger.json'), '{"orders":8}')

    const restored = restoreInstallSnapshot({
      installRoot: f.installRoot,
      snapshot: readPendingInstallRollback(f.rollbackRoot)!.snapshot,
      protectedDataPath: f.businessData
    })

    assert.equal(restored.appVersion, '0.1.1')
    assert.equal(fs.readFileSync(path.join(f.installRoot, 'Bosimao.exe'), 'utf8'), 'OLD-CLIENT')
    assert.equal(
      fs.readFileSync(path.join(f.installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'utf8'),
      'OLD-KERNEL'
    )
    assert.equal(fs.readFileSync(path.join(f.businessData, 'ledger.json'), 'utf8'), '{"orders":8}')
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('snapshot tamper blocks rollback before install bytes are touched', () => {
  const f = fixture()

  try {
    const snapshot = freezeInstallSnapshot({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    fs.writeFileSync(path.join(snapshot.snapshotPath, 'Bosimao.exe'), 'TAMPERED')
    fs.writeFileSync(path.join(f.installRoot, 'Bosimao.exe'), 'NEW-CLIENT')

    assert.equal(verifyInstallSnapshot(snapshot), false)
    assert.throws(
      () => restoreInstallSnapshot({ installRoot: f.installRoot, snapshot, protectedDataPath: f.businessData }),
      /integrity/
    )
    assert.equal(fs.readFileSync(path.join(f.installRoot, 'Bosimao.exe'), 'utf8'), 'NEW-CLIENT')
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('pending state survives restart, counts boot attempts, and can be cleared only after verification', () => {
  const f = fixture()

  try {
    const snapshot = freezeInstallSnapshot({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = writePendingInstallRollback(f.rollbackRoot, snapshot, '0.2.0')
    assert.equal(pendingPath, pendingInstallRollbackPath(f.rollbackRoot))
    assert.equal(incrementInstallBootAttempt(f.rollbackRoot)?.attempts, 1)
    assert.equal(readPendingInstallRollback(f.rollbackRoot)?.targetVersion, '0.2.0')
    clearPendingInstallRollback(f.rollbackRoot)
    assert.equal(readPendingInstallRollback(f.rollbackRoot), null)
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('rollback refuses a business-data path nested inside the replaceable install tree', () => {
  const f = fixture()

  try {
    const snapshot = freezeInstallSnapshot({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    assert.throws(
      () => restoreInstallSnapshot({ installRoot: f.installRoot, snapshot, protectedDataPath: path.join(f.installRoot, 'data') }),
      /outside the install root/
    )
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})


test('verification timeout permanently rejects a late healthy result', () => {
  const gate = createInstallVerificationGate()
  assert.equal(gate.canCommit(), true)
  gate.expire()
  assert.equal(gate.canCommit(), false)
})

test('rollback request permanently rejects a later healthy result', () => {
  const gate = createInstallVerificationGate()
  gate.requestRollback()
  assert.equal(gate.canCommit(), false)
})

test('pending target mismatch and repeated boot both fail closed', () => {
  const pending = {
    schemaVersion: 1 as const,
    sourceVersion: '0.1.1',
    targetVersion: '0.2.0',
    attempts: 1,
    snapshot: {} as never
  }

  assert.equal(pendingInstallRequiresRollback(pending, '0.1.1'), true)
  assert.equal(pendingInstallRequiresRollback(pending, '0.2.0'), false)
  assert.equal(pendingInstallRequiresRollback({ ...pending, attempts: 2 }, '0.2.0'), true)
})

test('async freeze yields the same snapshot bytes as the sync path and reports progress to 100', async () => {
  const f = fixture()

  try {
    const progress: Array<{ phase: string; percent: number }> = []

    const asyncSnapshot = await freezeInstallSnapshotAsync({
      installRoot: f.installRoot,
      rollbackRoot: f.rollbackRoot,
      appVersion: '0.1.1',
      onProgress: entry => progress.push(entry)
    })

    const syncSnapshot = freezeInstallSnapshot({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    assert.equal(asyncSnapshot.fileCount, syncSnapshot.fileCount)
    assert.equal(asyncSnapshot.treeSha256, syncSnapshot.treeSha256)
    assert.equal(progress.length > 0, true)
    assert.equal(progress.some(p => p.phase === 'copy' && p.percent > 0), true)
    assert.equal(progress.some(p => p.phase === 'hash' && p.percent > 0), true)
    assert.equal(progress[progress.length - 1].percent, 100)
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})

test('async pending write interoperates with the sync reader', async () => {
  const f = fixture()

  try {
    const snapshot = await freezeInstallSnapshotAsync({ installRoot: f.installRoot, rollbackRoot: f.rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = await writePendingInstallRollbackAsync(f.rollbackRoot, snapshot, '0.2.0')
    assert.equal(pendingPath, pendingInstallRollbackPath(f.rollbackRoot))
    assert.equal(readPendingInstallRollback(f.rollbackRoot)?.targetVersion, '0.2.0')
    assert.equal(await verifyInstallSnapshotAsync(snapshot), true)
    fs.writeFileSync(path.join(snapshot.snapshotPath, 'Bosimao.exe'), 'TAMPERED')
    assert.equal(await verifyInstallSnapshotAsync(snapshot), false)
  } finally {
    fs.rmSync(f.root, { recursive: true, force: true })
  }
})
