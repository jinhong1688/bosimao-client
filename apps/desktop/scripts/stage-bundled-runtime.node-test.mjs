import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import test from 'node:test'

import { inspectRuntime, runtimeFileAllowed, stageBundledRuntime } from './stage-bundled-runtime.mjs'
import { createReleaseManifest } from './release-authority.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-runtime-source-'))
  fs.mkdirSync(path.join(root, 'hermes_cli'), { recursive: true })
  fs.writeFileSync(path.join(root, 'hermes_cli', 'main.py'), 'print("ok")\n')
  fs.mkdirSync(path.join(root, 'venv', 'Scripts'), { recursive: true })
  fs.writeFileSync(path.join(root, 'venv', 'Scripts', 'python.exe'), 'MZ')
  fs.writeFileSync(path.join(root, 'venv', 'python311.dll'), 'dll')
  fs.mkdirSync(path.join(root, 'plugins'), { recursive: true })
  fs.writeFileSync(path.join(root, 'plugins', 'role.py'), 'ROLE=True\n')
  fs.writeFileSync(path.join(root, '.env'), 'SECRET=do-not-copy\n')
  fs.mkdirSync(path.join(root, 'workspace'), { recursive: true })
  fs.writeFileSync(path.join(root, 'workspace', 'customer.txt'), 'private\n')
  fs.mkdirSync(path.join(root, 'ledger'), { recursive: true })
  fs.writeFileSync(path.join(root, 'ledger', 'audit.jsonl'), '{}\n')
  return root
}

function releaseManifest(root, version = '0.1.2-rc') {
  return createReleaseManifest({
    root,
    upstreamVersion: '0.19.0',
    frameworkVersion: version,
    clientVersion: version,
    runtimeVersion: version,
    releaseState: 'local',
    sourceFiles: ['hermes_cli/main.py', 'plugins/role.py']
  })
}

test('runtime allow-list rejects customer state and credential surfaces', () => {
  for (const blocked of ['.env', 'workspace/customer.txt', 'ledger/audit.jsonl', 'state.db', 'cache/x', 'x.pyc', 'docs/internal.md', 'tests/test_x.py', 'README.md']) {
    assert.equal(runtimeFileAllowed(blocked), false, blocked)
  }
  for (const architectureOnly of ['venv/Lib/site-packages/pip/_vendor/distlib/t64-arm.exe', 'venv/Lib/site-packages/setuptools/gui-arm64.exe']) {
    assert.equal(runtimeFileAllowed(architectureOnly), false, architectureOnly)
  }
  assert.equal(runtimeFileAllowed('hermes_cli/main.py'), true)
  assert.equal(runtimeFileAllowed('cron/scheduler.py'), true)
  assert.equal(runtimeFileAllowed('venv/Scripts/python.exe'), true)
})

test('inspection requires the runtime entrypoint and a usable environment', () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-runtime-invalid-'))
  assert.throws(() => inspectRuntime(root, { platform: 'win32' }), /hermes_cli/)
  fs.mkdirSync(path.join(root, 'hermes_cli'), { recursive: true })
  fs.writeFileSync(path.join(root, 'hermes_cli', 'main.py'), '')
  assert.throws(() => inspectRuntime(root, { platform: 'win32' }), /usable/)
  fs.rmSync(root, { recursive: true, force: true })
})

test('ordinary machine-bound venv is rejected as non-portable', () => {
  const source = fixture()
  try {
    fs.rmSync(path.join(source, 'venv', 'python311.dll'))
    assert.throws(() => inspectRuntime(source, { platform: 'win32' }), /not portable/)
  } finally {
    fs.rmSync(source, { recursive: true, force: true })
  }
})

test('staging binds runtime bytes to app version without copying customer data', () => {
  const source = fixture()
  const destination = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-runtime-dest-'))
  fs.rmSync(destination, { recursive: true, force: true })
  try {
    const manifest = stageBundledRuntime({
      source, destination, appVersion: '0.1.2-rc', platform: 'win32',
      releaseManifest: releaseManifest(source),
      spawn: () => ({ status: 0, stdout: 'BOSIMAO_RUNTIME_OK' })
    })
    assert.equal(manifest.appVersion, '0.1.2-rc')
    assert.match(manifest.treeSha256, /^[0-9a-f]{64}$/)
    assert.equal(fs.existsSync(path.join(destination, 'hermes_cli', 'main.py')), true)
    assert.equal(fs.existsSync(path.join(destination, 'venv', 'Scripts', 'python.exe')), true)
    assert.equal(fs.existsSync(path.join(destination, '.env')), false)
    assert.equal(fs.existsSync(path.join(destination, 'workspace')), false)
    assert.equal(fs.existsSync(path.join(destination, 'ledger')), false)
    const saved = JSON.parse(fs.readFileSync(path.join(destination, 'runtime-manifest.json'), 'utf8'))
    assert.equal(saved.treeSha256, manifest.treeSha256)
  } finally {
    fs.rmSync(source, { recursive: true, force: true })
    fs.rmSync(destination, { recursive: true, force: true })
  }
})


test('a copied but non-runnable runtime is deleted and blocks packaging', () => {
  const source = fixture()
  const destination = path.join(os.tmpdir(), `bosimao-runtime-failed-${Date.now()}`)
  try {
    assert.throws(
      () => stageBundledRuntime({
        source, destination, appVersion: '0.1.2-rc', platform: 'win32',
        releaseManifest: releaseManifest(source),
        spawn: () => ({ status: 1, stdout: '', stderr: 'broken venv' })
      }),
      /deep import probe/
    )
    assert.equal(fs.existsSync(destination), false)
  } finally {
    fs.rmSync(source, { recursive: true, force: true })
    fs.rmSync(destination, { recursive: true, force: true })
  }
})
