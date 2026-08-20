import type { ConnectionSession } from '@/store/connection-session'
import { readCustomerSession, type CustomerSession } from '@/app/customer/customer-session'

/**
 * A1 connection-code redeem contract (bosimao.connectionCode.redeem), as
 * merged by the A1 slice:
 *
 *   bosimao.connectionCode.redeem { code, client_id? }
 *     -> { session_token, ws_ticket, employee_id, profile, scopes, expires_at }
 *
 * `expires_at` is a UNIX-seconds integer; this adapter converts it to ISO and
 * normalizes the response into the persisted client session shape. Redeem
 * failures are normalized into a small set of UI kinds so the connect page can
 * render a wrong-code / expired / rejected distinction without depending on
 * backend error-code strings.
 */
export interface ConnectionCodeRedeemResult {
  token: string
  employee_id: string
  scopes: string[]
  expiresAt: string
  /** A1 ws_ticket for the employee gateway upgrade; required to connect. */
  wsTicket?: string
  /** Employee gateway base URL (runtime-provided; required to connect). */
  gatewayUrl?: string
  /** Customer identity bound at login (contract 5.2); optional until present. */
  tenantId?: string
  customerUserId?: string
}

export type ConnectionCodeErrorKind =
  | 'expired_code'
  | 'invalid_code'
  | 'network'
  | 'revoked_code'
  | 'identity_required'
  | 'identity_invalid'
  | 'identity_expired'
  | 'identity_mismatch'
  | 'unknown'

export interface ConnectionCodeError {
  kind: ConnectionCodeErrorKind
  message: string
}

export type ConnectionCodeRedeemOutcome =
  | { ok: true; session: ConnectionSession }
  | { ok: false; error: ConnectionCodeError }

export interface ConnectionCodeClient {
  redeem: (input: { code: string }) => Promise<ConnectionCodeRedeemOutcome>
}

/** Normalize the A1 redeem payload into the persisted client session shape. */
export function toConnectionSession(result: ConnectionCodeRedeemResult, now = new Date()): ConnectionSession {
  return {
    token: result.token,
    employeeId: result.employee_id,
    scopes: [...result.scopes],
    expiresAt: result.expiresAt,
    connectedAt: now.toISOString(),
    ...(result.wsTicket ? { wsTicket: result.wsTicket } : {}),
    ...(result.gatewayUrl ? { gatewayUrl: result.gatewayUrl } : {}),
    ...(result.tenantId ? { tenantId: result.tenantId } : {}),
    ...(result.customerUserId ? { customerUserId: result.customerUserId } : {})
  }
}

const ERROR_CODE_TO_KIND: Record<string, ConnectionCodeErrorKind> = {
  CODE_EXPIRED: 'expired_code',
  CODE_INVALID: 'invalid_code',
  CODE_REVOKED: 'revoked_code',
  EXPIRED_CODE: 'expired_code',
  INVALID_CODE: 'invalid_code',
  REVOKED_CODE: 'revoked_code',
  expired_code: 'expired_code',
  invalid_code: 'invalid_code',
  revoked_code: 'revoked_code'
}

const EXPIRED_MESSAGE = '该连接码已过期，请联系中控获取新的连接码。'
const INVALID_MESSAGE = '该连接码无效。'
const REVOKED_MESSAGE = '该连接码已被撤销，无法继续使用。'
const IDENTITY_REQUIRED_MESSAGE = '请先完成客户登录后再绑定连接码。'
const IDENTITY_INVALID_MESSAGE = '客户身份校验失败，请重新登录后重试。'
const IDENTITY_EXPIRED_MESSAGE = '客户登录已过期，请重新登录后再试。'
const IDENTITY_MISMATCH_MESSAGE = '当前客户身份与该连接码不匹配。'

/**
 * Map a redeem failure to a UI kind. A1 surfaces its exception class in the
 * JSON-RPC error message (UnknownCode / CodeExpired / EmployeeUnavailable);
 * the code-string map covers future explicit error codes.
 */
export function classifyRedeemError(error: unknown): ConnectionCodeError {
  const value = (error ?? {}) as { code?: unknown; message?: unknown }
  const message = typeof value.message === 'string' ? value.message : ''
  if (message.startsWith('CodeExpired')) return { kind: 'expired_code', message: EXPIRED_MESSAGE }
  if (message.startsWith('UnknownCode')) return { kind: 'invalid_code', message: INVALID_MESSAGE }
  if (message.startsWith('EmployeeUnavailable')) return { kind: 'invalid_code', message: '该员工当前不可连接。' }
  if (message.startsWith('CustomerIdentityRequired')) return { kind: 'identity_required', message: IDENTITY_REQUIRED_MESSAGE }
  if (message.startsWith('CustomerIdentityInvalid')) return { kind: 'identity_invalid', message: IDENTITY_INVALID_MESSAGE }
  if (message.startsWith('CustomerIdentityExpired')) return { kind: 'identity_expired', message: IDENTITY_EXPIRED_MESSAGE }
  if (message.startsWith('CustomerIdentityMismatch')) return { kind: 'identity_mismatch', message: IDENTITY_MISMATCH_MESSAGE }

  const code = value.code
  const kind = typeof code === 'string' ? ERROR_CODE_TO_KIND[code] : undefined
  if (kind) {
    return { kind, message: kind === 'expired_code' ? EXPIRED_MESSAGE : kind === 'revoked_code' ? REVOKED_MESSAGE : INVALID_MESSAGE }
  }
  if (code === 'network' || code === 'NETWORK' || error instanceof TypeError) {
    return { kind: 'network', message: '网络不可用，请稍后重试。' }
  }
  return { kind: 'unknown', message: '连接失败，请稍后重试。' }
}

