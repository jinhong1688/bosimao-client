/**
 * e5-bridge-manager.ts — manages the E5 Chrome-bridge MCP server from the
 * Electron main process.
 *
 * Responsibilities:
 *   - spawn the self-hosted MCP server (`node e5-bridge/mcp-server/index.js`)
 *     as a managed child, running it with the Electron runtime in Node mode
 *     (`ELECTRON_RUN_AS_NODE=1`) so dev and packaged builds share one path;
 *   - wait for the ephemeral-port lockfile and read it (port + per-run
 *     secret). The secret is used ONLY to authenticate the native-host
 *     handshake inside the server — it is never logged, never exposed over
 *     IPC, never rendered;
 *   - query the server's stdio MCP face for live bridge status
 *     (`browser_status`) so the renderer can show connection/circuit/
 *     whitelist/rate-limit state without touching the lockfile or the TCP
 *     socket;
 *   - graceful shutdown: SIGTERM the child, wait, force-kill as a fallback,
 *     and clean the lockfile (the server also cleans it in its own
 *     SIGINT/SIGTERM handlers — double-clean is harmless).
 *
 * IPC surface (main -> renderer):
 *   ipcMain.handle('hermes:e5-bridge:status') -> EBridgeStatus | null
 *   webContents -> 'hermes:e5-bridge:event'  (spawned/exited/error, best effort)
 *
 * The module is dependency-free apart from Node + Electron's ipcMain, and the
 * pure parts (lockfile parsing, status JSON-RPC framing) are exported for
 * unit tests without a real child process.
 */

import { type ChildProcess, execFileSync, spawn } from 'node:child_process'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
const MODULE_DIR = path.dirname(fileURLToPath(import.meta.url))

export const E5_BRIDGE_STATUS_CHANNEL = 'hermes:e5-bridge:status'
export const E5_BRIDGE_CONTROL_CHANNEL = 'hermes:e5-bridge:control'
export const E5_BRIDGE_CONFIRM_CHANNEL = 'hermes:e5-bridge:confirm'
export const E5_BRIDGE_EVENT_CHANNEL = 'hermes:e5-bridge:event'
export const E5_BRIDGE_LOCKFILE_NAME = 'bridge.lock'
export const E5_BRIDGE_ROOT_ENV = 'BOSIMAO_E5_BRIDGE_ROOT'

export interface EBridgeStatus {
  /** Whether the manager holds a live spawned MCP server. */
  running: boolean
  /** Number of native-host sockets currently handshaken (server's count). */
  connected: number
  /** Circuit state: null when open, else { reason, ageMs }. */
  circuit: { reason: string; ageMs: number } | null
  /** Whitelist patterns the server enforces. */
  whitelist: string[]
  /** Per-site token-bucket stats. */
  rateLimit: Record<string, unknown>
  /** Ephemeral port the TCP face listens on (from lockfile). */
  port: number | null
  /** Lockfile absolute path (for diagnostics; never contains the secret). */
  lockfile: string | null
}

export interface EBridgeLockfile {
  proto?: string
  host?: string
  port: number
  secret: string
  pid?: number
  ts?: string
}

export interface EBridgeSpawnDeps {
  isWindows?: boolean
  /** Override for the lockfile directory (tests / custom installs). */
  lockfileDir?: string
  /** Absolute path to the lockfile (highest priority, tests). */
  lockfilePath?: string
}

// ---------------------------------------------------------------------------
// Pure helpers (unit-testable without Electron)
// ---------------------------------------------------------------------------

export function defaultLockfileDir(): string {
  const base = process.env.LOCALAPPDATA || path.join(os.homedir(), 'AppData', 'Local')

  return path.join(base, 'bosimao')
}

export function resolveLockfilePath(deps: EBridgeSpawnDeps = {}): string {
  if (deps.lockfilePath) {return deps.lockfilePath}

  if (process.env.BOSIMAO_LOCKFILE) {return process.env.BOSIMAO_LOCKFILE}

  return path.join(deps.lockfileDir || defaultLockfileDir(), E5_BRIDGE_LOCKFILE_NAME)
}

