// @ts-check

import { createControlCenterEventSource } from '../../shared/src/control-center-event-source.ts'
import { JsonRpcGatewayClient } from '../../shared/src/json-rpc-gateway.ts'

/**
 * Browser standalone-entry host bootstrap (P1-2, P1-A gated).
 *
 * The desktop host owns the gateway event source internally (gateway store ->
 * createControlCenterEventSource); the standalone browser entry
 * (apps/control-center/index.html) has no Electron main to hand it one, so its
 * snapshot routes would sit in loading forever with no
 * window.__CONTROL_CENTER_EVENT_SOURCE__ writer anywhere in the repo.
 *
 * This module bridges the SAME shared gateway bridge the desktop host uses
 * (JsonRpcGatewayClient -> createControlCenterEventSource) and publishes it on
 * the window seam before admin-entry self-mounts. The embedder supplies the
 * backend WS URL (+ optional identity scope) via
 * window.__BOSIMAO_CONTROL_CENTER_HOST_CONFIG__ = { gatewayUrl, scope }.
 * Without a config the bootstrap returns null and the entry keeps its honest
 * degraded loading/error behavior - it never fabricates data.
 *
 * P1-A gated deployments (OAuth/password gate engaged) never inject the
 * loopback WS credential seam, so the bootstrap mints a 30s single-use WS
 * ticket via a same-origin ``POST /api/auth/ws-ticket`` (session cookie
 * rides along) and appends ``?ticket=`` to the gateway URL before dialing.
 * The ticket lives only in memory for the duration of one connect - it is
 * never written to localStorage/sessionStorage and never published on a
 * window seam.
 */

/**
 * @typedef {{ gatewayUrl: string, scope?: Record<string, unknown>, authMode?: 'gated' | 'token' }} BrowserControlCenterHostConfig
 * @typedef {{ source: import('../../shared/src/control-center-event-source.ts').ControlCenterEventSource, refresh: () => Promise<unknown> | void }} BrowserControlCenterHost
 * @typedef {{ status: 'connected', source: import('../../shared/src/control-center-event-source.ts').ControlCenterEventSource, refresh: () => Promise<unknown> | void }} ConnectedControlCenterBrowserHost
 * @typedef {{ status: 'auth_required' }} ControlCenterAuthRequiredResult
 * @typedef {{ status: 'unavailable', reason?: string }} ControlCenterUnavailableResult
 */

/** Origin-root ticket endpoint served by ``hermes_cli.dashboard_auth.routes``. */
const WS_TICKET_PATH = '/api/auth/ws-ticket'

/**
 * @param {{ __BOSIMAO_CONTROL_CENTER_HOST_CONFIG__?: BrowserControlCenterHostConfig } | undefined} targetWindow
 * @returns {BrowserControlCenterHostConfig | null}
 */
export function readControlCenterBrowserHostConfig(targetWindow) {
  if (!targetWindow) return null
  const config = targetWindow.__BOSIMAO_CONTROL_CENTER_HOST_CONFIG__
  if (!config || typeof config !== 'object') return null
  const raw = /** @type {Record<string, unknown>} */ (config)
  const gatewayUrl = typeof raw.gatewayUrl === 'string' ? raw.gatewayUrl.trim() : ''
  if (!gatewayUrl) return null
  const scope =
    raw.scope && typeof raw.scope === 'object' ? /** @type {Record<string, unknown>} */ (raw.scope) : {}
  const authMode = raw.authMode === 'gated' || raw.authMode === 'token' ? raw.authMode : undefined
  return authMode ? { gatewayUrl, scope, authMode } : { gatewayUrl, scope }
}

/**
 * Read the loopback WS credential the backend may inject alongside the config.
 *
 * P1-A host wiring keeps ``__BOSIMAO_CONTROL_CENTER_HOST_CONFIG__``
 * connection-only (never a credential). On loopback/``--insecure`` binds the
 * JSON-RPC WebSocket still authenticates with the ephemeral dashboard session
 * token (the same ``_SESSION_TOKEN`` the SPA mount injects for the dashboard
 * page), so the backend publishes it on a separate window seam and the
 * bootstrap appends it to the gateway URL as the standard ``?token=`` WS
 * auth. Gated (cookie/ticket) deployments never inject this seam.
 *
 * @param {{ __BOSIMAO_CONTROL_CENTER_WS_TOKEN__?: unknown } | undefined} targetWindow
 * @returns {string | null}
 */
export function readControlCenterWsCredential(targetWindow) {
  if (!targetWindow) return null
  const raw = targetWindow.__BOSIMAO_CONTROL_CENTER_WS_TOKEN__
  return typeof raw === 'string' && raw.trim().length > 0 ? raw : null
}

/**
 * Append a query auth param to a ws:// URL.
 *
 * Pure connection-URL transform: refuses non-ws/wss URLs and leaves the URL
 * untouched when the value is empty, so the bootstrap keeps working for
 * embedders that inject an already-credentialed URL or rely on a ticket
 * flow.
 *
 * @param {string} gatewayUrl
 * @param {string} paramName
 * @param {string | null | undefined} paramValue
 * @returns {string}
 */
