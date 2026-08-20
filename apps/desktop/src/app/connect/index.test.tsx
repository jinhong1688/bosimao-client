import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { CustomerSession } from '@/app/customer/customer-session'
import type { ConnectionSession } from '@/store/connection-session'

import type { ConnectionCodeClient, ConnectionCodeRedeemOutcome } from './connection-code-client'
import { classifyRedeemError, createConnectionCodeClient, normalizeRedeemResult, toConnectionSession } from './connection-code-client'
import { ConnectView } from './index'

const session: ConnectionSession = {
  token: 'token-1',
  employeeId: 'employee-1',
  scopes: ['chat', 'artifacts'],
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  connectedAt: new Date().toISOString()
}

function fakeClient(outcomes: ConnectionCodeRedeemOutcome[]) {
  const redeem = vi.fn(async (_input: { code: string }): Promise<ConnectionCodeRedeemOutcome> => {
    const outcome = outcomes.shift()
    return outcome ?? { ok: false, error: { kind: 'unknown', message: 'unexpected' } }
  })
  const client: ConnectionCodeClient = { redeem }
  return { client, redeem }
}

function renderView(client: ConnectionCodeClient, props: Partial<Parameters<typeof ConnectView>[0]> = {}) {
  const onConnected = vi.fn()
  const onDisconnected = vi.fn()
  const view = render(
    <ConnectView client={client} onConnected={onConnected} onDisconnected={onDisconnected} session={null} {...props} />
  )
  return { onConnected, onDisconnected, view }
}

const enterCodeAndSubmit = async (code: string) => {
  fireEvent.change(screen.getByLabelText('连接码'), { target: { value: code } })
  fireEvent.click(screen.getByRole('button', { name: '连接' }))
}

afterEach(cleanup)

describe('ConnectView (A2)', () => {
  it('redeems an entered code and enters the connected state', async () => {
    const { client, redeem } = fakeClient([{ ok: true, session }])
    const { onConnected, view } = renderView(client)

    await enterCodeAndSubmit('CODE-1234')

    await waitFor(() => expect(redeem).toHaveBeenCalledWith({ code: 'CODE-1234' }))
    await waitFor(() => expect(onConnected).toHaveBeenCalledWith(session))

    view.rerender(<ConnectView client={client} onConnected={onConnected} onDisconnected={vi.fn()} session={session} />)
    expect(screen.getByTestId('connect-employee').textContent).toContain('employee-1')
    expect(screen.getByTestId('connect-scopes').textContent).toContain('chat, artifacts')
  })

  it('shows a wrong-code error state without connecting', async () => {
    const { client } = fakeClient([{ ok: false, error: { kind: 'invalid_code', message: '该连接码无效。' } }])
    const { onConnected } = renderView(client)

    await enterCodeAndSubmit('WRONG')

    await waitFor(() => expect(screen.getByTestId('connect-error').dataset.errorKind).toBe('invalid_code'))
    expect(screen.getByTestId('connect-error').textContent).toContain('无效')
    expect(onConnected).not.toHaveBeenCalled()
  })

  it('shows an expired-code prompt', async () => {
    const { client } = fakeClient([
      { ok: false, error: { kind: 'expired_code', message: '该连接码已过期，请联系中控获取新的连接码。' } }
    ])
    renderView(client)

    await enterCodeAndSubmit('OLD-CODE')

    await waitFor(() => expect(screen.getByTestId('connect-error').dataset.errorKind).toBe('expired_code'))
    expect(screen.getByTestId('connect-error').textContent).toContain('过期')
  })

  it('rejects a revoked code', async () => {
    const { client } = fakeClient([
      { ok: false, error: { kind: 'revoked_code', message: '该连接码已被撤销，无法继续使用。' } }
    ])
    renderView(client)

    await enterCodeAndSubmit('REVOKED')

    await waitFor(() => expect(screen.getByTestId('connect-error').dataset.errorKind).toBe('revoked_code'))
    expect(screen.getByTestId('connect-error').textContent).toContain('撤销')
  })

  it('renders a persisted session without the form and disconnects on demand', () => {
    const { client } = fakeClient([])
    const { onDisconnected } = renderView(client, { session })

    expect(screen.queryByLabelText('连接码')).toBeNull()
    expect(screen.getByTestId('connect-employee').textContent).toContain('employee-1')

    fireEvent.click(screen.getByRole('button', { name: '断开连接' }))
    expect(onDisconnected).toHaveBeenCalled()
  })

  it('renders an expired state when the persisted session is past its expiry', () => {
    const { client } = fakeClient([])
    const { onDisconnected } = renderView(client, {
      session: { ...session, expiresAt: new Date(Date.now() - 1000).toISOString() }
    })

    expect(screen.getByTestId('connect-expired').textContent).toContain('过期')
    fireEvent.click(screen.getByRole('button', { name: '断开连接' }))
    expect(onDisconnected).toHaveBeenCalled()
  })

  it('disables submit while the code is empty', () => {
    const { client } = fakeClient([])
    renderView(client)

    const submit = screen.getByRole('button', { name: '连接' }) as HTMLButtonElement
    expect(submit.disabled).toBe(true)

    fireEvent.change(screen.getByLabelText('连接码'), { target: { value: 'A-1' } })
    expect((screen.getByRole('button', { name: '连接' }) as HTMLButtonElement).disabled).toBe(false)
  })
})

