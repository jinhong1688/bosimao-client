import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { freezeInstallSnapshot, writePendingInstallRollback } from '../electron/app-install-rollback.ts'
import { restorePendingInstall } from './app-install-rollback-helper.mjs'

test('rollback helper restores old client and bundled kernel without reverting business data', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-helper-rollback-'))
  const installRoot = path.join(root, 'install')
  const rollbackRoot = path.join(root, 'rollback')
  const businessRoot = path.join(root, 'business')
  try {
    fs.mkdirSync(path.join(installRoot, 'resources', 'bosimao-runtime'), { recursive: true })
    fs.mkdirSync(businessRoot, { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'OLD-CLIENT')
    fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'OLD-KERNEL')
    fs.writeFileSync(path.join(businessRoot, 'ledger.json'), '{"orders":7}')
    const snapshot = freezeInstallSnapshot({ installRoot, rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = writePendingInstallRollback(rollbackRoot, snapshot, '0.2.0')

    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'BROKEN-CLIENT')
    fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'BROKEN-KERNEL')
    fs.writeFileSync(path.join(businessRoot, 'ledger.json'), '{"orders":8}')
    const restored = restorePendingInstall({ installRoot, pendingPath })

    assert.equal(restored.appVersion, '0.1.1')
    assert.equal(fs.readFileSync(path.join(installRoot, 'Bosimao.exe'), 'utf8'), 'OLD-CLIENT')
    assert.equal(fs.readFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'utf8'), 'OLD-KERNEL')
    assert.equal(fs.readFileSync(path.join(businessRoot, 'ledger.json'), 'utf8'), '{"orders":8}')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('rollback helper rejects snapshot tamper before replacing the failed install', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-helper-tamper-'))
  const installRoot = path.join(root, 'install')
  const rollbackRoot = path.join(root, 'rollback')
  try {
    fs.mkdirSync(path.join(installRoot, 'resources', 'bosimao-runtime'), { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'OLD-CLIENT')
    fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'OLD-KERNEL')
    const snapshot = freezeInstallSnapshot({ installRoot, rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = writePendingInstallRollback(rollbackRoot, snapshot, '0.2.0')
    fs.writeFileSync(path.join(snapshot.snapshotPath, 'Bosimao.exe'), 'TAMPER')
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'BROKEN-CLIENT')

    assert.throws(() => restorePendingInstall({ installRoot, pendingPath }), /integrity/)
    assert.equal(fs.readFileSync(path.join(installRoot, 'Bosimao.exe'), 'utf8'), 'BROKEN-CLIENT')
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})


test('helper process waits for the live parent before replacing install bytes', async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-helper-parent-wait-'))
  const installRoot = path.join(root, 'install')
  const rollbackRoot = path.join(root, 'rollback')
  let parent
  let helper
  try {
    fs.mkdirSync(path.join(installRoot, 'resources', 'bosimao-runtime'), { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'OLD-CLIENT')
    fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'OLD-KERNEL')
    const snapshot = freezeInstallSnapshot({ installRoot, rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = writePendingInstallRollback(rollbackRoot, snapshot, '0.2.0')
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'BROKEN-CLIENT')

    parent = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    await new Promise((resolve, reject) => {
      parent.once('spawn', resolve)
      parent.once('error', reject)
    })
    helper = spawn(process.execPath, [
      path.join(import.meta.dirname, 'app-install-rollback-helper.mjs'),
      installRoot,
      pendingPath,
      String(parent.pid)
    ], { stdio: ['ignore', 'pipe', 'pipe'] })

    await new Promise(resolve => setTimeout(resolve, 350))
    assert.equal(fs.readFileSync(path.join(installRoot, 'Bosimao.exe'), 'utf8'), 'BROKEN-CLIENT')
    parent.kill()
    const exitCode = await new Promise((resolve, reject) => {
      helper.once('exit', resolve)
      helper.once('error', reject)
    })
    assert.equal(exitCode, 0)
    assert.equal(fs.readFileSync(path.join(installRoot, 'Bosimao.exe'), 'utf8'), 'OLD-CLIENT')
    assert.equal(fs.readFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'utf8'), 'OLD-KERNEL')
  } finally {
    if (parent && parent.exitCode === null) parent.kill()
    if (helper && helper.exitCode === null) helper.kill()
    fs.rmSync(root, { recursive: true, force: true })
  }
})

test('rollback helper cleans orphan staging dirs and leaves no swap residue', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-helper-orphan-'))
  const installRoot = path.join(root, 'install')
  const rollbackRoot = path.join(root, 'rollback')
  try {
    fs.mkdirSync(path.join(installRoot, 'resources', 'bosimao-runtime'), { recursive: true })
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'OLD-CLIENT')
    fs.writeFileSync(path.join(installRoot, 'resources', 'bosimao-runtime', 'kernel.bin'), 'OLD-KERNEL')
    const snapshot = freezeInstallSnapshot({ installRoot, rollbackRoot, appVersion: '0.1.1' })
    const pendingPath = writePendingInstallRollback(rollbackRoot, snapshot, '0.2.0')
    fs.writeFileSync(path.join(installRoot, 'Bosimao.exe'), 'BROKEN-CLIENT')
    const orphan = `${installRoot}.rollback-staging-12345`
    fs.mkdirSync(orphan, { recursive: true })
    fs.writeFileSync(path.join(orphan, 'stale.bin'), 'STALE')

    restorePendingInstall({ installRoot, pendingPath })

    assert.equal(fs.readFileSync(path.join(installRoot, 'Bosimao.exe'), 'utf8'), 'OLD-CLIENT')
    assert.equal(fs.existsSync(orphan), false)
    const siblings = fs.readdirSync(path.dirname(installRoot))
    assert.equal(siblings.some(n => n.includes('.rollback-staging-')), false)
    assert.equal(siblings.some(n => n.includes('.rollback-old-')), false)
  } finally {
    fs.rmSync(root, { recursive: true, force: true })
  }
})