/** Parse a lockfile payload, throwing on structurally invalid content. */
export function parseLockfile(raw: string): EBridgeLockfile {
  let obj: unknown

  try {
    obj = JSON.parse(raw)
  } catch {
    throw new Error('E5 bridge lockfile is not valid JSON')
  }

  const lock = (obj || {}) as Partial<EBridgeLockfile>

  if (!Number.isInteger(lock.port) || lock.port! <= 0) {
    throw new Error('E5 bridge lockfile missing a valid port')
  }

  if (typeof lock.secret !== 'string' || lock.secret.length < 16) {
    throw new Error('E5 bridge lockfile missing a valid per-run secret')
  }

  return lock as EBridgeLockfile
}

/** Read + parse the lockfile. Returns null when absent. */
export function readLockfile(file: string): EBridgeLockfile | null {
  let raw: string

  try {
    raw = fs.readFileSync(file, 'utf8')
  } catch {
    return null
  }

  try {
    return parseLockfile(raw)
  } catch {
    return null
  }
}

/** Sanitized status view — NEVER includes the lockfile secret. */
export function statusFromLockfile(lock: EBridgeLockfile | null, running: boolean): EBridgeStatus {
  return {
    running,
    connected: 0,
    circuit: null,
    whitelist: [],
    rateLimit: {},
    port: lock ? lock.port : null,
    lockfile: null
  }
}

// ---------------------------------------------------------------------------
// Minimal MCP stdio JSON-RPC client (server's stdio face)
// ---------------------------------------------------------------------------

interface PendingRpc {
  resolve: (value: any) => void
  reject: (reason: Error) => void
}

export class McpStdioClient {
  private child: ChildProcess
  private buffer = ''
  private pending = new Map<number, PendingRpc>()
  private seq = 0

  constructor(child: ChildProcess) {
    this.child = child
    child.stdout?.on('data', chunk => this.onData(String(chunk)))
  }

  private onData(chunk: string) {
    this.buffer += chunk
    let idx: number

    while ((idx = this.buffer.indexOf('\n')) >= 0) {
      const line = this.buffer.slice(0, idx)
      this.buffer = this.buffer.slice(idx + 1)
      let msg: any

      try {
        msg = JSON.parse(line)
      } catch {
        continue
      }

      if (msg && Number.isInteger(msg.id) && this.pending.has(msg.id)) {
        const p = this.pending.get(msg.id)!
        this.pending.delete(msg.id)

        if (msg.error) {p.reject(new Error(msg.error.message || 'MCP error'))}
        else {p.resolve(msg.result)}
      }
    }
  }

  async request(method: string, params?: unknown): Promise<any> {
    const id = ++this.seq

    return new Promise<any>((resolve, reject) => {
      this.pending.set(id, { resolve, reject })
      const line = JSON.stringify({ jsonrpc: '2.0', id, method, params: params || {} })
      this.child.stdin?.write(line + '\n')
    })
  }

  async initialize(): Promise<void> {
    await this.request('initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'bosimao-desktop', version: '0.5.0-rc' }
    })
  }
}

// ---------------------------------------------------------------------------
// Manager
// ---------------------------------------------------------------------------

export interface EBridgeManagerOptions {
  /** Absolute path to the e5-bridge root (dev: <desktop>/e5-bridge, packaged:
   *  <resources>/e5-bridge). Defaults to auto-resolution. */
  bridgeRoot?: string
  /** Override lockfile resolution. */
  spawnDeps?: EBridgeSpawnDeps
  /** How long to wait for the lockfile after spawn (ms). */
  lockfileTimeoutMs?: number
  /** Optional event sink (spawned/exited/error). Injected by the Electron
   *  wiring so this module stays electron-free and unit-testable. */
  onEvent?: (payload: Record<string, unknown>) => void
}

export class EBridgeManager {
  private child: ChildProcess | null = null
  private client: McpStdioClient | null = null
  private lockfile: EBridgeLockfile | null = null
  private lockfilePath: string
  private bridgeRoot: string
  private lockfileTimeoutMs: number
  private stopped = false
  private onEventSink: ((payload: Record<string, unknown>) => void) | null

  constructor(opts: EBridgeManagerOptions = {}) {
    this.bridgeRoot = opts.bridgeRoot || EBridgeManager.resolveBridgeRoot()
    this.lockfilePath = resolveLockfilePath(opts.spawnDeps || {})
    this.lockfileTimeoutMs = opts.lockfileTimeoutMs || 10_000
    this.onEventSink = opts.onEvent || null
  }

