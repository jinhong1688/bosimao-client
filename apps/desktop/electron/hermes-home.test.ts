import assert from 'node:assert/strict'
import path from 'node:path'

import { test } from 'vitest'

import { isBosimaoBuild, resolveHermesHome } from './hermes-home'

// ── Brand gating ────────────────────────────────────────────────────────────
test('isBosimaoBuild: default build is Bosimao', () => {
  assert.equal(isBosimaoBuild({}), true)
})

test('isBosimaoBuild: BOSIMAO_RUNTIME_ROOT forces Bosimao mode', () => {
  assert.equal(isBosimaoBuild({ BOSIMAO_RUNTIME_ROOT: 'C:\\repo' }), true)
})

test('isBosimaoBuild: plain Hermes build opts out', () => {
  assert.equal(isBosimaoBuild({ HERMES_DESKTOP_APP_NAME: 'Hermes' }), false)
})

// ── Bosimao mode: dedicated blank data root ─────────────────────────────────
test('Bosimao mode: Windows default root is %LOCALAPPDATA%\\Bosimao\\hermes', () => {
  const home = resolveHermesHome({
    env: {},
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local'
  })
  assert.equal(home, path.join('C:\\Users\\alice\\AppData\\Local', 'Bosimao', 'hermes'))
})

test('Bosimao mode: ignores a stray HERMES_HOME so dev data never leaks', () => {
  const home = resolveHermesHome({
    env: { HERMES_HOME: 'C:\\Users\\alice\\AppData\\Local\\hermes' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local'
  })
  assert.equal(home, path.join('C:\\Users\\alice\\AppData\\Local', 'Bosimao', 'hermes'))
})

test('Bosimao mode: macOS/Linux default root is ~/.bosimao/hermes', () => {
  const home = resolveHermesHome({
    env: {},
    isWindows: false,
    platformHome: '/Users/alice',
    localAppData: ''
  })
  assert.equal(home, path.join('/Users/alice', '.bosimao', 'hermes'))
})

test('Bosimao mode: BOSIMAO_HERMES_HOME explicit override wins', () => {
  const home = resolveHermesHome({
    env: { BOSIMAO_HERMES_HOME: 'D:\\bsm-hermes' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local'
  })
  assert.equal(home, 'D:\\bsm-hermes')
})

test('Bosimao mode: profile-path override normalises to the root', () => {
  const home = resolveHermesHome({
    env: { BOSIMAO_HERMES_HOME: 'C:\\bsm\\hermes\\profiles\\coder' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local'
  })
  assert.equal(home, 'C:\\bsm\\hermes')
})

test('Bosimao mode: test sandbox (HERMES_DESKTOP_USER_DATA_DIR) wins over the default root', () => {
  const home = resolveHermesHome({
    env: {},
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local',
    userDataOverride: 'C:\\tmp\\sandbox'
  })
  assert.equal(home, path.join('C:\\tmp\\sandbox', 'hermes-home'))
})

// ── Plain Hermes mode: upstream behavior unchanged ──────────────────────────
test('plain Hermes: env HERMES_HOME wins', () => {
  const home = resolveHermesHome({
    env: { HERMES_DESKTOP_APP_NAME: 'Hermes', HERMES_HOME: 'C:\\hermes-data' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local'
  })
  assert.equal(home, 'C:\\hermes-data')
})

test('plain Hermes: registry HERMES_HOME used when env unset', () => {
  const home = resolveHermesHome({
    env: { HERMES_DESKTOP_APP_NAME: 'Hermes' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local',
    readUserEnvVar: name => (name === 'HERMES_HOME' ? 'F:\\Hermes\\data' : null)
  })
  assert.equal(home, 'F:\\Hermes\\data')
})

test('plain Hermes: Windows default honours legacy ~/.hermes when LOCALAPPDATA is fresh', () => {
  const home = resolveHermesHome({
    env: { HERMES_DESKTOP_APP_NAME: 'Hermes' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local',
    readUserEnvVar: () => null,
    dirExists: p => p.endsWith('.hermes')
  })
  assert.equal(home, 'C:\\Users\\alice\\.hermes')
})

test('plain Hermes: Windows default is %LOCALAPPDATA%\\hermes when no legacy dir', () => {
  const home = resolveHermesHome({
    env: { HERMES_DESKTOP_APP_NAME: 'Hermes' },
    isWindows: true,
    platformHome: 'C:\\Users\\alice',
    localAppData: 'C:\\Users\\alice\\AppData\\Local',
    readUserEnvVar: () => null,
    dirExists: () => false
  })
  assert.equal(home, path.join('C:\\Users\\alice\\AppData\\Local', 'hermes'))
})

test('plain Hermes: macOS/Linux default is ~/.hermes', () => {
  const home = resolveHermesHome({
    env: { HERMES_DESKTOP_APP_NAME: 'Hermes' },
    isWindows: false,
    platformHome: '/Users/alice',
    localAppData: ''
  })
  assert.equal(home, path.join('/Users/alice', '.hermes'))
})
