/**
 * e5-bridge store: mirrors the desktop E5 Chrome-bridge state into the
 * renderer so the bridge panel can show live status without touching the
 * lockfile or the MCP server directly.
 *
 * The bridge panel drives the MCP-server lifecycle through the preload
 * `e5Bridge` API (status / control / onEvent); this store keeps a tiny
 * polling fallback for when event pushes are missed (e.g. window reload).
 */

import { atom } from 'nanostores'

export interface BridgeCircuitState {
  reason: string
  ageMs: number
}

export interface BridgeStatus {
  running: boolean
  connected: number
  circuit: BridgeCircuitState | null
  whitelist: string[]
  rateLimit: Record<string, unknown>
  port: number | null
  lockfile: string | null
}

export type BridgeControlResult =
  | { ok: true; status?: BridgeStatus | null }
  | { ok: false; error: string }

export interface BridgeEventPayload {
  type?: string
  code?: number | null
  signal?: string | null
  message?: string
  pid?: number
}

const DESKTOP = () => (window as { hermesDesktop?: { e5Bridge?: unknown } }).hermesDesktop?.e5Bridge

export function emptyBridgeStatus(): BridgeStatus {
  return { running: false, connected: 0, circuit: null, whitelist: [], rateLimit: {}, port: null, lockfile: null }
}

export const $bridgeStatus = atom<BridgeStatus>(emptyBridgeStatus())
export const $bridgeBusy = atom<boolean>(false)

/** Fetch the latest status from the main process (fallback poll). */
export async function refreshBridgeStatus(): Promise<void> {
  const api = DESKTOP() as { status?: () => Promise<unknown> } | undefined

  if (!api?.status) {return}

  try {
    const raw = await api.status()

    if (raw && typeof raw === 'object') {
      $bridgeStatus.set({ ...emptyBridgeStatus(), ...(raw as Partial<BridgeStatus>) })
    }
  } catch {
    $bridgeStatus.set(emptyBridgeStatus())
  }
}

/** Start or stop the bridge MCP server via the main process. */
export async function bridgeControl(action: 'start' | 'stop'): Promise<BridgeControlResult> {
  const api = DESKTOP() as { control?: (a: string) => Promise<BridgeControlResult> } | undefined

  if (!api?.control) {return { ok: false, error: '当前环境不支持桥接控制' }}
  $bridgeBusy.set(true)

  try {
    const result = await api.control(action)
    await refreshBridgeStatus()

    return result
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  } finally {
    $bridgeBusy.set(false)
  }
}

/** Resolve a pending write-operation confirmation (approve/reject). */
export async function bridgeConfirm(
  token: string,
  approve: boolean
): Promise<{ ok: boolean; result?: unknown; error?: string }> {
  const api = DESKTOP() as { confirm?: (t: string, a: boolean) => Promise<unknown> } | undefined

  if (!api?.confirm) {return { ok: false, error: '当前环境不支持写操作确认' }}

  try {
    return (await api.confirm(token, approve)) as { ok: boolean; result?: unknown; error?: string }
  } catch (e) {
    return { ok: false, error: e instanceof Error ? e.message : String(e) }
  }
}

/** Subscribe to bridge lifecycle events from the main process (refcounted). */
export function subscribeBridgeEvents(): () => void {
  const api = DESKTOP() as { onEvent?: (cb: (payload: BridgeEventPayload) => void) => () => void } | undefined

  if (!api?.onEvent) {return () => undefined}

  const dispose = api.onEvent(() => {
    // Any lifecycle event (spawned/exited/error) implies state changed.
    void refreshBridgeStatus()
  })

  return dispose
}
