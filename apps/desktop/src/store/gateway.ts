import {
  type ConnectionState,
  type ControlCenterEventSource,
  type ControlCenterSourceScope,
  createControlCenterEventSource,
  type GatewayEvent,
  resolveGatewayWsUrl
} from '@hermes/shared'
import { atom } from 'nanostores'

import { HermesGateway } from '@/hermes'
import { markNativeNotifyBaseline } from '@/store/notify-baseline'
import { setGatewayState } from '@/store/session'

// ── Multi-profile gateway routing ──────────────────────────────────────────
// Concurrent sessions across profiles need concurrent sockets: the renderer's
// event handler is already session-keyed, so the only thing stopping two
// profiles streaming at once was the single swapping socket. We keep that one
// socket as the PRIMARY (window) backend — owned by use-gateway-boot, with all
// its boot-progress / sleep-wake machinery — and add one persistent SECONDARY
// socket per *other* profile that has live work. Every socket feeds the same
// handleGatewayEvent, so background sessions keep painting. Single-profile users
// only ever have the primary, so their path is byte-for-byte unchanged.

const normKey = (profile: string | null | undefined): string => (profile ?? '').trim() || 'default'

// Read connection state through a call so TS control-flow analysis doesn't
// narrow the getter to a constant across guards (it genuinely changes).
const isOpen = (gateway: HermesGateway | null): boolean => gateway?.connectionState === 'open'

interface RegistryConfig {
  onEvent: (event: GatewayEvent) => void
}

// ── Secondary (pool) backends ──────────────────────────────────────────────
interface Secondary {
  profile: string
  gateway: HermesGateway
  controlCenterEventSource: ControlCenterEventSource | null
  offEvent: () => void
  offState: () => void
  reconnectTimer: ReturnType<typeof setTimeout> | null
  reconnectAttempt: number
  reconnecting: boolean
  // While true the entry auto-reconnects on drop; pruning flips it off so a
  // deliberate close doesn't trigger the backoff loop.
  wantOpen: boolean
}

// ── HMR-stable module state ─────────────────────────────────────────────────
// All mutable singletons (live sockets, active-profile routing, the event
// registry) live in ONE container parked on globalThis, NOT in module-level
// `let`/`const` bindings. Reason: this module is imported widely without an HMR
// boundary that accepts it, so editing it (or anything that fans out to it)
// makes Vite issue a FULL PAGE RELOAD — which would kill every live socket and
// drop the agent session on an unrelated edit. Persisting the state on
// globalThis + self-accepting HMR (bottom of file) turns that full reload into
// an in-place hot update that preserves the sockets. Production strips
// import.meta.hot, and a fresh page realm starts with an empty container, so the
// runtime behavior is identical to plain module state.
interface GatewayRegistryState {
  config: RegistryConfig | null
  primaryGateway: HermesGateway | null
  primaryProfile: string
  activeKey: string
  secondaries: Map<string, Secondary>
  // Redeemed connection-code (employee worker) mode: while active this socket
  // IS the app-wide active gateway and nothing (async primary boot, profile
  // switch, send-path ensureGatewayProfile) may unseat it.
  employeeGateway: HermesGateway | null
  employeeActive: boolean
  $gateway: ReturnType<typeof atom<HermesGateway | null>>
  controlCenterEventSource: ControlCenterEventSource | null
  controlCenterEventSourceScope: ControlCenterSourceScope | null
}

const STATE_KEY = Symbol.for('hermes.desktop.gatewayRegistryState')

function createRegistryState(): GatewayRegistryState {
  return {
    config: null,
    primaryGateway: null,
    primaryProfile: 'default',
    activeKey: 'default',
    secondaries: new Map<string, Secondary>(),
    employeeGateway: null,
    employeeActive: false,
    // The active gateway instance, exposed for inline message-stream
    // components (inline ClarifyTool, model overlays) that call gateway
    // methods without the instance threaded down through props.
    $gateway: atom<HermesGateway | null>(null),
    controlCenterEventSource: null,
    controlCenterEventSourceScope: null
  }
}