  /** Resolve the e5-bridge payload root for dev vs packaged layouts. */
  static resolveBridgeRoot(): string {
    if (process.env[B5_ROOT_ENV_NAME]) {return process.env[B5_ROOT_ENV_NAME]!}

    // Packaged: extraResources puts the payload at <resources>/e5-bridge.
    if (process.resourcesPath) {
      const packaged = path.join(process.resourcesPath, 'e5-bridge')

      if (fs.existsSync(path.join(packaged, 'mcp-server', 'index.js'))) {return packaged}
    }

    // Dev: electron/ sits directly under apps/desktop/.
    return path.resolve(MODULE_DIR, '..', 'e5-bridge')
  }

  isRunning() {
    return this.child !== null && this.child.exitCode === null && !this.stopped
  }

  /** Spawn the MCP server and wait for its lockfile. Rejects on timeout. */
  async start(): Promise<EBridgeStatus> {
    if (this.isRunning()) {return this.getStatus()}

    const entry = path.join(this.bridgeRoot, 'mcp-server', 'index.js')

    if (!fs.existsSync(entry)) {
      throw new Error(`E5 bridge MCP server not found at ${entry}`)
    }

    this.stopped = false
    this.child = spawn(process.execPath, [entry], {
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        BOSIMAO_LOCKFILE: this.lockfilePath
      },
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })

    this.client = new McpStdioClient(this.child)

    this.child.on('exit', (code, signal) => {
      this.emitEvent({ type: 'exited', code, signal: signal || null })
      this.child = null
      this.client = null
      this.lockfile = null
    })
    this.child.on('error', err => {
      this.emitEvent({ type: 'error', message: err.message })
    })

    this.emitEvent({ type: 'spawned', pid: this.child.pid })

    // Wait for the lockfile to appear.
    const deadline = Date.now() + this.lockfileTimeoutMs

    while (Date.now() < deadline) {
      this.lockfile = readLockfile(this.lockfilePath)

      if (this.lockfile) {break}
      await sleep(200)
    }

    if (!this.lockfile) {
      this.stop()
      throw new Error(`E5 bridge MCP server did not publish its lockfile within ${this.lockfileTimeoutMs}ms`)
    }

    return this.getStatus()
  }

  /** Live status: query the server for connected/circuit/whitelist/rateLimit. */
  async getStatus(): Promise<EBridgeStatus> {
    const base = statusFromLockfile(this.lockfile, this.isRunning())

    if (this.client && this.isRunning()) {
      try {
        const res = await this.client.request('tools/call', {
          name: 'browser_status',
          arguments: {}
        })

        const text = res?.content?.[0]?.text

        if (typeof text === 'string') {
          const data = JSON.parse(text)

          if (data && typeof data === 'object') {
            base.connected = Number(data.connected) || 0
            base.circuit = data.circuit || null
            base.whitelist = Array.isArray(data.whitelist) ? data.whitelist : []
            base.rateLimit = data.rateLimit || {}
          }
        }
      } catch {
        // Status query is best-effort; base values (port/running) still valid.
      }
    }

    base.lockfile = this.lockfilePath

    return base
  }

  /** Resolve a pending write-operation confirmation via the server's
   *  `browser_confirm` tool. Returns the raw tool result text. */
  async confirm(token: string, approve: boolean): Promise<{ ok: boolean; result?: unknown; error?: string }> {
    if (!this.client || !this.isRunning()) {
      return { ok: false, error: '桥接未运行，无法确认写操作' }
    }

    try {
      const res = await this.client.request('tools/call', {
        name: 'browser_confirm',
        arguments: { token, approve }
      })

      const text = res?.content?.[0]?.text

      return { ok: !res?.isError, result: text }
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
  }

  /** Graceful shutdown: SIGTERM, wait briefly, force-kill fallback. */
  async stop(): Promise<void> {
    this.stopped = true
    const child = this.child

    if (!child) {return}

    await new Promise<void>(resolve => {
      let settled = false

      const finish = () => {
        if (!settled) {
          settled = true
          resolve()
        }
      }

      const timer = setTimeout(() => {
        // Windows: SIGTERM to a node child may not be enough; tree-kill.
        try {
          if (process.platform === 'win32') {
            execFileSync('taskkill', ['/pid', String(child.pid), '/T', '/F'], {
              stdio: 'ignore',
              windowsHide: true
            })
          } else {
            child.kill('SIGKILL')
          }
        } catch {
          /* already gone */
        }

        finish()
      }, 2000)

      child.once('exit', () => {
        clearTimeout(timer)
        finish()
      })

      try {
        child.kill('SIGTERM')
      } catch {
        clearTimeout(timer)
        finish()
      }
    })

    this.child = null
    this.client = null
    this.lockfile = null

    // The server cleans the lockfile in its own signal handlers; ensure it.
    try {
      fs.unlinkSync(this.lockfilePath)
    } catch {
      /* already gone */
    }
  }

  private emitEvent(payload: Record<string, unknown>) {
    if (this.onEventSink) {
      try {
        this.onEventSink(payload)
      } catch {
        /* best-effort */
      }
    }
  }
}

