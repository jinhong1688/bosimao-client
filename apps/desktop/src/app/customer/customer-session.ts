/**
 * Customer-session bridge (第1层身份, contract §4).
 *
 * The desktop shell does NOT re-implement login: the real CloudBase login /
 * registration / OTP page lives in `apps/bosimao-client` (ConnectPage) and is
 * mounted as an iframe at `/client/login`. The client persists the
 * server-issued customer session (ConnectResponse allowlist) in
 * sessionStorage under `bosimao_customer_session_v1`; because the iframe and
 * the shell share the same origin and tab, the shell reads that same key to
 * learn "the customer logged in". The allowlist here is the exact
 * reconstruction the client's own sessionStore validates (parseSafeConnectResponse
 * in apps/bosimao-client/src/stores/sessionStore.ts) — nothing beyond the
 * contract shape is accepted, and the customer user identity is NEVER
 * self-reported: it only exists because the server issued it at login.
 */

/** Storage key shared with apps/bosimao-client (sessionStore.ts). */
export const CUSTOMER_SESSION_STORAGE_KEY = 'bosimao_customer_session_v1'

export interface CustomerSession {
  ok: true
  tenantId: string
  instanceId: string
  sessionId: string
  userId: string
  channelThreadId: string
  businessThreadId: string
  connectionStatus: 'verifying' | 'connected'
  connectionLabel: string
  nextActionLabel: string | null
  final_pass_allowed: false
  customer_opened_allowed: false
}

/** Fail-closed allowlist: any field off the contract shape invalidates the session. */
export function isCustomerSession(value: unknown): value is CustomerSession {
  if (value === null || typeof value !== 'object') return false
  const candidate = value as Record<string, unknown>
  return (
    candidate.ok === true &&
    typeof candidate.tenantId === 'string' &&
    typeof candidate.instanceId === 'string' &&
    typeof candidate.sessionId === 'string' &&
    (candidate.sessionId as string).trim().length > 0 &&
    typeof candidate.userId === 'string' &&
    typeof candidate.channelThreadId === 'string' &&
    typeof candidate.businessThreadId === 'string' &&
    (candidate.connectionStatus === 'verifying' || candidate.connectionStatus === 'connected') &&
    typeof candidate.connectionLabel === 'string' &&
    (candidate.nextActionLabel === null || typeof candidate.nextActionLabel === 'string') &&
    candidate.final_pass_allowed === false &&
    candidate.customer_opened_allowed === false
  )
}

/**
 * Read the persisted customer session from storage (default: sessionStorage,
 * shared with the /client/ iframe). Invalid or missing values return null.
 */
export function readCustomerSession(
  storage: Pick<Storage, 'getItem'> | null | undefined = typeof sessionStorage !== 'undefined' ? sessionStorage : null,
): CustomerSession | null {
  if (!storage) return null
  try {
    const stored = storage.getItem(CUSTOMER_SESSION_STORAGE_KEY)
    if (!stored) return null
    const parsed: unknown = JSON.parse(stored)
    if (isCustomerSession(parsed)) return parsed
  } catch {
    // Malformed / unreadable storage must never fabricate an identity.
  }
  return null
}