function appendWsQueryParam(gatewayUrl, paramName, paramValue) {
  if (!paramValue) return gatewayUrl
  try {
    const url = new URL(gatewayUrl)
    if (url.protocol !== 'ws:' && url.protocol !== 'wss:') return gatewayUrl
    url.searchParams.set(paramName, paramValue)
    return url.toString()
  } catch {
    return gatewayUrl
  }
}

/**
 * Append the loopback WS credential to a ws:// URL as ``?token=``.
 *
 * @param {string} gatewayUrl
 * @param {string | null | undefined} credential
 * @returns {string}
 */
export function withControlCenterWsCredential(gatewayUrl, credential) {
  return appendWsQueryParam(gatewayUrl, 'token', credential)
}

/**
 * Append a single-use WS ticket to a ws:// URL as ``?ticket=``.
 *
 * The gated-mode WS upgrade only accepts ``?ticket=<minted>`` (the legacy
 * ``?token=`` path is rejected once the OAuth/password gate is engaged), so
 * the gated bootstrap mints a fresh ticket immediately before each connect
 * and appends it here.
 *
 * @param {string} gatewayUrl
 * @param {string | null | undefined} ticket
 * @returns {string}
 */
export function withControlCenterWsTicket(gatewayUrl, ticket) {
  return appendWsQueryParam(gatewayUrl, 'ticket', ticket)
}

/**
 * Resolve the auth mode for a host config.
 *
 * The backend marks the mode explicitly (``authMode``) so the branch never
 * has to guess: gated deployments (OAuth/password gate engaged) are marked
 * ``'gated'`` and never carry the WS credential seam; loopback/``--insecure``
 * binds are marked ``'token'``. Backends that predate the field leave it
 * absent - keep the legacy contract then (seam if present, otherwise the
 * bare URL for embedders that supply an already-credentialed URL or rely on
 * a ticket flow), never inventing a network round-trip.
 *
 * @param {BrowserControlCenterHostConfig | null | undefined} config
 * @param {{ __BOSIMAO_CONTROL_CENTER_WS_TOKEN__?: unknown } | undefined} targetWindow
 * @returns {'gated' | 'token'}
 */
export function resolveControlCenterAuthMode(config, targetWindow) {
  if (config?.authMode === 'gated') return 'gated'
  if (config?.authMode === 'token') return 'token'
  return 'token'
}

/**
 * Derive the same-origin ws-ticket endpoint from the gateway URL.
 *
 * The ticket endpoint is mounted at the origin root (``/api/auth/ws-ticket``)
 * by the backend that also serves the gateway WS URL, so the ticket POST must
 * hit that same origin for the session cookie to ride along. Falls back to a
 * relative path when the gateway URL is not a valid URL.
 *
 * @param {string} gatewayUrl
 * @returns {string | undefined}
 */
function resolveWsTicketEndpointUrl(gatewayUrl) {
  try {
    const url = new URL(gatewayUrl)
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
    url.pathname = WS_TICKET_PATH
    url.search = ''
    url.hash = ''
    return url.toString()
  } catch {
    return undefined
  }
}

/**
 * Raised when the gated WS-ticket mint comes back 401 (missing/expired
 * session cookie). Distinct from generic failures so the bootstrap can
 * degrade to an explicit sign-in prompt instead of an opaque error.
 */
export class ControlCenterAuthRequiredError extends Error {
  /** @type {401} */
  status = 401

  /**
   * @param {string} [message]
   * @param {ErrorOptions} [options]
   */
  constructor(message = 'Control Center session is not authenticated', options) {
    super(message, options)
    this.name = 'ControlCenterAuthRequiredError'
  }
}

/**
 * Mint a single-use WS ticket from the authenticated session cookie.
 *
 * Same-origin ``POST /api/auth/ws-ticket``; the browser sends the HttpOnly
 * session cookie with ``credentials: 'same-origin'``. The ticket is returned
 * to the caller only (never stored, never published), must be used within its
 * TTL, and is consumed by the first WS upgrade.
 *
 * @param {{ gatewayUrl: string, fetch?: typeof fetch, ticketUrl?: string }} deps
 * @returns {Promise<string>}
 */
export async function mintControlCenterWsTicket({ gatewayUrl, fetch: fetchImpl, ticketUrl }) {
  const doFetch = fetchImpl ?? (typeof fetch === 'function' ? fetch : undefined)
  if (typeof doFetch !== 'function') {
    throw new Error('Control Center gated auth requires a fetch implementation')
  }
  const endpoint = ticketUrl || resolveWsTicketEndpointUrl(gatewayUrl) || WS_TICKET_PATH
  const response = await doFetch(endpoint, {
    method: 'POST',
    credentials: 'same-origin'
  })
  if (response.status === 401) {
    throw new ControlCenterAuthRequiredError()
  }
  if (!response.ok) {
    throw new Error(`Control Center ws-ticket request failed (HTTP ${response.status})`)
  }
  const body = await response.json()
  if (!body || typeof body.ticket !== 'string' || body.ticket.length === 0) {
    throw new Error('Control Center ws-ticket response did not include a ticket')
  }
  return body.ticket
}