// Dev only: park the singletons on globalThis so an HMR re-eval of this module
// (self-accepted at the bottom) hands back the SAME live sockets/atoms instead
// of resetting them — that's what keeps the agent session alive across UI edits.
// `import.meta.hot` is undefined in production, so Vite dead-code-eliminates the
// entire globalThis branch and prod uses a plain module-local singleton — no
// globalThis, no Symbol.for. Both realms load the module once, so the container's
// shape and lifetime are identical either way.
function gatewayState(): GatewayRegistryState {
  if (import.meta.hot) {
    const store = globalThis as unknown as { [STATE_KEY]?: GatewayRegistryState }
    store[STATE_KEY] ??= createRegistryState()

    return store[STATE_KEY]
  }

  return createRegistryState()
}

const g = gatewayState()

// Re-exported as a stable binding: the atom instance lives in `g`, so every hot
// reload of this module hands back the SAME atom subscribers are already wired
// to. (A fresh `atom()` per reload would orphan existing subscriptions.)
export const $gateway = g.$gateway

// Reactive mirror of employee mode for wiring-level effects (session/model
// refreshes that must re-point at the employee worker on activation).
export const $employeeMode = atom<boolean>(false)

export function configureGatewayRegistry(cfg: RegistryConfig): void {
  g.config = cfg
}

/**
 * Feed a synthetic event through the exact same fan-out a real socket frame
 * takes (`config.onEvent` → the desktop's `handleGatewayEvent`). Used by
 * dev-only tooling to exercise the real event branches (e.g. the credit-notice
 * demo) without a backend that can produce the event on demand. No-op until a
 * registry is configured.
 */
export function emitLocalGatewayEvent(event: GatewayEvent): void {
  g.config?.onEvent(event)
}

// Scope builder that also wires dispose-to-cache-drop: when the host disposes
// the source (route unmount / remount / profile switch), the cached reference is
// cleared so the next acquisition rebuilds the source and re-registers the onState
// observer instead of re-returning a destroyed object (P1-2).
function scopeForProfile(profile: string, extra: ControlCenterSourceScope = {}): ControlCenterSourceScope {
  return {
    profileId: profile,
    ...extra,
    onDispose: source => {
      if (g.controlCenterEventSource === source) {
        g.controlCenterEventSource = null
        g.controlCenterEventSourceScope = null
      }
    }
  }
}

export function setPrimaryGateway(gateway: HermesGateway | null, profile = 'default'): void {
  g.controlCenterEventSource?.dispose()
  g.controlCenterEventSource = gateway && g.activeKey === normKey(profile)
    ? createControlCenterEventSource(gateway, scopeForProfile(normKey(profile)))
    : null
  g.controlCenterEventSourceScope = gateway && g.activeKey === normKey(profile) ? scopeForProfile(normKey(profile)) : null
  g.primaryGateway = gateway
  g.primaryProfile = normKey(profile)
}

export function isActivePrimary(): boolean {
  return g.activeKey === g.primaryProfile
}

export function activeGateway(): HermesGateway | null {
  if (g.employeeActive) {
    return g.employeeGateway
  }

  if (g.activeKey === g.primaryProfile) {
    return g.primaryGateway
  }

  return g.secondaries.get(g.activeKey)?.gateway ?? g.primaryGateway
}

/**
 * Expose the active JsonRpcGatewayClient event stream through the narrow
 * Control Center `eventSource` contract. The underlying gateway owns socket
 * reconnects; callers only need to dispose the returned subscriptions when
 * the route unmounts or the active gateway changes.
 */
export function activeControlCenterEventSource(scope: ControlCenterSourceScope = {}): ControlCenterEventSource | null {
  if (g.activeKey !== g.primaryProfile && !g.secondaries.has(g.activeKey)) {
    return null
  }

  const gateway = activeGateway()

  if (!gateway) {
    return null
  }

  if (scope.profileId !== undefined && scope.profileId !== g.activeKey) {
    return null
  }

  const nextScope: ControlCenterSourceScope = scopeForProfile(g.activeKey, scope)

  const sameScope = (left: ControlCenterSourceScope | null, right: ControlCenterSourceScope): boolean =>
    left?.profileId === right.profileId &&
    left?.connectionId === right.connectionId &&
    left?.projectId === right.projectId &&
    left?.runtimeSessionId === right.runtimeSessionId &&
    left?.storedSessionId === right.storedSessionId

  if (g.controlCenterEventSource && sameScope(g.controlCenterEventSourceScope, nextScope)) {
    return g.controlCenterEventSource
  }

  g.controlCenterEventSource?.dispose()
  g.controlCenterEventSource = createControlCenterEventSource(gateway, nextScope)
  g.controlCenterEventSourceScope = nextScope

  if (g.activeKey !== g.primaryProfile) {
    const entry = g.secondaries.get(g.activeKey)

    if (entry) {entry.controlCenterEventSource = g.controlCenterEventSource}
  }

  return g.controlCenterEventSource
}

