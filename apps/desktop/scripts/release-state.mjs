import fs from 'node:fs'
import path from 'node:path'

import { assertReleaseTransition, assertValidReleaseManifest } from './release-authority.mjs'

function readJson(file) {
  return JSON.parse(fs.readFileSync(file, 'utf8'))
}

function atomicWriteJson(file, value) {
  fs.mkdirSync(path.dirname(file), { recursive: true })
  const temp = `${file}.${process.pid}.${Date.now()}.tmp`
  fs.writeFileSync(temp, JSON.stringify(value, null, 2) + '\n', 'utf8')
  fs.renameSync(temp, file)
}

/**
 * Cross-process exclusive lock around release-authority mutations.
 * A second writer must fail fast instead of racing read->verify->write.
 */
function withAuthorityLock(file, fn) {
  const lock = `${file}.lock`
  const deadline = Date.now() + 5000
  let fd = null
  while (Date.now() < deadline) {
    try {
      fd = fs.openSync(lock, 'wx')
      break
    } catch (error) {
      if (error?.code !== 'EEXIST') throw error
      Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 20)
    }
  }
  if (fd === null) throw new Error('release authority is busy: another writer holds the lock')
  try {
    return fn()
  } finally {
    fs.closeSync(fd)
    try { fs.unlinkSync(lock) } catch { /* already gone */ }
  }
}

export function readReleaseAuthority(file) {
  const value = readJson(file)
  if (value?.schemaVersion !== 1) throw new Error('release authority schemaVersion is invalid')
  if (!Number.isInteger(value.epoch) || value.epoch < 1) throw new Error('release authority epoch is invalid')
  if (!/^[0-9a-f]{64}$/i.test(String(value.manifestSha256 || ''))) throw new Error('release authority manifestSha256 is invalid')
  if (!['local', 'canary', 'rollout', 'customer-open', 'frozen'].includes(value.state)) throw new Error('release authority state is invalid')
  return value
}

/**
 * The immutable manifest identity must match the authority-bound digest and the
 * authority must not be frozen. The manifest's own `releaseState` is the stage
 * the artifact was BUILT for; it is intentionally decoupled from the authority's
 * current deployment stage so a stage advance never changes the bundle digest.
 */
export function assertAuthorityAllowsManifest({ authority, manifest }) {
  assertValidReleaseManifest(manifest)
  if (authority.state === 'frozen') throw new Error('release authority is frozen')
  if (authority.manifestSha256 !== manifest.manifestSha256) {
    throw new Error('release authority conflict: manifest bytes changed')
  }
  return true
}

export function initializeReleaseAuthority({ file, manifest }) {
  assertValidReleaseManifest(manifest)
  return withAuthorityLock(file, () => {
    if (fs.existsSync(file)) {
      const current = readReleaseAuthority(file)
      if (current.manifestSha256 !== manifest.manifestSha256) {
        const frozen = { ...current, state: 'frozen', conflictManifestSha256: manifest.manifestSha256, epoch: current.epoch + 1 }
        atomicWriteJson(file, frozen)
        throw new Error('release authority conflict: same channel has different immutable bytes')
      }
      return current
    }
    const initial = { schemaVersion: 1, epoch: 1, state: 'local', manifestSha256: manifest.manifestSha256 }
    atomicWriteJson(file, initial)
    return initial
  })
}

export function advanceReleaseAuthority({ file, manifest, targetState, expectedEpoch }) {
  assertValidReleaseManifest(manifest)
  return withAuthorityLock(file, () => {
    const current = readReleaseAuthority(file)
    assertAuthorityAllowsManifest({ authority: current, manifest })
    if (current.epoch !== expectedEpoch) throw new Error('release authority epoch conflict')
    assertReleaseTransition(current.state, targetState)
    const next = { ...current, state: targetState, epoch: current.epoch + 1 }
    atomicWriteJson(file, next)
    return next
  })
}
