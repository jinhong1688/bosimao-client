import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes } from 'react-router-dom'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { CustomerSession } from '@/app/customer/customer-session'
import { clearConnectionSession, setConnectionSession, type ConnectionSession } from '@/store/connection-session'
import { $customerSession } from '@/store/customer-auth'

import { ConnectGate } from './connect-gate'

const gatewayMocks = vi.hoisted(() => {
  const close = vi.fn(() => undefined)
  const connectEmployeeScopedGateway = vi.fn(async () => ({ close }))
  const activateEmployeeGateway = vi.fn(() => () => undefined)
  return { activateEmployeeGateway, close, connectEmployeeScopedGateway }
})

vi.mock('@/store/gateway', () => ({
  activateEmployeeGateway: gatewayMocks.activateEmployeeGateway,
  connectEmployeeScopedGateway: gatewayMocks.connectEmployeeScopedGateway
}))

function fakeRequestGateway(result: unknown) {
  return vi.fn(async (_method: string, _params: Record<string, unknown>) => result)
}

function harness(requestGateway: ReturnType<typeof fakeRequestGateway>) {
  return render(
    <MemoryRouter initialEntries={['/connect']}>
      <Routes>
        <Route element={<div data-testid="chat-page">chat</div>} path="/" />
        <Route element={<ConnectGate requestGateway={requestGateway} />} path="/connect" />
      </Routes>
    </MemoryRouter>
  )
}

const connectedSession: ConnectionSession = {
  token: 't1',
  employeeId: 'e1',
  scopes: ['chat'],
  expiresAt: new Date(Date.now() + 3600_000).toISOString(),
  connectedAt: new Date().toISOString(),
  wsTicket: 'ticket-1',
  gatewayUrl: 'ws://127.0.0.1:9911/api/ws'
}

const A1_SESSION = {
  session_token: 't1',
  ws_ticket: 'ticket-1',
  gateway_url: 'ws://127.0.0.1:9911/api/ws',
  employee_id: 'e1',
  profile: 'bosimao-emp-1',
  scopes: ['chat'],
  expires_at: Math.floor(Date.now() / 1000) + 3600
}

/** 第1层登录会话（ConnectResponse 形状），桌面登录门禁从共享 sessionStorage 读取。 */
const validCustomerSession: CustomerSession = {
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

describe('ConnectGate (/connect route gate, B1 + B6b)', () => {
  beforeEach(() => {
    window.localStorage.clear()
    clearConnectionSession()
    $customerSession.set(null)
    vi.clearAllMocks()
    gatewayMocks.connectEmployeeScopedGateway.mockImplementation(async () => ({ close: gatewayMocks.close }))
  })

  afterEach(() => {
    cleanup()
    clearConnectionSession()
    $customerSession.set(null)
  })

  it('renders the connect form when no session exists', () => {
    harness(fakeRequestGateway(A1_SESSION))

    expect(screen.getByLabelText('连接码')).not.toBeNull()
    expect(screen.queryByTestId('chat-page')).toBeNull()
  })

  it('redeems a code, connects the employee gateway with the ticket, and enters the chat desktop', async () => {
    const requestGateway = fakeRequestGateway(A1_SESSION)
    harness(requestGateway)

    fireEvent.change(screen.getByLabelText('连接码'), { target: { value: 'BSC-1' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))

    await waitFor(() =>
      expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.redeem', { code: 'BSC-1', customer_session_token: null })
    )
    await waitFor(() =>
      expect(gatewayMocks.connectEmployeeScopedGateway).toHaveBeenCalledWith({
        gatewayUrl: 'ws://127.0.0.1:9911/api/ws',
        wsTicket: 'ticket-1',
        employeeId: 'e1'
      })
    )
    await waitFor(() => expect(screen.getByTestId('chat-page')).not.toBeNull())
    expect(screen.queryByLabelText('连接码')).toBeNull()
  })

  it('registers the login session and redeems with the server-issued token', async () => {
    $customerSession.set(validCustomerSession)
    const requestGateway = vi.fn(async (method: string, _params: Record<string, unknown>) => {
      if (method === 'bosimao.customerSession.register') return { customer_session_token: 'ctok-1' }
      return A1_SESSION
    })
    harness(requestGateway)

    fireEvent.change(screen.getByLabelText('连接码'), { target: { value: 'BSC-1' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))

    await waitFor(() =>
      expect(requestGateway).toHaveBeenCalledWith('bosimao.customerSession.register', {
        session_id: 'srv-session-1',
        tenant_id: 't1',
        instance_id: 'i1',
        customer_user_id: 'u1'
      })
    )
    await waitFor(() =>
      expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.redeem', {
        code: 'BSC-1',
        customer_session_token: 'ctok-1'
      })
    )
    await waitFor(() => expect(screen.getByTestId('chat-page')).not.toBeNull())
  })

  it('shows an error state when the employee gateway connection fails', async () => {
    gatewayMocks.connectEmployeeScopedGateway.mockRejectedValueOnce(new Error('connection refused'))
    const requestGateway = fakeRequestGateway(A1_SESSION)
    harness(requestGateway)

    fireEvent.change(screen.getByLabelText('连接码'), { target: { value: 'BSC-1' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))

    await waitFor(() => expect(screen.getByTestId('connect-gate-error')).not.toBeNull())
    expect(screen.getByTestId('connect-gate-error').textContent).toContain('无法连接')
    expect(screen.queryByTestId('chat-page')).toBeNull()
  })

  it('shows an honest error when the session lacks a ticket or gateway URL', async () => {
    setConnectionSession({ ...connectedSession, wsTicket: undefined, gatewayUrl: undefined })
    harness(fakeRequestGateway(A1_SESSION))

    await waitFor(() => expect(screen.getByTestId('connect-gate-error')).not.toBeNull())
    expect(screen.getByTestId('connect-gate-error').textContent).toContain('不可用')
    expect(screen.queryByTestId('chat-page')).toBeNull()
  })

  it('reconnects a restored session and enters the chat desktop', async () => {
    setConnectionSession(connectedSession)
    harness(fakeRequestGateway(A1_SESSION))

    await waitFor(() =>
      expect(gatewayMocks.connectEmployeeScopedGateway).toHaveBeenCalledWith({
        gatewayUrl: 'ws://127.0.0.1:9911/api/ws',
        wsTicket: 'ticket-1',
        employeeId: 'e1'
      })
    )
    await waitFor(() => expect(screen.getByTestId('chat-page')).not.toBeNull())
  })

  it('disconnects by closing the employee gateway, clearing the session, and returning to the form', async () => {
    gatewayMocks.connectEmployeeScopedGateway.mockRejectedValueOnce(new Error('boom'))
    const requestGateway = fakeRequestGateway(A1_SESSION)
    harness(requestGateway)

    fireEvent.change(screen.getByLabelText('连接码'), { target: { value: 'BSC-1' } })
    fireEvent.click(screen.getByRole('button', { name: '连接' }))

    await waitFor(() => expect(screen.getByTestId('connect-gate-error')).not.toBeNull())
    fireEvent.click(screen.getByRole('button', { name: '断开连接' }))

    expect(screen.getByLabelText('连接码')).not.toBeNull()
  })
})