/**
 * Ask the active backend to re-emit the latest Control Center snapshot frames
 * on the current connection's lineage (P1-1). The backend emits snapshots once
 * at connection/startup, so a snapshot host mounted after the socket opened
 * misses them; this replay lets the view leave loading. Returns null when the
 * active gateway socket is not open (the connection-time emission is then
 * still pending and arrives after the subscription) and swallows transport
 * failures so a dead socket never surfaces an error to the host.
 */
export function requestControlCenterSnapshotRefresh(): Promise<unknown> | null {
  const gateway = activeGateway()

  if (!gateway || gateway.connectionState !== 'open') {
    return null
  }

  return gateway.request('control-center.snapshot.refresh', {}).catch(() => undefined)
}

// Mirror a backend's connection state into the global composer state, but only
// when that backend is the one the user is currently looking at. Lets the
// composer reflect the active profile's socket without a background reconnect
// flipping the foreground enabled/disabled state.
function reportGatewayState(profile: string, state: ConnectionState): void {
  // Any socket opening replays parked prompts; hold OS notifications so a
  // launch/reconnect doesn't alert about state that already existed.
  if (state === 'open') {
    markNativeNotifyBaseline()
  }

  if (normKey(profile) === g.activeKey) {
    setGatewayState(state)
  }
}

export function reportPrimaryGatewayState(state: ConnectionState): void {
  reportGatewayState(g.primaryProfile, state)
}

function setActive(profile: string): void {
  // Employee mode owns the active gateway until deactivate(): without this
  // guard the async primary boot (adoptPrimaryProfile) and the send-path
  // ensureGatewayProfile('default') call setActive() and silently re-point
  // $gateway at the main backend, so prompt.submit lands there instead of the
  // employee worker (2026-08-04 root cause).
  if (g.employeeActive) {
    return
  }

  g.controlCenterEventSource?.dispose()
  g.controlCenterEventSource = null
  g.controlCenterEventSourceScope = null
  g.activeKey = normKey(profile)
  const gateway = activeGateway()
  g.$gateway.set(gateway)
  setGatewayState(gateway?.connectionState ?? 'closed')
}

function clearTimer(entry: Secondary): void {
  if (entry.reconnectTimer !== null) {
    clearTimeout(entry.reconnectTimer)
    entry.reconnectTimer = null
  }
}

async function openSecondary(entry: Secondary): Promise<void> {
  const desktop = window.hermesDesktop

  if (!desktop) {
    return
  }

  const conn = await desktop.getConnection(entry.profile)
  const wsUrl = await resolveGatewayWsUrl(desktop, conn)
  await entry.gateway.connect(wsUrl)
  void desktop.touchBackend?.(entry.profile).catch(() => undefined)
}

function scheduleReconnect(entry: Secondary): void {
  if (entry.reconnecting || entry.reconnectTimer !== null || !entry.wantOpen) {
    return
  }

  // 1s, 2s, 4s … capped at 15s — same backoff shape as the primary.
  const delay = Math.min(15_000, 1_000 * 2 ** Math.min(entry.reconnectAttempt, 4))
  entry.reconnectAttempt += 1
  entry.reconnectTimer = setTimeout(() => {
    entry.reconnectTimer = null
    void reconnectSecondary(entry)
  }, delay)
}

async function reconnectSecondary(entry: Secondary): Promise<void> {
  if (entry.reconnecting || !entry.wantOpen || isOpen(entry.gateway)) {
    return
  }

  entry.reconnecting = true

  try {
    await openSecondary(entry)
    entry.reconnectAttempt = 0
  } catch {
    // Transport failure → fall through to the backoff below.
  } finally {
    entry.reconnecting = false

    if (entry.wantOpen && !isOpen(entry.gateway)) {
      scheduleReconnect(entry)
    }
  }
}

