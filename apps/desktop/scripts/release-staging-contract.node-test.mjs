import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createReleaseManifest } from './release-authority.mjs'
import { stageAndReadRuntimeIdentity } from './release-staging-contract.mjs'

function fixture() {
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'release-contract-source-'))
  const destination = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'release-contract-dest-')), 'runtime')
  fs.mkdirSync(path.join(source, 'hermes_cli'), { recursive: true })
  fs.writeFileSync(path.join(source, 'hermes_cli', 'main.py'), 'print("ok")\n')
  fs.mkdirSync(path.join(source, 'venv', 'Scripts'), { recursive: true })
  fs.writeFileSync(path.join(source, 'venv', 'Scripts', 'python.exe'), 'MZ')
  fs.writeFileSync(path.join(source, 'venv', 'python311.dll'), 'dll')
  return { source, destination }
}

test('production staging emits the same schema-2 release identity contract consumed at startup', () => {
  const { source, destination } = fixture()
  const version = '0.1.2-rc'
  const releaseManifest = createReleaseManifest({ root: source, upstreamVersion: '0.19.0', frameworkVersion: version, clientVersion: version, runtimeVersion: version, releaseState: 'local', sourceFiles: ['hermes_cli/main.py'] })
  try {
    const { saved } = stageAndReadRuntimeIdentity({ source, destination, appVersion: version, releaseManifest, platform: 'win32', spawn: () => ({ status: 0, stdout: 'BOSIMAO_RUNTIME_OK' }) })
    assert.equal(saved.schemaVersion, 2)
    assert.equal(saved.releaseIdentity.manifestSha256, releaseManifest.manifestSha256)
  } finally {
    fs.rmSync(source, { recursive: true, force: true })
    fs.rmSync(path.dirname(destination), { recursive: true, force: true })
  }
})