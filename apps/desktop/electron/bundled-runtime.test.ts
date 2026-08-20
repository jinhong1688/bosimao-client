import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFileSync } from 'node:child_process'

import { test } from 'vitest'

import { resolveBundledRuntime, runtimeFileAllowedByPolicy, loadRuntimeFilePolicy } from './bundled-runtime'

function runtimeDigest(root: string, files: string[]) {
  const hash = crypto.createHash('sha256')
  for (const relative of files.sort()) {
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


function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`
  if (value && typeof value === 'object') {
    return `{${Object.entries(value as Record<string, unknown>).sort(([a], [b]) => a.localeCompare(b)).map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`).join(',')}}`
  }
  return JSON.stringify(value)
}

function releaseIdentity(root: string, version: string) {
  const runtimeFile = path.join(root, 'venv', 'Scripts', 'python.exe')
  const sourceHash = crypto.createHash('sha256')
  const relative = Buffer.from('venv/Scripts/python.exe')
  const data = fs.readFileSync(runtimeFile)
  const nameLength = Buffer.alloc(8); nameLength.writeBigUInt64BE(BigInt(relative.length))
  const dataLength = Buffer.alloc(8); dataLength.writeBigUInt64BE(BigInt(data.length))
  sourceHash.update(nameLength).update(relative).update(dataLength).update(data)
  const unsigned = { schemaVersion: 2, upstreamVersion: '0.19.0', frameworkVersion: version, clientVersion: version, runtimeVersion: version, releaseState: 'local', sourceFiles: ['venv/Scripts/python.exe'], sourceSha256: sourceHash.digest('hex') }
  return { ...unsigned, manifestSha256: crypto.createHash('sha256').update(canonicalJson(unsigned)).digest('hex') }
}

function fixture(version = '0.1.2-rc') {
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-resources-'))
  const root = path.join(resources, 'bosimao-runtime')
  fs.mkdirSync(path.join(root, 'venv', 'Scripts'), { recursive: true })
  fs.writeFileSync(path.join(root, 'venv', 'Scripts', 'python.exe'), 'MZ')
  const files = ['venv/Scripts/python.exe']
  fs.writeFileSync(
    path.join(root, 'runtime-manifest.json'),
    JSON.stringify({ schemaVersion: 2, appVersion: version, releaseIdentity: releaseIdentity(root, version), fileCount: files.length, treeSha256: runtimeDigest(root, files) })
  )
  fs.writeFileSync(path.join(resources, 'release-identity-anchor.json'), JSON.stringify({ schemaVersion: 1, manifestSha256: releaseIdentity(root, version).manifestSha256 }))
  fs.writeFileSync(
    path.join(root, 'runtime-file-policy.json'),
    JSON.stringify({
      schemaVersion: 1,
      allowedTopLevel: ['venv', 'hermes_cli', 'cli.py', 'setup.py', 'trajectory_compressor.py'],
      blockedAnyLevel: ['.env', '.git', '.pytest_cache', '__pycache__'],
      blockedRootOnly: ['cache', 'ledger', 'logs', 'memories', 'sessions', 'state.db', 'workspace', 'workspaces'],
      blockedSuffix: ['.pyc', '.pyo', '.log'],
      blockedArmSuffix: true
    })
  )
  return resources
}

test('accepts a version-bound bundled runtime whose covered bytes match the manifest', () => {
  const resources = fixture()
  try {
    const result = resolveBundledRuntime(resources, '0.1.2-rc')
    assert.equal(result?.appVersion, '0.1.2-rc')
    assert.match(result?.treeSha256 || '', /^[0-9a-f]{64}$/)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects runtime/client version skew', () => {
  const resources = fixture('0.1.1')
  try {
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a packaged runtime when its manifest is missing', () => {
  const resources = fixture()
  try {
    fs.rmSync(path.join(resources, 'bosimao-runtime', 'runtime-manifest.json'))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a packaged runtime with malformed integrity metadata', () => {
  const resources = fixture()
  try {
    const manifestPath = path.join(resources, 'bosimao-runtime', 'runtime-manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    fs.writeFileSync(manifestPath, JSON.stringify({ ...manifest, treeSha256: 'not-a-sha256' }))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})


test('rejects a manifest whose self-digest is rehashed without the package anchor', () => {
  const resources = fixture()
  try {
    const manifestPath = path.join(resources, 'bosimao-runtime', 'runtime-manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifest.releaseIdentity.frameworkVersion = 'attacker-rehashed'
    const { manifestSha256, ...unsigned } = manifest.releaseIdentity
    manifest.releaseIdentity.manifestSha256 = crypto.createHash('sha256').update(canonicalJson(unsigned)).digest('hex')
    fs.writeFileSync(manifestPath, JSON.stringify(manifest))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})
test('rejects a packaged runtime when a covered file is changed after staging', () => {
  const resources = fixture()
  try {
    fs.appendFileSync(path.join(resources, 'bosimao-runtime', 'venv', 'Scripts', 'python.exe'), 'tampered')
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a packaged runtime when a covered file is added after staging', () => {
  const resources = fixture()
  try {
    fs.writeFileSync(path.join(resources, 'bosimao-runtime', 'venv', 'extra.dll'), 'unexpected')
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a packaged runtime when a covered file is removed after staging', () => {
  const resources = fixture()
  try {
    fs.rmSync(path.join(resources, 'bosimao-runtime', 'venv', 'Scripts', 'python.exe'))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a manifest without a usable packaged environment', () => {
  const resources = fixture()
  try {
    fs.rmSync(path.join(resources, 'bosimao-runtime', 'venv'), { recursive: true, force: true })
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})


test('rejects a packaged runtime whose four-version release identity is changed', () => {
  const resources = fixture()
  try {
    const manifestPath = path.join(resources, 'bosimao-runtime', 'runtime-manifest.json')
    const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
    manifest.releaseIdentity.frameworkVersion = 'different'
    fs.writeFileSync(manifestPath, JSON.stringify(manifest))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('staged runtime carrying staging-only files resolves through the packaged startup resolver', () => {
  const version = '0.1.2-rc'
  const source = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-e2e-source-'))
  const resources = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-e2e-resources-'))
  const destination = path.join(resources, 'bosimao-runtime')
  try {
    fs.mkdirSync(path.join(source, 'hermes_cli'), { recursive: true })
    fs.writeFileSync(path.join(source, 'hermes_cli', 'main.py'), 'print("ok")\n')
    fs.mkdirSync(path.join(source, 'venv', 'Scripts'), { recursive: true })
    fs.writeFileSync(path.join(source, 'venv', 'Scripts', 'python.exe'), 'MZ')
    fs.writeFileSync(path.join(source, 'venv', 'python311.dll'), 'dll')
    fs.writeFileSync(path.join(source, 'cli.py'), 'print("cli")\n')
    fs.writeFileSync(path.join(source, 'setup.py'), 'print("setup")\n')
    fs.writeFileSync(path.join(source, 'trajectory_compressor.py'), 'print("tc")\n')
    const sourceFiles = ['cli.py', 'setup.py', 'trajectory_compressor.py', 'hermes_cli/main.py', 'venv/Scripts/python.exe', 'venv/python311.dll']
    const script = `
      import { createReleaseManifest } from './scripts/release-authority.mjs';
      import { stageBundledRuntime } from './scripts/stage-bundled-runtime.mjs';
      const manifest = createReleaseManifest({
        root: ${JSON.stringify(source)},
        upstreamVersion: '0.19.0',
        frameworkVersion: ${JSON.stringify(version)},
        clientVersion: ${JSON.stringify(version)},
        runtimeVersion: ${JSON.stringify(version)},
        releaseState: 'local',
        sourceFiles: ${JSON.stringify(sourceFiles)}
      });
      stageBundledRuntime({
        source: ${JSON.stringify(source)},
        destination: ${JSON.stringify(destination)},
        appVersion: ${JSON.stringify(version)},
        releaseManifest: manifest,
        platform: 'win32',
        spawn: () => ({ status: 0, stdout: 'BOSIMAO_RUNTIME_OK' })
      });
    `
    const result = execFileSync(process.execPath, ['-e', script], { encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
    const resolved = resolveBundledRuntime(resources, version)
    assert.notEqual(resolved, null)
    assert.equal(resolved?.appVersion, version)
  } finally {
    fs.rmSync(source, { recursive: true, force: true })
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('startup policy semantics match the shared runtime file policy', () => {
  const resources = fixture()
  try {
    const policy = loadRuntimeFilePolicy(path.join(resources, 'bosimao-runtime'))
    assert.equal(runtimeFileAllowedByPolicy('cli.py', policy), true)
    assert.equal(runtimeFileAllowedByPolicy('setup.py', policy), true)
    assert.equal(runtimeFileAllowedByPolicy('trajectory_compressor.py', policy), true)
    assert.equal(runtimeFileAllowedByPolicy('venv/Scripts/python.exe', policy), true)
    assert.equal(runtimeFileAllowedByPolicy('venv/.env', policy), false)
    assert.equal(runtimeFileAllowedByPolicy('venv/sub/cache', policy), true)
    assert.equal(runtimeFileAllowedByPolicy('cache/x', policy), false)
    assert.equal(runtimeFileAllowedByPolicy('hermes_cli/x.pyc', policy), false)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})

test('rejects a packaged runtime whose file policy is missing', () => {
  const resources = fixture()
  try {
    fs.rmSync(path.join(resources, 'bosimao-runtime', 'runtime-file-policy.json'))
    assert.equal(resolveBundledRuntime(resources, '0.1.2-rc'), null)
  } finally {
    fs.rmSync(resources, { recursive: true, force: true })
  }
})
