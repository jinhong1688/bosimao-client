import fs from 'node:fs'
import path from 'node:path'

import { stampExeIdentity } from './set-exe-identity.mjs'

export function assertPackedReleaseIdentity(appOutDir) {
  const resources = path.join(appOutDir, 'resources')
  const anchorPath = path.join(resources, 'release-identity-anchor.json')
  const manifestPath = path.join(resources, 'bosimao-runtime', 'runtime-manifest.json')
  let anchor
  let manifest
  try {
    anchor = JSON.parse(fs.readFileSync(anchorPath, 'utf8'))
    manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8'))
  } catch (error) {
    throw new Error(`packed release identity is missing or invalid: ${error.message}`)
  }
  if (
    anchor?.schemaVersion !== 1 ||
    !/^[0-9a-f]{64}$/i.test(String(anchor.manifestSha256 || '')) ||
    anchor.manifestSha256 !== manifest?.releaseIdentity?.manifestSha256
  ) {
    throw new Error('packed release identity does not match the runtime manifest')
  }
  return true
}

export default async function afterPack(context) {
  // Release-integrity gate, not cosmetic: missing/mismatched material must stop
  // packaging on every platform before an unusable runtime ships.
  assertPackedReleaseIdentity(context.appOutDir)

  if (context.electronPlatformName !== 'win32') {
    return
  }

  const productName = context.packager?.appInfo?.productFilename || 'Hermes'
  const exe = path.join(context.appOutDir, `${productName}.exe`)
  const desktopRoot = path.resolve(import.meta.dirname, '..')

  try {
    await stampExeIdentity(exe, desktopRoot)
  } catch (err) {
    // Never fail the build over a cosmetic stamp.
    console.warn(`[after-pack] exe identity stamp failed (${err.message}); Hermes.exe keeps the stock Electron icon`)
  }
}