function createSecondary(profile: string): Secondary {
  const gateway = new HermesGateway()

  const entry: Secondary = {
    profile,
    gateway,
    controlCenterEventSource: null,
    offEvent: () => {},
    offState: () => {},
    reconnectTimer: null,
    reconnectAttempt: 0,
    reconnecting: false,
    wantOpen: true
  }

  entry.offEvent = gateway.onEvent(event => g.config?.onEvent({ ...event, profile }))
  entry.offState = gateway.onState(state => {
    reportGatewayState(profile, state)

    if (state === 'open') {
      entry.reconnectAttempt = 0
      clearTimer(entry)
    } else if ((state === 'closed' || state === 'error') && entry.wantOpen) {
      scheduleReconnect(entry)
    }
  })

  g.secondaries.set(profile, entry)

  return entry
}

// Open `profile`'s socket WITHOUT making it active — the hover-intent pre-warm
// (store/profile). Runs the same spawn + connect chain as a real switch, so by
// click time ensureGatewayForProfile finds an open socket and just activates
// it. No scheduleReconnect on failure: a hover is speculative, so a dead
// backend must not start a background retry loop — the real switch owns retry
// and error UX. An already-open (or primary) profile is a no-op.
export async function openGatewayForProfile(profile: string): Promise<void> {
  const key = normKey(profile)

  if (key === g.primaryProfile) {
    return
  }

  const entry = g.secondaries.get(key) ?? createSecondary(key)
  entry.wantOpen = true

  if (!isOpen(entry.gateway)) {
    await openSecondary(entry)
  }
}

// Make `profile` the active gateway, lazily opening its socket if needed. The
// primary is a no-op fast path. Background sockets are never closed here.
export async function ensureGatewayForProfile(profile: string): Promise<void> {
  const key = normKey(profile)

  if (key === g.primaryProfile) {
    setActive(key)

    return
  }

  let entry = g.secondaries.get(key)

  if (!entry) {
    entry = createSecondary(key)
  }

  entry.wantOpen = true

  if (!isOpen(entry.gateway)) {
    clearTimer(entry)
    entry.reconnectAttempt = 0

    try {
      await openSecondary(entry)
    } catch {
      scheduleReconnect(entry)
    }
  }

  setActive(key)
}

// Reconnect the active gateway after a transient request failure. Primary
// reconnects are owned by use-gateway-boot, so we only drive secondaries here.
export async function ensureActiveGatewayOpen(): Promise<HermesGateway | null> {
  if (g.employeeActive) {
    const gateway = g.employeeGateway

    return gateway && gateway.connectionState === 'open' ? gateway : null
  }

  if (g.activeKey === g.primaryProfile) {
    return g.primaryGateway
  }

  const entry = g.secondaries.get(g.activeKey)

  if (!entry) {
    return null
  }

  if (!isOpen(entry.gateway)) {
    await reconnectSecondary(entry)
  }

  return isOpen(entry.gateway) ? entry.gateway : null
}

// Wake signal (sleep/network/visibility): nudge every live secondary back open.
export function reconnectSecondaryGateways(): void {
  for (const entry of g.secondaries.values()) {
    if (!entry.wantOpen || isOpen(entry.gateway)) {
      continue
    }

    entry.reconnectAttempt = 0
    clearTimer(entry)
    void reconnectSecondary(entry)
  }
}

// Keep the idle reaper from killing a backend we still need: ping every live
// secondary. The active one is pinged separately (touchActiveGatewayBackend).
export function touchSecondaryGateways(): void {
  const desktop = window.hermesDesktop

  for (const entry of g.secondaries.values()) {
    if (entry.wantOpen) {
      void desktop?.touchBackend?.(entry.profile).catch(() => undefined)
    }
  }
}

// Tear a secondary down: stop its reconnect loop, detach listeners, close the
// socket. Caller handles removal from the map.
function disposeSecondary(entry: Secondary): void {
  entry.wantOpen = false
  clearTimer(entry)
  entry.offEvent()
  entry.offState()
  entry.controlCenterEventSource?.dispose()
  entry.controlCenterEventSource = null
  entry.gateway.close()
}

// Close + evict secondaries whose profile is neither active nor in `keep`
// (profiles with a running / needs-input session). Bounds cost to live work.
export function pruneSecondaryGateways(keep: Set<string>): void {
  for (const [key, entry] of [...g.secondaries]) {
    if (key === g.activeKey || keep.has(key)) {
      continue
    }

    disposeSecondary(entry)
    g.secondaries.delete(key)
  }
}

