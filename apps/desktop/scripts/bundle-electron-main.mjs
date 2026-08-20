#!/usr/bin/env node
// bundle-electron-main.mjs 鈥?bundles electron/main.ts and electron/preload.ts
// into self-contained js files in dist/ so the packaged app doesn't need
// node_modules/ or tsx at runtime.
//
// Output:
//   dist/electron-main.mjs    (MJS bundle 鈥?entry point for packaged app)
//   dist/electron-preload.js (CJS bundle 鈥?loaded via BrowserWindow preload)
//
// `electron` and `node-pty` are external (provided by the runtime / staged
// separately via stage-native-deps).
import { build } from 'esbuild'
import { resolve, dirname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { copyFileSync, mkdirSync } from 'node:fs'

const here = dirname(fileURLToPath(import.meta.url))
const root = resolve(here, '..')
const distDir = resolve(root, 'dist')
mkdirSync(distDir, { recursive: true })

const mainEntry = resolve(root, 'electron/main.ts')
const mainOut = resolve(distDir, 'electron-main.mjs')
const preloadEntry = resolve(root, 'electron/preload.ts')
const preloadOut = resolve(distDir, 'electron-preload.js')

const external = ['electron', 'node-pty', 'fs']
// Production bundles bake packaged=true so unpackaged `electron .` still
// behaves like a packaged build. Dev bundles (`--dev`) leave the env alone
// so HERMES_DESKTOP_DEV_SERVER / source-tree resolution keep working.
const isDev = process.argv.includes('--dev')
const appUpdateUrl = isDev ? '' : (process.env.BOSIMAO_APP_UPDATE_URL || '')
const appUpdateChannel = isDev ? 'dev' : (process.env.BOSIMAO_APP_UPDATE_CHANNEL || 'rc')
const define = isDev
  ? {}
  : {
      'process.env.HERMES_DESKTOP_IS_PACKAGED': JSON.stringify(true),
      'process.env.BOSIMAO_APP_UPDATE_URL': JSON.stringify(appUpdateUrl),
      'process.env.BOSIMAO_APP_UPDATE_CHANNEL': JSON.stringify(appUpdateChannel),
    }

// Bundle main.ts 鈫?dist/electron-main.mjs
await build({
  entryPoints: [mainEntry],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node20',
  outfile: mainOut,
  external,
  banner: {
    js: "import { createRequire } from 'module'; import { fileURLToPath as __fileURLToPath__ } from 'url'; import { dirname } from 'path'; const require = createRequire(import.meta.url); const __filename = __fileURLToPath__(import.meta.url); const __dirname = dirname(__filename);",
  },
  define,
  logLevel: 'info',
})
console.log(`bundled ${mainOut}${isDev ? ' (dev)' : ''}`)

// Bundle preload.ts 鈫?dist/electron-preload.js
await build({
  entryPoints: [preloadEntry],
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node20',
  outfile: preloadOut,
  external,
  define,
  logLevel: 'info',
})
console.log(`bundled ${preloadOut}${isDev ? ' (dev)' : ''}`)

copyFileSync(resolve(root, 'scripts/app-install-rollback-helper.mjs'), resolve(distDir, 'app-install-rollback-helper.mjs'))
