import assert from 'node:assert/strict'

import { test } from 'vitest'

import {
  BOSIMAO_RUNTIME_ROOT_ENV,
  dashboardFallbackArgs,
  resolveBosimaoRuntimeVenv,
  serveBackendArgs,
  sourceDeclaresServe
} from './backend-command'

test('serveBackendArgs builds a headless serve invocation', () => {
  assert.deepEqual(serveBackendArgs(), ['serve', '--host', '127.0.0.1', '--port', '0'])
})

test('serveBackendArgs pins a profile when provided', () => {
  assert.deepEqual(serveBackendArgs('worker'), ['--profile', 'worker', 'serve', '--host', '127.0.0.1', '--port', '0'])
})

test('dashboardFallbackArgs rewrites serve -> dashboard --no-open, keeping the -m prefix', () => {
  const serve = ['-m', 'hermes_cli.main', 'serve', '--host', '127.0.0.1', '--port', '0']
  assert.deepEqual(dashboardFallbackArgs(serve), [
    '-m',
    'hermes_cli.main',
    'dashboard',
    '--no-open',
    '--host',
    '127.0.0.1',
    '--port',
    '0'
  ])
})

test('dashboardFallbackArgs preserves a --profile flag ahead of serve', () => {
  const serve = ['-m', 'hermes_cli.main', '--profile', 'worker', 'serve', '--host', '127.0.0.1', '--port', '0']
  assert.deepEqual(dashboardFallbackArgs(serve), [
    '-m',
    'hermes_cli.main',
    '--profile',
    'worker',
    'dashboard',
    '--no-open',
    '--host',
    '127.0.0.1',
    '--port',
    '0'
  ])
})

test('dashboardFallbackArgs is a no-op (copy) when there is no serve token', () => {
  const args = ['-m', 'hermes_cli.main', 'dashboard', '--no-open']
  const out = dashboardFallbackArgs(args)
  assert.deepEqual(out, args)
  assert.notEqual(out, args, 'should return a copy, not the same reference')
})

test('sourceDeclaresServe detects the serve subparser registration', () => {
  assert.equal(sourceDeclaresServe('subparsers.add_parser("serve", help="...")'), true)
  assert.equal(sourceDeclaresServe("subparsers.add_parser('serve')"), true)
  assert.equal(sourceDeclaresServe('subparsers.add_parser(\n        "serve",\n)'), true)
})

test('sourceDeclaresServe does not false-positive on the substring "server"', () => {
  const oldSource = `
    dashboard_parser = subparsers.add_parser("dashboard", help="Start the web UI dashboard")
    from hermes_cli.web_server import start_server  # web server
  `

  assert.equal(sourceDeclaresServe(oldSource), false)
})


test('resolveBosimaoRuntimeVenv prefers .venv over venv on Windows', () => {
  const exists = new Set(['C:/rt/.venv/Scripts/python.exe', 'C:/rt/venv/Scripts/python.exe'])

  const venv = resolveBosimaoRuntimeVenv('C:/rt', {
    isWindows: true,
    fileExists: p => exists.has(p.replace(/\\/g, '/'))
  })

  assert.deepEqual(venv, { venvRoot: 'C:\\rt\\.venv', python: 'C:\\rt\\.venv\\Scripts\\python.exe' })
})

test('resolveBosimaoRuntimeVenv falls back to venv when .venv is missing', () => {
  const venv = resolveBosimaoRuntimeVenv('/rt', {
    isWindows: false,
    fileExists: p => p.replace(/\\/g, '/') === '/rt/venv/bin/python'
  })

  assert.deepEqual(venv, { venvRoot: '\\rt\\venv', python: '\\rt\\venv\\bin\\python' })
})

test('resolveBosimaoRuntimeVenv returns null without a usable venv or root', () => {
  assert.equal(resolveBosimaoRuntimeVenv('/rt', { isWindows: false, fileExists: () => false }), null)
  assert.equal(resolveBosimaoRuntimeVenv('', {}), null)
  assert.equal(resolveBosimaoRuntimeVenv('   ', {}), null)
})

test('BOSIMAO_RUNTIME_ROOT_ENV names the documented env var', () => {
  assert.equal(BOSIMAO_RUNTIME_ROOT_ENV, 'BOSIMAO_RUNTIME_ROOT')
})
