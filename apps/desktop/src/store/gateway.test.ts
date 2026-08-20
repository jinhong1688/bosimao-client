import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { GatewayEvent } from '@hermes/shared'
import type { HermesGateway } from '@/hermes'

import {
  $employeeMode,
  $gateway,
  activateEmployeeGateway,
  activeGateway,
  closeSecondaryGateways,
  configureGatewayRegistry,
  ensureActiveGatewayOpen,
  ensureGatewayForProfile,
  isEmployeeModeActive,
  setPrimaryGateway
} from './gateway'

type ConnectionState = 'idle' | 'connecting' | 'open' | 'closed' | 'error'

interface FakeGateway {
  readonly connectionState: ConnectionState
  close: ReturnType<typeof vi.fn>
  emitEvent: (event: GatewayEvent) => void
  emitState: (state: ConnectionState) => void
  on: (type: string, handler: (event: unknown) => void) => () => void
  onEvent: (handler: (event: GatewayEvent) => void) => () => void
  onState: (handler: (state: ConnectionState) => void) => () => void
}

function fakeGateway(state: ConnectionState = 'open'): FakeGateway {
  const stateHandlers = new Set<(s: ConnectionState) => void>()
  const eventHandlers = new Set<(e: GatewayEvent) => void>()
  let current = state
  return {
    get connectionState() {
      return current
    },
    close: vi.fn(),
    emitEvent: event => {
      for (const handler of [...eventHandlers]) handler(event)
    },
    emitState: next => {
      current = next
      for (const handler of [...stateHandlers]) handler(next)
    },
    on: () => () => undefined,
    onEvent: handler => {
      eventHandlers.add(handler)
      return () => eventHandlers.delete(handler)
    },
    onState: handler => {
      stateHandlers.add(handler)
      return () => stateHandlers.delete(handler)
    }
  }
}

describe('employee gateway mode (redeemed connection code)', () => {
  let deactivate: (() => void) | null = null
  let received: Array<GatewayEvent & { profile?: string }> = []

  beforeEach(() => {
    received = []
    deactivate = null
    configureGatewayRegistry({ onEvent: event => received.push(event) })
  })

  afterEach(() => {
    deactivate?.()
    deactivate = null
    closeSecondaryGateways()
    setPrimaryGateway(null)
    $gateway.set(null)
    $employeeMode.set(false)
  })

  it('activates the employee socket as the active gateway and tags its events', () => {
    const employee = fakeGateway('open')
    deactivate = activateEmployeeGateway(employee as unknown as HermesGateway)

    expect(isEmployeeModeActive()).toBe(true)
    expect($employeeMode.get()).toBe(true)
    expect($gateway.get()).toBe(employee)
    expect(activeGateway()).toBe(employee)

    ;(employee as FakeGateway).emitEvent({ type: 'message.complete', payload: { ok: true } } as GatewayEvent)

    expect(received).toHaveLength(1)
    expect(received[0].profile).toBe('employee')
  })

  it('does not let setActive/ensureGatewayForProfile clobber the employee gateway', async () => {
    const employee = fakeGateway('open')
    deactivate = activateEmployeeGateway(employee as unknown as HermesGateway)

    // Simulate the async primary boot (adoptPrimaryProfile) and the send-path
    // profile resolution (desktopSessionCreateParams -> ensureGatewayProfile)
    // landing AFTER activation: both call ensureGatewayForProfile('default')
    // -> setActive('default'), which must NOT unseat the employee socket.
    await ensureGatewayForProfile('default')

    expect(isEmployeeModeActive()).toBe(true)
    expect($gateway.get()).toBe(employee)
    expect(activeGateway()).toBe(employee)
  })

  it('returns the open employee gateway from ensureActiveGatewayOpen while active', async () => {
    const employee = fakeGateway('open')
    deactivate = activateEmployeeGateway(employee as unknown as HermesGateway)

    await expect(ensureActiveGatewayOpen()).resolves.toBe(employee)
  })

  it('deactivate restores the previous primary gateway and stops employee events', () => {
    const primary = fakeGateway('open')
    const employee = fakeGateway('open')

    setPrimaryGateway(primary as unknown as HermesGateway, 'default')
    deactivate = activateEmployeeGateway(employee as unknown as HermesGateway)
    ;(employee as FakeGateway).emitEvent({ type: 'message.complete' } as GatewayEvent)
    expect(received).toHaveLength(1)

    deactivate()
    deactivate = null

    expect(isEmployeeModeActive()).toBe(false)
    expect($employeeMode.get()).toBe(false)
    expect($gateway.get()).toBe(primary)
    expect(activeGateway()).toBe(primary)

    ;(employee as FakeGateway).emitEvent({ type: 'message.complete' } as GatewayEvent)
    expect(received).toHaveLength(1) // no longer forwarded
  })
})
