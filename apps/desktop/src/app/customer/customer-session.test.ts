import { describe, expect, it } from 'vitest'

import { CUSTOMER_SESSION_STORAGE_KEY, isCustomerSession, readCustomerSession } from './customer-session'

const validSession = {
  ok: true,
  tenantId: 't1',
  instanceId: 'i1',
  sessionId: 'srv-session-1',
  userId: 'u1',
  channelThreadId: 'ch-1',
  businessThreadId: 'biz-1',
  connectionStatus: 'connected',
  connectionLabel: '员工-1',
  nextActionLabel: null,
  final_pass_allowed: false,
  customer_opened_allowed: false
}

// 第1层身份 (contract §4): the shell only accepts the exact allowlisted
// ConnectResponse shape the bosimao-client login page persists — anything else
// is not a customer identity.
describe('isCustomerSession (allowlist, fail-closed)', () => {
  it('accepts the exact contract shape', () => {
    expect(isCustomerSession(validSession)).toBe(true)
  })

  it('rejects missing / partial / invented identities', () => {
    expect(isCustomerSession(null)).toBe(false)
    expect(isCustomerSession({})).toBe(false)
    expect(isCustomerSession({ ...validSession, sessionId: '' })).toBe(false)
    expect(isCustomerSession({ ...validSession, ok: 'yes' })).toBe(false)
    expect(isCustomerSession({ ...validSession, tenantId: 1 })).toBe(false)
    expect(isCustomerSession({ ...validSession, connectionStatus: 'bogus' })).toBe(false)
    expect(isCustomerSession({ ...validSession, customer_opened_allowed: true })).toBe(false)
    expect(isCustomerSession({ ...validSession, final_pass_allowed: true })).toBe(false)
    expect(isCustomerSession({ ...validSession, userId: undefined })).toBe(false)
  })
})

describe('readCustomerSession (shared sessionStorage bridge)', () => {
  it('reads the persisted server-issued session from the client storage key', () => {
    const storage = {
      getItem: (key: string) => (key === CUSTOMER_SESSION_STORAGE_KEY ? JSON.stringify(validSession) : null)
    }
    expect(readCustomerSession(storage)).toEqual(validSession)
  })

  it('returns null for missing or malformed storage', () => {
    expect(readCustomerSession({ getItem: () => null })).toBe(null)
    expect(readCustomerSession({ getItem: () => 'not-json' })).toBe(null)
    expect(readCustomerSession({ getItem: () => JSON.stringify({ ok: true }) })).toBe(null)
    expect(readCustomerSession(null)).toBe(null)
    expect(readCustomerSession(undefined)).toBe(null)
  })
})