export function closeSecondaryGateways(): void {
  for (const entry of g.secondaries.values()) {
    disposeSecondary(entry)
  }

  g.secondaries.clear()
}

// ---------------------------------------------------------------------------
// Phase B (B4): employee-scoped gateway connection.
// ---------------------------------------------------------------------------
// A redeemed Bosimao connection code yields a ws_ticket that authenticates the
// client on the employee worker's /api/ws (the ticket is single-use, short-TTL,
// and scoped to that employee). These helpers build the scoped WS URL and open
// a HermesGateway against it, so chat/session/capability requests travel with
// the employee identity bound at upgrade time. Without a ticket the base URL
// is returned unchanged: un-redeemed desktop keeps today's default backend
// path (drop-in compatible).

export interface EmployeeScopedConnection {
  /** Employee worker gateway base URL, e.g. ws://127.0.0.1:<port>/api/ws. */
  gatewayUrl: string
  /** Redeemed connection-code ws_ticket (single-use, short-TTL). */
  wsTicket: string
  employeeId: string
}

export function buildEmployeeScopedGatewayUrl(gatewayUrl: string, wsTicket: string): string {
  if (typeof gatewayUrl !== 'string' || !/^wss?:\/\//i.test(gatewayUrl)) {
    return gatewayUrl
  }

  const ticket = typeof wsTicket === 'string' ? wsTicket.trim() : ''

  if (!ticket) {
    return gatewayUrl
  }

  const separator = gatewayUrl.includes('?') ? '&' : '?'

  return `${gatewayUrl}${separator}ticket=${encodeURIComponent(ticket)}`
}

/** Open a dedicated gateway socket against an employee worker. */
export async function connectEmployeeScopedGateway(scope: EmployeeScopedConnection): Promise<HermesGateway> {
  const gateway = new HermesGateway()
  await gateway.connect(buildEmployeeScopedGatewayUrl(scope.gatewayUrl, scope.wsTicket))

  return gateway
}

export function isEmployeeModeActive(): boolean {
  return g.employeeActive
}

/**
 * Activate a redeemed employee gateway as the app-wide active gateway so the
 * chat/sidebar surface talks to the employee worker (root cause 2026-08-04:
 * the employee socket previously lived only in ConnectGate's local ref, so
 * $gateway/$gatewayState never pointed at it and the shell had nothing to
 * render). The socket is sticky: while employee mode is active, setActive /
 * ensureGatewayForProfile / ensureGatewayProfile cannot unseat it, and its
 * events are fanned into the shared handleGatewayEvent funnel tagged
 * profile='employee'. Returns a deactivate() that restores the previous
 * (primary) gateway and its connection state.
 */
export function activateEmployeeGateway(gateway: HermesGateway): () => void {
  const previousActiveKey = g.activeKey
  g.employeeActive = true
  g.employeeGateway = gateway
  g.activeKey = 'employee'
  $employeeMode.set(true)
  g.$gateway.set(gateway)
  setGatewayState(gateway.connectionState ?? 'closed')
  const offState = gateway.onState((state) => {
    if (g.employeeActive) {
      setGatewayState(state)
    }
  })
  // The employee socket must feed the same event funnel as every other
  // gateway, or message.delta/complete from the worker never reach the chat
  // surface (2026-08-04: the worker processed zero prompts and replies could
  // not render). Events are tagged profile='employee' so the wiring can
  // isolate the employee surface from primary/background events.
  const offEvent = gateway.onEvent((event) => {
    if (g.employeeActive) {
      g.config?.onEvent({ ...event, profile: 'employee' })
    }
  })
  return () => {
    offState()
    offEvent()
    g.employeeActive = false
    g.employeeGateway = null
    $employeeMode.set(false)
    g.activeKey = previousActiveKey
    const primary = activeGateway()
    g.$gateway.set(primary)
    setGatewayState(primary?.connectionState ?? 'closed')
  }
}

// Self-accept so editing this module (or a fan-out that lands here) is an
// in-place hot update instead of a full page reload — the live sockets in `g`
// survive the swap. Dev-only: production strips import.meta.hot.
if (import.meta.hot) {
  import.meta.hot.accept()
}
