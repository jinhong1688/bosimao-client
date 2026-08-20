import { atom } from 'nanostores'

import { readJson, writeJson } from '@/lib/storage'

/**
 * Redeemed Bosimao employee connection session (A2, client side).
 *
 * Persisted so a disconnected/reloaded client reuses the redeemed credentials;
 * cleared on explicit disconnect/exit. Expired sessions are dropped on load.
 */
export interface ConnectionSession {
  token: string
  employeeId: string
  scopes: string[]
  expiresAt: string
  connectedAt: string
  /** A1 redeem ws_ticket (single-use upgrade credential for the employee gateway). */
  wsTicket?: string
  /** Employee worker gateway base URL (runtime-provided; required to connect). */
  gatewayUrl?: string
  /** Contract §5.2: customer identity bound by the server-side login session. */
  tenantId?: string
  customerUserId?: string
}

const SESSION_KEY = 'bosimao.client.connection.v1'

export function isConnectionSession(value: unknown): value is ConnectionSession {
  if (value === null || typeof value !== 'object') return false
  const session = value as Record<string, unknown>
  return (
    typeof session.token === 'string' &&
    session.token.length > 0 &&
    typeof session.employeeId === 'string' &&
    session.employeeId.length > 0 &&
    Array.isArray(session.scopes) &&
    session.scopes.every(scope => typeof scope === 'string') &&
    typeof session.expiresAt === 'string' &&
    !Number.isNaN(Date.parse(session.expiresAt)) &&
    typeof session.connectedAt === 'string' &&
    !Number.isNaN(Date.parse(session.connectedAt)) &&
    (session.wsTicket === undefined || typeof session.wsTicket === 'string') &&
    (session.gatewayUrl === undefined || typeof session.gatewayUrl === 'string') &&
    (session.tenantId === undefined || typeof session.tenantId === 'string') &&
    (session.customerUserId === undefined || typeof session.customerUserId === 'string')
  )
}

function loadSession(): ConnectionSession | null {
  const parsed = readJson<unknown>(SESSION_KEY)
  if (!isConnectionSession(parsed)) return null
  if (Date.parse(parsed.expiresAt) <= Date.now()) {
    // Expired credentials must not resurrect on reconnect.
    writeJson(SESSION_KEY, null)
    return null
  }
  return parsed
}

export const $connectionSession = atom<ConnectionSession | null>(loadSession())

export function setConnectionSession(session: ConnectionSession): void {
  $connectionSession.set(session)
  writeJson(SESSION_KEY, session)
}

export function clearConnectionSession(): void {
  $connectionSession.set(null)
  writeJson(SESSION_KEY, null)
}

export function hasActiveConnection(): boolean {
  const session = $connectionSession.get()
  return session !== null && Date.parse(session.expiresAt) > Date.now()
}
