#!/usr/bin/env node
/**
 * stage-bundled-runtime-cli.mjs — E1.1 v0.4 + F1 合入版
 * verify 强制（E1.1 质疑 7）：默认 verify=deep-probe；--no-verify 必须同时显式设置
 * 环境变量 E1_ALLOW_SKIP_VERIFY=1，否则报错退出；跳过时输出醒目 WARNING
 * 且 manifest 记 verifySkipped=true（CI 门禁读该字段判 FAIL）。
 * release 强制（F1）：BOSIMAO_RELEASE_MANIFEST + BOSIMAO_RELEASE_AUTHORITY 必填，
 * 且 release authority 状态须与 manifest 一致（合入后两者并存）。
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

import { stageBundledRuntime } from './stage-bundled-runtime.mjs'
import { initializeReleaseAuthority, assertAuthorityAllowsManifest } from './release-state.mjs'

const here = path.dirname(fileURLToPath(import.meta.url))
const desktopRoot = path.resolve(here, '..')
const source = process.env.BOSIMAO_RUNTIME_SOURCE || ''
const pkg = JSON.parse(fs.readFileSync(path.join(desktopRoot, 'package.json'), 'utf8'))
const releaseManifestPath = String(process.env.BOSIMAO_RELEASE_MANIFEST || '').trim()
if (!releaseManifestPath) {
  console.error('[stage-bundled-runtime] ERROR: BOSIMAO_RELEASE_MANIFEST is required')
  process.exit(2)
}
const releaseManifest = JSON.parse(fs.readFileSync(path.resolve(releaseManifestPath), 'utf8'))
const releaseAuthorityPath = String(process.env.BOSIMAO_RELEASE_AUTHORITY || '').trim()
if (!releaseAuthorityPath) {
  console.error('[stage-bundled-runtime] ERROR: BOSIMAO_RELEASE_AUTHORITY is required')
  process.exit(2)
}
const releaseAuthority = initializeReleaseAuthority({ file: path.resolve(releaseAuthorityPath), manifest: releaseManifest })
try {
  assertAuthorityAllowsManifest({ authority: releaseAuthority, manifest: releaseManifest })
} catch (error) {
  console.error(`[stage-bundled-runtime] ERROR: ${error.message}`)
  process.exit(2)
}

const noVerify = process.argv.includes('--no-verify')
if (noVerify && process.env.E1_ALLOW_SKIP_VERIFY !== '1') {
  console.error('[stage-bundled-runtime] ERROR: --no-verify requires E1_ALLOW_SKIP_VERIFY=1 (verify is mandatory, E1.1 v0.4)')
  process.exit(2)
}
if (noVerify) {
  console.warn('[stage-bundled-runtime] WARNING: verify SKIPPED (E1_ALLOW_SKIP_VERIFY=1) — manifest will carry verifySkipped=true')
}

const manifest = stageBundledRuntime({
  source,
  appVersion: pkg.version,
  releaseManifest,
  verify: !noVerify,
  verifyKind: 'deep-probe'
})
console.log(`[stage-bundled-runtime] ${manifest.fileCount} files ${manifest.treeSha256} verify=${manifest.verifyKind}`)
