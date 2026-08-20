import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { createReleaseManifest } from './release-authority.mjs'
import { assertAuthorityAllowsManifest, advanceReleaseAuthority, initializeReleaseAuthority, readReleaseAuthority } from './release-state.mjs'

function fixture() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-release-state-'))
  fs.writeFileSync(path.join(root, 'source.txt'), 'one')
  const manifest = createReleaseManifest({ root, upstreamVersion: '0.19.0', frameworkVersion: '0.2.0-rc', clientVersion: '0.2.0-rc', runtimeVersion: '0.2.0-rc', releaseState: 'local', sourceFiles: ['source.txt'] })
  return { root, file: path.join(root, 'authority.json'), manifest }
}

test('release authority is persistent and advances exactly one stage', () => {
  const { root, file, manifest } = fixture()
  try {
    const local = initializeReleaseAuthority({ file, manifest })
    assert.equal(local.state, 'local')
    const canary = advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: local.epoch })
    assert.equal(canary.state, 'canary')
    assert.deepEqual(readReleaseAuthority(file), canary)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('release authority rejects stale writers and stage skipping', () => {
  const { root, file, manifest } = fixture()
  try {
    const local = initializeReleaseAuthority({ file, manifest })
    assert.throws(() => advanceReleaseAuthority({ file, manifest, targetState: 'rollout', expectedEpoch: local.epoch }), /advance exactly one stage/)
    advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: local.epoch })
    assert.throws(() => advanceReleaseAuthority({ file, manifest, targetState: 'rollout', expectedEpoch: local.epoch }), /epoch conflict/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('different immutable bytes freeze release authority', () => {
  const { root, file, manifest } = fixture()
  try {
    initializeReleaseAuthority({ file, manifest })
    fs.writeFileSync(path.join(root, 'source.txt'), 'changed')
    const changed = createReleaseManifest({ root, upstreamVersion: '0.19.0', frameworkVersion: '0.2.0-rc', clientVersion: '0.2.0-rc', runtimeVersion: '0.2.0-rc', releaseState: 'local', sourceFiles: ['source.txt'] })
    assert.throws(() => initializeReleaseAuthority({ file, manifest: changed }), /conflict/)
    assert.equal(readReleaseAuthority(file).state, 'frozen')
    assert.throws(() => advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: 2 }), /frozen/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('stage advance keeps the immutable manifest digest and still allows the same manifest', () => {
  const { root, file, manifest } = fixture()
  try {
    const local = initializeReleaseAuthority({ file, manifest })
    const canary = advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: local.epoch })
    assert.equal(canary.state, 'canary')
    assert.equal(canary.manifestSha256, manifest.manifestSha256)
    assert.equal(assertAuthorityAllowsManifest({ authority: canary, manifest }), true)
    const rebuilt = createReleaseManifest({ root, upstreamVersion: '0.19.0', frameworkVersion: '0.2.0-rc', clientVersion: '0.2.0-rc', runtimeVersion: '0.2.0-rc', releaseState: 'canary', sourceFiles: ['source.txt'] })
    assert.throws(() => assertAuthorityAllowsManifest({ authority: canary, manifest: rebuilt }), /conflict/)
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})

test('release authority rejects a second concurrent writer via the exclusive lock', () => {
  const { root, file, manifest } = fixture()
  try {
    const local = initializeReleaseAuthority({ file, manifest })
    fs.writeFileSync(`${file}.lock`, 'held-by-other')
    assert.throws(() => advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: local.epoch }), /busy/)
    fs.rmSync(`${file}.lock`)
    const canary = advanceReleaseAuthority({ file, manifest, targetState: 'canary', expectedEpoch: local.epoch })
    assert.equal(canary.state, 'canary')
  } finally { fs.rmSync(root, { recursive: true, force: true }) }
})
