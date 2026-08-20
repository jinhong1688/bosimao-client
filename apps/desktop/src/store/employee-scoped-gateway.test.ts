import { describe, expect, it, vi } from 'vitest'

const hermesMocks = vi.hoisted(() => {
  const connect = vi.fn(async () => undefined)

  return { connect }
})

vi.mock('@/hermes', () => ({
  HermesGateway: class {
    connect = hermesMocks.connect
  }
}))

import { buildEmployeeScopedGatewayUrl, connectEmployeeScopedGateway } from './gateway'

describe('buildEmployeeScopedGatewayUrl (Phase B)', () => {
  it('appends the ws_ticket to the employee gateway url', () => {
    expect(buildEmployeeScopedGatewayUrl('ws://127.0.0.1:9911/api/ws', 'tok-123')).toBe(
      'ws://127.0.0.1:9911/api/ws?ticket=tok-123'
    )
  })

  it('merges into an existing query string with &', () => {
    expect(buildEmployeeScopedGatewayUrl('ws://127.0.0.1:9911/api/ws?profile=worker', 'tok-123')).toBe(
      'ws://127.0.0.1:9911/api/ws?profile=worker&ticket=tok-123'
    )
  })

  it('URL-encodes the ticket value', () => {
    expect(buildEmployeeScopedGatewayUrl('ws://h/api/ws', 'a/b+c')).toBe('ws://h/api/ws?ticket=a%2Fb%2Bc')
  })

  it('keeps the base url unchanged without a ticket (default backend path preserved)', () => {
    expect(buildEmployeeScopedGatewayUrl('ws://127.0.0.1:9911/api/ws', '')).toBe('ws://127.0.0.1:9911/api/ws')
    expect(buildEmployeeScopedGatewayUrl('ws://127.0.0.1:9911/api/ws', '   ')).toBe('ws://127.0.0.1:9911/api/ws')
    expect(buildEmployeeScopedGatewayUrl('not-a-ws-url', 'tok')).toBe('not-a-ws-url')
  })
})

describe('connectEmployeeScopedGateway (Phase B)', () => {
  it('opens a HermesGateway against the ticket-scoped employee url', async () => {
    hermesMocks.connect.mockClear()

    const gateway = await connectEmployeeScopedGateway({
      gatewayUrl: 'ws://127.0.0.1:9911/api/ws',
      wsTicket: 'tok-123',
      employeeId: 'emp-a'
    })

    expect(gateway).not.toBeNull()
    expect(hermesMocks.connect).toHaveBeenCalledTimes(1)
    expect(hermesMocks.connect).toHaveBeenCalledWith('ws://127.0.0.1:9911/api/ws?ticket=tok-123')
  })
})