/** Validate the A1 redeem payload shape; throws { code } on mismatch. */
export function normalizeRedeemResult(raw: unknown): ConnectionCodeRedeemResult {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (
    typeof value.session_token !== 'string' ||
    value.session_token.length === 0 ||
    typeof value.employee_id !== 'string' ||
    value.employee_id.length === 0 ||
    !Array.isArray(value.scopes) ||
    value.scopes.some(scope => typeof scope !== 'string') ||
    typeof value.expires_at !== 'number' ||
    !Number.isFinite(value.expires_at)
  ) {
    throw { code: 'invalid_payload' }
  }
  return {
    token: value.session_token,
    employee_id: value.employee_id,
    scopes: [...(value.scopes as string[])],
    expiresAt: new Date((value.expires_at as number) * 1000).toISOString(),
    ...(typeof value.ws_ticket === 'string' && value.ws_ticket.length > 0 ? { wsTicket: value.ws_ticket } : {}),
    ...(typeof value.gateway_url === 'string' && value.gateway_url.length > 0 ? { gatewayUrl: value.gateway_url } : {}),
    ...(typeof value.tenant_id === 'string' && value.tenant_id.length > 0 ? { tenantId: value.tenant_id } : {}),
    ...(typeof value.customer_user_id === 'string' && value.customer_user_id.length > 0 ? { customerUserId: value.customer_user_id } : {})
  }
}

export interface CustomerSessionIdentity {
  sessionId: string
  tenantId: string
  instanceId: string
  userId: string
}

/** Map the allowlisted customer session onto the register RPC params. Returns
 * null when no login session exists (the login gate has not run), so the
 * redeem call is sent without a token and the backend refuses fail-closed.
 */
export function customerSessionIdentity(
  session: CustomerSession | null | undefined
): CustomerSessionIdentity | null {
  if (!session) return null
  if (!session.sessionId || !session.tenantId || !session.instanceId || !session.userId) return null
  return {
    sessionId: session.sessionId,
    tenantId: session.tenantId,
    instanceId: session.instanceId,
    userId: session.userId
  }
}

/** Server-issued redeem credential cache, keyed by the login session id. */
let customerSessionTokenCache: { sessionId: string; token: string } | null = null

/**
 * Mint (or reuse) the server-issued customer session token for the current
 * login session. The token is created server-side by
 * ``bosimao.customerSession.register`` from the ConnectResponse identity the
 * login page persisted; it is the ONLY credential the backend accepts at
 * redeem time. Returns null when no customer session exists.
 */
export async function resolveCustomerSessionToken(
  requestGateway: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  session: CustomerSession | null | undefined
): Promise<string | null> {
  const identity = customerSessionIdentity(session)
  if (!identity) return null
  if (customerSessionTokenCache?.sessionId === identity.sessionId) return customerSessionTokenCache.token
  const raw = await requestGateway('bosimao.customerSession.register', {
    session_id: identity.sessionId,
    tenant_id: identity.tenantId,
    instance_id: identity.instanceId,
    customer_user_id: identity.userId
  })
  const value = raw as { customer_session_token?: unknown }
  if (typeof value.customer_session_token !== 'string' || value.customer_session_token.length === 0) {
    throw { code: 'IDENTITY_REGISTER_FAILED', message: 'CustomerSession.register failed' }
  }
  customerSessionTokenCache = { sessionId: identity.sessionId, token: value.customer_session_token }
  return value.customer_session_token
}

/**
 * JSON-RPC adapter for the A1 method. `requestGateway` is the desktop gateway
 * call surface (the same `requestGateway(method, params)` the rest of the app
 * uses). When a customer session is available (getCustomerSession, default:
 * the shared sessionStorage bridge) the adapter mints the server-side token
 * and carries it on redeem; tests inject a fake redeem client directly.
 */
export function createConnectionCodeClient(
  requestGateway: (method: string, params: Record<string, unknown>) => Promise<unknown>,
  getCustomerSession: () => CustomerSession | null = readCustomerSession
): ConnectionCodeClient {
  return {
    async redeem({ code }) {
      try {
        const customerSessionToken = await resolveCustomerSessionToken(requestGateway, getCustomerSession())
        const raw = await requestGateway('bosimao.connectionCode.redeem', {
          code,
          customer_session_token: customerSessionToken
        })
        return { ok: true, session: toConnectionSession(normalizeRedeemResult(raw)) }
      } catch (error) {
        return { ok: false, error: classifyRedeemError(error) }
      }
    }
  }
}
