import fs from 'node:fs'
import path from 'node:path'

import { assertValidReleaseManifest } from './release-authority.mjs'
import { stageBundledRuntime } from './stage-bundled-runtime.mjs'

export function stageAndReadRuntimeIdentity(options) {
  const releaseIdentity = assertValidReleaseManifest(options.releaseManifest)
  const manifest = stageBundledRuntime(options)
  const saved = JSON.parse(fs.readFileSync(path.join(options.destination, 'runtime-manifest.json'), 'utf8'))
  if (saved.schemaVersion !== 2) throw new Error('staged runtime schemaVersion must be 2')
  if (saved.releaseIdentity?.manifestSha256 !== releaseIdentity.manifestSha256) {
    throw new Error('staged runtime release identity drift')
  }
  return { manifest, saved }
}