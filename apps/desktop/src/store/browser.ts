/**
 * AGENT BROWSER PANEL STATE.
 *
 * The desktop has no built-in browser UI; the Hermes agent drives a real
 * browser through the `browser_*` tools (browser_navigate / browser_snapshot /
 * browser_back / ...). This store mirrors that activity into a read-only panel:
 * the latest URL, the latest snapshot text, a bounded history of browser tool
 * completions, and a last-event status line (success/error).
 *
 * Events arrive on the gateway stream as `tool.complete` with a payload whose
 * `name` starts with `browser_` and whose `result` is the tool's JSON object
 * (the gateway already JSON-parses tool results; we also accept a JSON string
 * defensively). The store subscribes through the plugin-facing gateway event
 * tap (`onGatewayEvent`) — the same fan-out the wiring feeds for every inbound
 * frame — so no message-stream changes are needed and a throwing listener can
 * never break app dispatch. The panel is read-only: it never invokes the
 * browser tools itself and never bypasses the backend's SSRF/private-address
 * guards — it only constructs prompts for the agent to run.
 */
import { atom } from 'nanostores'

import { onGatewayEvent } from '@/contrib/events'

export interface BrowserHistoryEntry {
  at: number
  success: boolean
  title?: string
  tool: string
  url: string
}

export interface BrowserLastEvent {
  at: number
  error?: string
  success: boolean
  tool: string
}

export interface BrowserState {
  history: BrowserHistoryEntry[]
  lastEvent: BrowserLastEvent | null
  snapshotText: string
  url: string
  /** Absolute path of the latest real page screenshot (browser_screenshot). */
  screenshotPath: string | null
  screenshotAt: number
}

const MAX_HISTORY = 50

export function emptyBrowserState(): BrowserState {
  return { history: [], lastEvent: null, snapshotText: '', url: '', screenshotPath: null, screenshotAt: 0 }
}

export const $browserState = atom<BrowserState>(emptyBrowserState())

/** Test/UI-reset hook: drop every mirror back to the empty state. */

/** Whether the browser right-rail is open. Auto-opens when the agent
 *  runs browser_* tools; the user can also toggle it manually. */
export const $browserRailOpen = atom<boolean>(false)
export const setBrowserRailOpen = (open: boolean) => $browserRailOpen.set(open)
export function resetBrowserState(): void {

  $browserState.set(emptyBrowserState())
}

/** The server pre-parses tool results into objects; a plain string (or a JSON
 *  string) is the defensive fallback for older runtimes / odd tools. */
function parseResult(result: unknown): Record<string, unknown> | null {
  if (result && typeof result === 'object') {
    return result as Record<string, unknown>
  }

  if (typeof result === 'string') {
    const trimmed = result.trim()

    if (!trimmed) {
      return null
    }

    try {
      const parsed: unknown = JSON.parse(trimmed)

      if (parsed && typeof parsed === 'object') {
        return parsed as Record<string, unknown>
      }
    } catch {
      return null
    }
  }

  return null
}

/** Fold one `tool.complete` payload into `$browserState`. Non-`browser_*`
 *  completions are ignored so unrelated tool noise never touches the atom. */
export function ingestBrowserToolComplete(payload: unknown): void {
  if (!payload || typeof payload !== 'object') {
    return
  }

  const record = payload as Record<string, unknown>
  const name = typeof record.name === 'string' ? record.name : ''

  if (!name.startsWith('browser_')) {
    return
  }

  const now = Date.now()
  const parsed = parseResult(record.result)
  const success = parsed?.success === true
  const error = parsed === null
    ? 'Unparseable browser tool result'
    : typeof parsed?.error === 'string' && parsed.error.trim()
      ? parsed.error
      : undefined
  const url = typeof parsed?.url === 'string' ? parsed.url : ''
  const title = typeof parsed?.title === 'string' ? parsed.title : undefined
  const snapshot = typeof parsed?.snapshot === 'string' ? parsed.snapshot : ''
  // browser_screenshot surfaces the real page PNG at meta.screenshot_path
  // (native-vision fast path) or data.path (classic path).
  const meta = (parsed?.meta ?? {}) as Record<string, unknown>
  const data = (parsed?.data ?? {}) as Record<string, unknown>
  const screenshotPath =
    typeof meta.screenshot_path === 'string' && meta.screenshot_path
      ? meta.screenshot_path
      : typeof data.path === 'string' && data.path
        ? data.path
        : null

  const current = $browserState.get()
  const nextUrl = url || current.url
  const entry: BrowserHistoryEntry = {
    at: now,
    success,
    tool: name,
    url: nextUrl,
    ...(title ? { title } : {})
  }

  $browserState.set({
    ...current,
    url: nextUrl,
    snapshotText: snapshot || current.snapshotText,
    screenshotPath: screenshotPath || current.screenshotPath,
    screenshotAt: screenshotPath ? now : current.screenshotAt,
    lastEvent: {
      at: now,
      success,
      tool: name,
      ...(error ? { error } : {})
    },
    history: [...current.history, entry].slice(-MAX_HISTORY)
  })
}

// Refcounted subscription: the panel (and only the panel) holds one live tap
// on the gateway event stream. Multiple mounts share a single underlying
// `onGatewayEvent` registration so a remount can never double-ingest the same
// frame into history.
let activeSubscriptions = 0
let disposeSharedTap: null | (() => void) = null

/** Subscribe to `tool.complete` browser_* events. Idempotent (refcounted);
 *  returns a disposer. Call from the surface on mount, dispose on unmount. */
export function subscribeBrowserToolEvents(): () => void {
  activeSubscriptions += 1

  if (activeSubscriptions === 1) {
    disposeSharedTap = onGatewayEvent('tool.complete', event => {
      ingestBrowserToolComplete(event?.payload)
    })
  }

  return () => {
    activeSubscriptions = Math.max(0, activeSubscriptions - 1)

    if (activeSubscriptions === 0) {
      disposeSharedTap?.()
      disposeSharedTap = null
    }
  }
}
