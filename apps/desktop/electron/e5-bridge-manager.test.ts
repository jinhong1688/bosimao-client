import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import { afterEach, test } from 'vitest'

import {
  defaultLockfileDir,
  E5_BRIDGE_STATUS_CHANNEL,
  type EBridgeIpcSurface,
  EBridgeManager,
  getEBridgeManager,
  McpStdioClient,
  parseLockfile,
  readLockfile,
  registerEBridgeIpc,
  resolveLockfilePath,
  setEBridgeManager,
  statusFromLockfile
} from './e5-bridge-manager'

// ---------------------------------------------------------------------------
// Pure helpers
// ---------------------------------------------------------------------------

test('defaultLockfileDir uses LOCALAPPDATA\\bosimao on Windows-shaped env', () => {
  const saved = process.env.LOCALAPPDATA
  process.env.LOCALAPPDATA = 'C:\\Users\\tester\\AppData\\Local'

  try {
    assert.equal(defaultLockfileDir(), 'C:\\Users\\tester\\AppData\\Local\\bosimao')
  } finally {
    if (saved === undefined) {delete process.env.LOCALAPPDATA}
    else {process.env.LOCALAPPDATA = saved}
  }
})

test('resolveLockfilePath honors explicit lockfilePath override', () => {
  assert.equal(resolveLockfilePath({ lockfilePath: 'X:\\custom.lock' }), 'X:\\custom.lock')
})

test('resolveBridgeRoot works in the ESM desktop build without CommonJS globals', () => {
  const bridgeRoot = EBridgeManager.resolveBridgeRoot()

  assert.equal(path.basename(bridgeRoot), 'e5-bridge')
  assert.equal(path.isAbsolute(bridgeRoot), true)
})

test('resolveLockfilePath honors BOSIMAO_LOCKFILE env', () => {
  const saved = process.env.BOSIMAO_LOCKFILE
  process.env.BOSIMAO_LOCKFILE = 'Y:\\env.lock'

  try {
    assert.equal(resolveLockfilePath(), 'Y:\\env.lock')
  } finally {
    if (saved === undefined) {delete process.env.BOSIMAO_LOCKFILE}
    else {process.env.BOSIMAO_LOCKFILE = saved}
  }
})

test('parseLockfile accepts a valid lockfile and exposes port+secret', () => {
  const lock = parseLockfile(
    JSON.stringify({ proto: 'bosimao-bridge', host: '127.0.0.1', port: 58123, secret: 's'.repeat(64) })
  )

  assert.equal(lock.port, 58123)
  assert.equal(lock.secret.length, 64)
})

test('parseLockfile rejects invalid JSON', () => {
  assert.throws(() => parseLockfile('not json'), /not valid JSON/)
})

test('parseLockfile rejects a missing/invalid port', () => {
  assert.throws(() => parseLockfile(JSON.stringify({ port: 0, secret: 'x'.repeat(32) })), /valid port/)
  assert.throws(() => parseLockfile(JSON.stringify({ secret: 'x'.repeat(32) })), /valid port/)
})

test('parseLockfile rejects a missing/short secret', () => {
  assert.throws(() => parseLockfile(JSON.stringify({ port: 1, secret: 'short' })), /per-run secret/)
})

test('readLockfile returns null for a missing file', () => {
  assert.equal(readLockfile(path.join(os.tmpdir(), 'definitely-missing-bridge.lock')), null)
})

test('readLockfile parses a real file and the status view never leaks the secret', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-bridge-lock-'))
  const file = path.join(dir, 'bridge.lock')
  fs.writeFileSync(file, JSON.stringify({ proto: 'bosimao-bridge', host: '127.0.0.1', port: 4242, secret: 'S'.repeat(64) }))

  const lock = readLockfile(file)
  assert.ok(lock)
  assert.equal(lock.port, 4242)

  const status = statusFromLockfile(lock, true)
  assert.equal(status.running, true)
  assert.equal(status.port, 4242)
  assert.equal(JSON.stringify(status).includes('S'.repeat(64)), false, 'secret must never appear in status')
  assert.equal('secret' in status, false, 'status must not carry a secret field')
})

// ---------------------------------------------------------------------------
// McpStdioClient framing
// ---------------------------------------------------------------------------

test('McpStdioClient resolves request/response over stdio', async () => {
  // Simulate a server process with a tiny node script that echoes JSON-RPC.
  const script = `
    const rl = require('node:readline').createInterface({ input: process.stdin });
    rl.on('line', (line) => {
      const msg = JSON.parse(line);
      process.stdout.write(JSON.stringify({ jsonrpc: '2.0', id: msg.id, result: { echoed: msg.method } }) + '\\n');
    });
  `

  const tmp = path.join(os.tmpdir(), `e5-mcp-client-${Date.now()}.js`)
  fs.writeFileSync(tmp, script)
  const child = spawn(process.execPath, [tmp], { stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true })

  const client = new McpStdioClient(child as any)
  const res = await client.request('tools/call', { name: 'browser_status' })
  assert.equal(res.echoed, 'tools/call')
  child.kill()
  fs.unlinkSync(tmp)
})

