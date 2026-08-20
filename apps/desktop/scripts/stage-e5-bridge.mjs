#!/usr/bin/env node
// stage-e5-bridge.mjs — stages the E5 Chrome bridge payload into dist/e5-bridge
//
// The e5-bridge module is plain CJS/UMD JavaScript + one packaged native-host
// executable (Node SEA). It must NOT be compiled through the renderer's TS
// pipeline, so we copy a clean subset into dist/e5-bridge where electron-builder
// picks it up via `extraResources`.
//
// What is staged (mirrors the product runtime):
//   extension/      — MV3 extension (unpacked, loaded by Edge/Chrome policy)
//   native-host/    — native-host.exe + install.js + build-exe.js + sea-config
//   mcp-server/     — self-hosted MCP server (spawned by electron main in v0.3)
//   scripts/        — edge-policy-install.js + diagnostics
//   test-site/      — local e2e test fixture (127.0.0.1:5173)
//   package.json    — module marker ("type": "commonjs")
//
// Excluded: keys/ (private key never ships), node_modules, evidence, *.blob,
// *.log, temp files. The native-host.exe is the already-packaged SEA binary
// (83MB) — verified artifact, regenerated via `npm run host:build-exe` when
// the Node version changes.

import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { isMain } from './utils.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const desktopRoot = resolve(here, '..')
const src = join(desktopRoot, 'e5-bridge')
const dest = join(desktopRoot, 'dist', 'e5-bridge')

const EXCLUDE_DIRS = new Set(['node_modules', 'keys', '.cft', 'evidence'])
const EXCLUDE_NAMES = /\.(blob|log)$|^\.|~$/
// host-manifest.generated.json 指向源目录绝对路径，打包后失效；
// 安装时由 install.js 按实际安装目录重新生成（生成物不入包）。
const EXCLUDE_FILES = new Set(['host-manifest.generated.json'])

function isExcludedFile(src, srcRoot) {
  const rel = src.slice(srcRoot.length + 1).replaceAll('\\', '/')
  return EXCLUDE_FILES.has(rel) || EXCLUDE_FILES.has(rel.split('/').pop())
}

// Sandbox-safe delete: rmSync may be proxied to a trash/safe-delete layer that
// can abort when a handle is briefly held (AV scan, indexer). Fall back to a
// best-effort per-entry clear so a transient lock never fails the stage.
function clearDest(destRoot) {
  if (!existsSync(destRoot)) return
  try {
    rmSync(destRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 })
    return
  } catch (err) {
    console.warn(`[stage-e5-bridge] rmSync failed (${err.message}); falling back to per-entry clear`)
  }
  if (!existsSync(destRoot)) return
  let entries
  try {
    entries = readdirSync(destRoot)
  } catch {
    return // 目录已在代理层被移除
  }
  for (const name of entries) {
    try {
      rmSync(join(destRoot, name), { recursive: true, force: true })
    } catch {
      /* best-effort */
    }
  }
}

export function stageEBridge(srcRoot = src, destRoot = dest) {
  if (!existsSync(srcRoot)) {
    throw new Error(`[stage-e5-bridge] source missing: ${srcRoot}`)
  }
  clearDest(destRoot)
  mkdirSync(destRoot, { recursive: true })

  for (const name of readdirSync(srcRoot)) {
    if (EXCLUDE_DIRS.has(name) || EXCLUDE_NAMES.test(name)) continue
    cpSync(join(srcRoot, name), join(destRoot, name), {
      recursive: true,
      filter: (s) => !isExcludedFile(s, srcRoot),
    })
  }
  console.log(`[stage-e5-bridge] staged e5-bridge -> ${destRoot}`)
  return destRoot
}

if (isMain(import.meta.url)) {
  try {
    stageEBridge()
  } catch (err) {
    console.error(err.message)
    process.exit(1)
  }
}
