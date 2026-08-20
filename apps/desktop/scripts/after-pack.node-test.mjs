import assert from 'node:assert/strict'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import test from 'node:test'

import { assertPackedReleaseIdentity } from './after-pack.mjs'

function fixture() {
  const appOutDir = fs.mkdtempSync(path.join(os.tmpdir(), 'bosimao-after-pack-'))
  const resources = path.join(appOutDir, 'resources')
  fs.mkdirSync(path.join(resources, 'bosimao-runtime'), { recursive: true })
  const digest = 'a'.repeat(64)
  fs.writeFileSync(
    path.join(resources, 'release-identity-anchor.json'),
    JSON.stringify({ schemaVersion: 1, manifestSha256: digest })
  )
  fs.writeFileSync(
    path.join(resources, 'bosimao-runtime', 'runtime-manifest.json'),
    JSON.stringify({ releaseIdentity: { manifestSha256: digest } })
  )
  return { appOutDir, resources }
}

test('packed release identity accepts matching anchor and runtime manifest', () => {
  const { appOutDir } = fixture()
  try {
    assert.equal(assertPackedReleaseIdentity(appOutDir), true)
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true })
  }
})

test('packed release identity stops packaging when the anchor is missing', () => {
  const { appOutDir, resources } = fixture()
  try {
    fs.rmSync(path.join(resources, 'release-identity-anchor.json'))
    assert.throws(() => assertPackedReleaseIdentity(appOutDir), /missing or invalid/)
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true })
  }
})

test('packed release identity stops packaging on digest mismatch', () => {
  const { appOutDir, resources } = fixture()
  try {
    fs.writeFileSync(
      path.join(resources, 'release-identity-anchor.json'),
      JSON.stringify({ schemaVersion: 1, manifestSha256: 'b'.repeat(64) })
    )
    assert.throws(() => assertPackedReleaseIdentity(appOutDir), /does not match/)
  } finally {
    fs.rmSync(appOutDir, { recursive: true, force: true })
  }
})