/**
 * Render the honest sign-in prompt for a gated deployment whose WS ticket
 * mint returned 401.
 *
 * Pure DOM helper used by the standalone entry: nothing is mounted and no
 * event source is published, so the entry keeps its no-fabrication rule. The
 * prompt points at the backend's ``/login`` (the same login surface the
 * dashboard SPA uses in gated mode).
 *
 * @param {Document | undefined} document
 * @returns {boolean} true when the prompt was rendered
 */
export function renderControlCenterAuthRequired(document) {
  const doc = document
  const root = doc?.getElementById?.('control-center-root')
  if (!doc || !root) return false
  root.textContent = ''
  root.dataset.surface = 'control-center'
  root.dataset.viewState = 'unauthorized'

  const message = doc.createElement('p')
  message.textContent = 'Unauthorized: sign in to continue using Control Center.'
  const signIn = doc.createElement('a')
  signIn.href = '/login'
  signIn.textContent = 'Sign in'
  root.append(message, signIn)
  return true
}

/**
 * Connect a real gateway event source and publish it on the window seam.
 *
 * Mode branch (P1-A gated):
 *   - ``token`` (loopback / ``--insecure``, explicit or WS_TOKEN seam
 *     present): reuse the existing loopback credential seam -> ``?token=``.
 *   - ``gated`` (no WS_TOKEN seam): same-origin ``POST /api/auth/ws-ticket``
 *     -> fresh single-use ticket -> ``?ticket=``. A 401 degrades to
 *     ``{ status: 'auth_required' }`` (the entry renders a sign-in prompt);
 *     any other mint failure degrades to ``{ status: 'unavailable' }``.
 *
 * @param {{ targetWindow?: Window | { __CONTROL_CENTER_EVENT_SOURCE__?: unknown, __BOSIMAO_CONTROL_CENTER_HOST_CONFIG__?: BrowserControlCenterHostConfig } | undefined, createClient?: () => { connect: (url: string) => Promise<void> | void, on: (type: import('../../shared/src/json-rpc-gateway.ts').GatewayEventName, handler: (event: import('../../shared/src/json-rpc-gateway.ts').GatewayEvent) => void) => (() => void) | void, request?: (method: string, params?: Record<string, unknown>) => Promise<unknown> }, fetch?: typeof fetch, ticketUrl?: string }} [options]
 * @returns {Promise<ConnectedControlCenterBrowserHost | ControlCenterAuthRequiredResult | ControlCenterUnavailableResult | null>}
 */
export async function bootstrapControlCenterBrowserHost(options = {}) {
  const resolved =
    options.targetWindow === undefined ? (typeof window !== 'undefined' ? window : undefined) : options.targetWindow
  const targetWindow = /** @type {{ __CONTROL_CENTER_EVENT_SOURCE__?: unknown, __BOSIMAO_CONTROL_CENTER_HOST_CONFIG__?: BrowserControlCenterHostConfig, __BOSIMAO_CONTROL_CENTER_WS_TOKEN__?: unknown, __BOSIMAO_GATEWAY_REQUEST__?: (method: string, params?: Record<string, unknown>) => Promise<unknown> } | undefined} */ (resolved)
  const config = readControlCenterBrowserHostConfig(targetWindow)
  if (!config) return null

  const createClient = options.createClient ?? (() => new JsonRpcGatewayClient({}))
  const client = createClient()
  const authMode = resolveControlCenterAuthMode(config, targetWindow)

  let connectUrl
  if (authMode === 'gated') {
    let ticket
    try {
      ticket = await mintControlCenterWsTicket({
        gatewayUrl: config.gatewayUrl,
        fetch: options.fetch,
        ticketUrl: options.ticketUrl
      })
    } catch (error) {
      if (error instanceof ControlCenterAuthRequiredError) {
        return { status: 'auth_required' }
      }
      return {
        status: 'unavailable',
        reason: error instanceof Error ? error.message : 'gateway unavailable'
      }
    }
    connectUrl = withControlCenterWsTicket(config.gatewayUrl, ticket)
  } else {
    const wsCredential = readControlCenterWsCredential(targetWindow)
    connectUrl = withControlCenterWsCredential(config.gatewayUrl, wsCredential)
  }

  await client.connect(connectUrl)
  const source = createControlCenterEventSource(client, config.scope)
  if (targetWindow) targetWindow.__CONTROL_CENTER_EVENT_SOURCE__ = source
  if (targetWindow && typeof client.request === 'function') {
    // Standalone 只读缝（裁决：本版只读）：允许 control-center 在无 admin_token 时
    // 构建只读 kanban 服务（list/next_action）。写方法仍被后端 -32003 拒绝。
    const request = client.request
    targetWindow.__BOSIMAO_GATEWAY_REQUEST__ = (method, params) => request(method, params)
  }

  return {
    status: 'connected',
    source,
    refresh: () => {
      if (typeof client.request !== 'function') return undefined

      return client.request('control-center.snapshot.refresh', {}).catch(() => undefined)
    }
  }
}


