import { render, screen } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MemoryRouter } from 'react-router-dom'

import { $connectionSession } from '@/store/connection-session'
import { $connection } from '@/store/session'
import { $customerSession } from '@/store/customer-auth'

import { CustomerLoginView, customerEntryState, CustomerEntryGate, isConnectionActive } from './login-gate'
import type { CustomerSession } from './customer-session'

const validSession: CustomerSession = {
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

const activeConnection = {
  token: 'tok',
  employeeId: 'e1',
  scopes: ['gateway'],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  connectedAt: new Date().toISOString(),
  wsTicket: 'wst',
  gatewayUrl: 'ws://127.0.0.1:4100/api/ws'
}

const expiredConnection = { ...activeConnection, expiresAt: new Date(Date.now() - 60_000).toISOString() }

const requestGateway = vi.fn(async () => ({}))

afterEach(() => {
  $customerSession.set(null)
  $connectionSession.set(null)
  $connection.set(null)
  vi.clearAllMocks()
})

// 两层认证顺序不可颠倒 (contract §4.1): login first, connection binding second.
describe('customerEntryState (two-layer auth order)', () => {
  it('requires layer 1 (customer session) first', () => {
    expect(customerEntryState(null, false)).toBe('login')
    expect(customerEntryState({} as never, true)).toBe('login')
    expect(customerEntryState(validSession, false)).toBe('bind')
    expect(customerEntryState(validSession, true)).toBe('authed')
  })

  it('treats an expired connection as unbound', () => {
    expect(isConnectionActive(activeConnection)).toBe(true)
    expect(isConnectionActive(expiredConnection)).toBe(false)
    expect(isConnectionActive(null)).toBe(false)
    expect(isConnectionActive(undefined)).toBe(false)
  })
})

describe('CustomerEntryGate (customer window)', () => {
  it('renders the login page (第1层) when there is no customer session', () => {
    $customerSession.set(null)
    $connectionSession.set(activeConnection)
    render(
      <MemoryRouter>
        <CustomerEntryGate requestGateway={requestGateway}>
          <div data-testid="customer-shell">shell</div>
        </CustomerEntryGate>
      </MemoryRouter>
    )
    expect(screen.queryByTestId('customer-shell')).toBeNull()
    expect(document.querySelector('[data-surface="customer-login"]')).not.toBeNull()
    expect(document.querySelector('[data-surface="customer-login-frame"]')).not.toBeNull()
  })

  it('renders the connection-code binding (第2层) after login but before binding', () => {
    $customerSession.set(validSession)
    $connectionSession.set(null)
    render(
      <MemoryRouter>
        <CustomerEntryGate requestGateway={requestGateway}>
          <div data-testid="customer-shell">shell</div>
        </CustomerEntryGate>
      </MemoryRouter>
    )
    expect(document.querySelector('[data-surface="client-connect"]')).not.toBeNull()
    expect(document.querySelector('[data-surface="customer-login"]')).toBeNull()
  })

  it('renders the customer shell only after BOTH layers are present', () => {
    $customerSession.set(validSession)
    $connectionSession.set(activeConnection)
    render(
      <MemoryRouter>
        <CustomerEntryGate requestGateway={requestGateway}>
          <div data-testid="customer-shell">shell</div>
        </CustomerEntryGate>
      </MemoryRouter>
    )
    expect(screen.getByTestId('customer-shell')).toBeDefined()
    expect(document.querySelector('[data-surface="customer-login"]')).toBeNull()
    expect(document.querySelector('[data-surface="client-connect"]')).toBeNull()
  })
})
describe('CustomerLoginView backend-origin wiring (login gate root fix)', () => {
  it('points the login iframe at the backend HTTP origin once the gateway is connected', () => {
    $connection.set({ wsUrl: 'ws://127.0.0.1:4100/api/ws' } as never)
    render(<CustomerLoginView />)
    const frame = document.querySelector<HTMLIFrameElement>('[data-surface="customer-login-frame"]')
    expect(frame?.getAttribute('src')).toBe('http://127.0.0.1:4100/client/login')
  })

  it('keeps an explicit iframeUrl prop in front of the derived backend URL', () => {
    $connection.set({ wsUrl: 'ws://127.0.0.1:4100/api/ws' } as never)
    render(<CustomerLoginView iframeUrl="https://example.test/client/login" />)
    const frame = document.querySelector<HTMLIFrameElement>('[data-surface="customer-login-frame"]')
    expect(frame?.getAttribute('src')).toBe('https://example.test/client/login')
  })
})
