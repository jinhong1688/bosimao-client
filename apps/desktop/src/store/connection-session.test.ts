import { beforeEach, describe, expect, it, vi } from 'vitest'

const SESSION_KEY = 'bosimao.client.connection.v1'

function makeSession(overrides: Partial<import('@/store/connection-session').ConnectionSession> = {}) {
  return {
    token: 'token-1',
    employeeId: 'employee-1',
    scopes: ['chat', 'artifacts'],
    expiresAt: new Date(Date.now() + 60_000).toISOString(),
    connectedAt: new Date().toISOString(),
    ...overrides
  }
}

async function loadStore() {
  return await import('./connection-session')
}

const reload = () => vi.resetModules()

describe('connection session persistence (A2)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    vi.resetModules()
  })

  it('persists a redeemed session and restores it after a reload', async () => {
    const s1 = await loadStore()
    const session = makeSession()
    s1.setConnectionSession(session)

    expect(s1.$connectionSession.get()).toEqual(session)
    expect(window.localStorage.getItem(SESSION_KEY)).not.toBeNull()

    reload()
    const s2 = await loadStore()
    expect(s2.$connectionSession.get()).toEqual(session)
  })

  it('clears the session on explicit disconnect and does not restore it', async () => {
    const s1 = await loadStore()
    s1.setConnectionSession(makeSession())
    s1.clearConnectionSession()

    expect(s1.$connectionSession.get()).toBeNull()
    expect(window.localStorage.getItem(SESSION_KEY)).toBeNull()

    reload()
    const s2 = await loadStore()
    expect(s2.$connectionSession.get()).toBeNull()
  })

  it('drops an expired session on load instead of resurrecting it', async () => {
    const s1 = await loadStore()
    s1.setConnectionSession(makeSession({ expiresAt: new Date(Date.now() - 1000).toISOString() }))

    reload()
    const s2 = await loadStore()
    expect(s2.$connectionSession.get()).toBeNull()
    expect(window.localStorage.getItem(SESSION_KEY)).toBeNull()
  })

  it('rejects malformed persisted payloads', async () => {
    window.localStorage.setItem(SESSION_KEY, JSON.stringify({ token: '', employeeId: 'x', scopes: [], expiresAt: 'nope' }))

    const s1 = await loadStore()
    expect(s1.$connectionSession.get()).toBeNull()
  })

  it('hasActiveConnection reflects expiry', async () => {
    const s1 = await loadStore()
    expect(s1.hasActiveConnection()).toBe(false)

    s1.setConnectionSession(makeSession())
    expect(s1.hasActiveConnection()).toBe(true)

    s1.setConnectionSession(makeSession({ expiresAt: new Date(Date.now() - 1000).toISOString() }))
    expect(s1.hasActiveConnection()).toBe(false)
  })
})