describe('connection-code client adapter (A2, A1 contract)', () => {
  it('maps redeem failures to distinct UI kinds', () => {
    expect(classifyRedeemError({ code: 'CODE_EXPIRED' }).kind).toBe('expired_code')
    expect(classifyRedeemError({ code: 'invalid_code' }).kind).toBe('invalid_code')
    expect(classifyRedeemError({ code: 'REVOKED_CODE' }).kind).toBe('revoked_code')
    expect(classifyRedeemError({ message: 'CodeExpired: expired code: abcdef12...' }).kind).toBe('expired_code')
    expect(classifyRedeemError({ message: 'UnknownCode: unknown code: abcdef12...' }).kind).toBe('invalid_code')
    expect(classifyRedeemError({ message: 'EmployeeUnavailable: employee is not connectable' }).kind).toBe('invalid_code')
    expect(classifyRedeemError(new TypeError('fetch failed')).kind).toBe('network')
    expect(classifyRedeemError({ code: 'UNEXPECTED' }).kind).toBe('unknown')
  })

  it('normalizes the A1 payload into the persisted session shape', () => {
    const result = {
      session_token: 't1',
      ws_ticket: 'w1',
      employee_id: 'e1',
      profile: 'bosimao-emp-1',
      scopes: ['chat'],
      expires_at: 1754010300
    }
    const sessionLike = toConnectionSession(normalizeRedeemResult(result), new Date('2026-08-01T00:00:00Z'))
    expect(sessionLike).toMatchObject({ token: 't1', employeeId: 'e1', scopes: ['chat'] })
    expect(sessionLike.expiresAt).toBe(new Date(1754010300 * 1000).toISOString())
    expect(sessionLike.connectedAt).toBe('2026-08-01T00:00:00.000Z')
  })

  it('drives the A1 JSON-RPC method through the injected gateway call', async () => {
    const requestGateway = vi.fn(async () => ({
      session_token: 't1',
      ws_ticket: 'w1',
      employee_id: 'e1',
      profile: 'bosimao-emp-1',
      scopes: ['chat'],
      expires_at: 1754010300
    }))
    const client = createConnectionCodeClient(requestGateway)

    const outcome = await client.redeem({ code: 'CODE-X' })

    expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.redeem', {
      code: 'CODE-X',
      customer_session_token: null
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) expect(outcome.session.employeeId).toBe('e1')
  })

  it('turns an A1 gateway rejection into a classified error outcome', async () => {
    const requestGateway = vi.fn(async () => {
      throw { code: -32000, message: 'UnknownCode: unknown code: abcdef12...' }
    })
    const client = createConnectionCodeClient(requestGateway)

    const outcome = await client.redeem({ code: 'USED' })

    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.kind).toBe('invalid_code')
  })
})

describe('connection-code client customer identity binding (contract §5.2)', () => {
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

  it('registers the login session and sends the server-issued token on redeem', async () => {
    const requestGateway = vi.fn(async (method: string) => {
      if (method === 'bosimao.customerSession.register') return { customer_session_token: 'tok-1', tenant_id: 't1', customer_user_id: 'u1' }
      return {
        session_token: 't1',
        ws_ticket: 'w1',
        employee_id: 'e1',
        profile: 'bosimao-emp-1',
        scopes: ['chat'],
        expires_at: 1754010300,
        tenant_id: 't1',
        customer_user_id: 'u1'
      }
    })
    const client = createConnectionCodeClient(requestGateway, () => validCustomerSession)

    const outcome = await client.redeem({ code: 'CODE-X' })

    expect(requestGateway).toHaveBeenCalledWith('bosimao.customerSession.register', {
      session_id: 'srv-session-1',
      tenant_id: 't1',
      instance_id: 'i1',
      customer_user_id: 'u1'
    })
    expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.redeem', {
      code: 'CODE-X',
      customer_session_token: 'tok-1'
    })
    expect(outcome.ok).toBe(true)
    if (outcome.ok) {
      expect(outcome.session.tenantId).toBe('t1')
      expect(outcome.session.customerUserId).toBe('u1')
    }
  })

  it('redeems without a token when no customer session exists and maps identity_required', async () => {
    const requestGateway = vi.fn(async () => {
      throw { code: -32000, message: 'CustomerIdentityRequired: redeem requires a customer session token' }
    })
    const client = createConnectionCodeClient(requestGateway, () => null)

    const outcome = await client.redeem({ code: 'CODE-X' })

    expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.redeem', {
      code: 'CODE-X',
      customer_session_token: null
    })
    expect(outcome.ok).toBe(false)
    if (!outcome.ok) expect(outcome.error.kind).toBe('identity_required')
  })

  it('classifies forged / expired / mismatched identity rejections', () => {
    expect(classifyRedeemError({ message: 'CustomerIdentityInvalid: unknown customer session token' }).kind).toBe('identity_invalid')
    expect(classifyRedeemError({ message: 'CustomerIdentityExpired: customer session token expired' }).kind).toBe('identity_expired')
    expect(classifyRedeemError({ message: 'CustomerIdentityMismatch: customer identity does not match the code tenant' }).kind).toBe('identity_mismatch')
  })

  it('normalizes tenant_id/customer_user_id from the redeem payload', () => {
    const result = {
      session_token: 't1',
      ws_ticket: 'w1',
      employee_id: 'e1',
      profile: 'bosimao-emp-1',
      scopes: ['chat'],
      expires_at: 1754010300,
      tenant_id: 't1',
      customer_user_id: 'u1'
    }
    const sessionLike = toConnectionSession(normalizeRedeemResult(result), new Date('2026-08-01T00:00:00Z'))
    expect(sessionLike.tenantId).toBe('t1')
    expect(sessionLike.customerUserId).toBe('u1')
  })
})

describe('ConnectView brand logo', () => {
  it('shows the Bosimao logo on the connect form', () => {
    const { client } = fakeClient([])
    renderView(client)

    expect(screen.getByAltText('波斯猫')).toBeDefined()
  })
})