// ---------------------------------------------------------------------------
// Static wiring for the desktop main process (electron-dependent)
// ---------------------------------------------------------------------------

let managerInstance: EBridgeManager | null = null

export interface EBridgeIpcSurface {
  handle(channel: string, fn: (...args: any[]) => unknown): void
  removeHandler(channel: string): void
}

/**
 * Register the IPC handlers (idempotent). Call once during app startup.
 * `ipc` is injectable for tests; defaults to Electron's ipcMain loaded
 * lazily so this module stays electron-free outside the desktop runtime.
 */
export function registerEBridgeIpc(ipc?: EBridgeIpcSurface): () => void {
  let cleanup: (() => void) | null = null

  const wire = (ipcMain: EBridgeIpcSurface) => {
    const statusHandler = async () => {
      if (!managerInstance) {return null}

      try {
        return await managerInstance.getStatus()
      } catch {
        return null
      }
    }

    const controlHandler = async (_event: unknown, action: unknown) => {
      if (!managerInstance) {return { ok: false, error: '桥接管理器未初始化' }}
      const command = String(action || '')

      try {
        if (command === 'start') {
          const status = await managerInstance.start()

          return { ok: true, status }
        }

        if (command === 'stop') {
          await managerInstance.stop()

          return { ok: true, status: await managerInstance.getStatus() }
        }

        return { ok: false, error: `未知控制指令: ${command}` }
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) }
      }
    }

    const confirmHandler = async (_event: unknown, payload: unknown) => {
      if (!managerInstance) {return { ok: false, error: '桥接管理器未初始化' }}
      const { token, approve } = (payload || {}) as { token?: unknown; approve?: unknown }

      if (typeof token !== 'string' || !token) {return { ok: false, error: '缺少确认令牌' }}

      return managerInstance.confirm(token, approve === true)
    }

    ipcMain.handle(E5_BRIDGE_STATUS_CHANNEL, statusHandler)
    ipcMain.handle(E5_BRIDGE_CONTROL_CHANNEL, controlHandler)
    ipcMain.handle(E5_BRIDGE_CONFIRM_CHANNEL, confirmHandler)

    cleanup = () => {
      ipcMain.removeHandler(E5_BRIDGE_STATUS_CHANNEL)
      ipcMain.removeHandler(E5_BRIDGE_CONTROL_CHANNEL)
      ipcMain.removeHandler(E5_BRIDGE_CONFIRM_CHANNEL)
    }
  }

  if (ipc) {
    wire(ipc)
  } else {
    void import('electron')
      .then(({ ipcMain }) => wire(ipcMain as unknown as EBridgeIpcSurface))
      .catch(() => {
        cleanup = () => undefined
      })
  }

  return () => {
    cleanup?.()
    cleanup = null
  }
}

export function setEBridgeManager(m: EBridgeManager | null) {
  managerInstance = m
}

export function getEBridgeManager(): EBridgeManager | null {
  return managerInstance
}

function sleep(ms: number) {
  return new Promise<void>(resolve => setTimeout(resolve, ms))
}

// Inline constant to avoid a circular import of the manager's own env name.
const B5_ROOT_ENV_NAME = E5_BRIDGE_ROOT_ENV