// ---------------------------------------------------------------------------
// Integration: real MCP server spawn + lockfile + status + graceful stop
// ---------------------------------------------------------------------------

async function tmpLockfile(): Promise<string> {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-bridge-manager-'))
  const file = path.join(dir, 'bridge.lock')
  process.env.BOSIMAO_LOCKFILE = file

  return file
}

let managers: EBridgeManager[] = []

afterEach(async () => {
  for (const m of managers) {
    await m.stop().catch(() => undefined)
  }

  managers = []
  delete process.env.BOSIMAO_LOCKFILE
  delete process.env.BOSIMAO_E5_BRIDGE_ROOT
})

test('start(): spawns the server, publishes a lockfile, and reports browser_status connected', async () => {
  const lockfile = await tmpLockfile()
  const bridgeRoot = path.resolve(__dirname, '..', 'e5-bridge')
  const manager = new EBridgeManager({ bridgeRoot, spawnDeps: { lockfilePath: lockfile } })
  managers.push(manager)

  const status = await manager.start()
  assert.equal(status.running, true)
  assert.equal(status.port > 0, true, 'should read the ephemeral port from lockfile')
  assert.equal(status.lockfile, lockfile)
  assert.ok(fs.existsSync(lockfile), 'lockfile must exist after spawn')

  // The status query returns the server's own browser_status fields.
  assert.equal(typeof status.connected, 'number')
  assert.ok(Array.isArray(status.whitelist), 'whitelist should be an array from the server')
  assert.ok(status.whitelist.length >= 1, 'server default whitelist should be present')
  assert.equal(status.circuit, null, 'circuit must be open on a fresh server')
}, 15_000)

test('stop(): SIGTERM tears the child down and removes the lockfile', async () => {
  const lockfile = await tmpLockfile()
  const bridgeRoot = path.resolve(__dirname, '..', 'e5-bridge')
  const manager = new EBridgeManager({ bridgeRoot, spawnDeps: { lockfilePath: lockfile } })
  managers.push(manager)

  await manager.start()
  assert.ok(fs.existsSync(lockfile), 'lockfile present while running')

  await manager.stop()
  assert.equal(manager.isRunning(), false, 'child should not be running after stop')
  assert.equal(fs.existsSync(lockfile), false, 'lockfile should be cleaned up after stop')
}, 15_000)

test('start() rejects when the server never publishes a lockfile', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'e5-bridge-bad-'))
  process.env.BOSIMAO_LOCKFILE = path.join(dir, 'bridge.lock')
  // Point at a directory that has no mcp-server entry.
  const manager = new EBridgeManager({ bridgeRoot: dir, lockfileTimeoutMs: 1500 })
  managers.push(manager)

  await assert.rejects(() => manager.start(), /MCP server not found/)
})

// ---------------------------------------------------------------------------
// IPC wiring: renderer can read bridge status via registerEBridgeIpc
// ---------------------------------------------------------------------------

test('registerEBridgeIpc exposes status over hermes:e5-bridge:status', async () => {
  const handlers = new Map<string, (...a: any[]) => unknown>()

  const fakeIpc: EBridgeIpcSurface = {
    handle: (channel, fn) => handlers.set(channel, fn),
    removeHandler: channel => handlers.delete(channel)
  }

  // Fresh manager instance bound to the singleton the IPC handler reads.
  const lockfile = await tmpLockfile()
  const bridgeRoot = path.resolve(__dirname, '..', 'e5-bridge')
  const manager = new EBridgeManager({ bridgeRoot, spawnDeps: { lockfilePath: lockfile } })
  managers.push(manager)
  setEBridgeManager(manager)

  const unregister = registerEBridgeIpc(fakeIpc)

  try {
    const handler = handlers.get(E5_BRIDGE_STATUS_CHANNEL)
    assert.ok(handler, 'IPC handler must be registered')

    // Without a started server the handler resolves an empty running:false status.
    const before = (await (handler as () => Promise<unknown>)()) as {
      running: boolean
      port: number | null
    }

    assert.equal(before.running, false)
    assert.equal(before.port, null)

    // After start, the handler returns the live status.
    await manager.start()

    const after = (await (handler as () => Promise<unknown>)()) as {
      running: boolean
      port: number | null
      whitelist: string[]
    }

    assert.equal(after.running, true)
    assert.ok(after.port && after.port > 0)
    assert.ok(Array.isArray(after.whitelist))
    assert.equal(getEBridgeManager(), manager)
  } finally {
    unregister()
    assert.equal(handlers.has(E5_BRIDGE_STATUS_CHANNEL), false, 'unregister must remove the handler')
    setEBridgeManager(null)
  }
}, 15_000)
