import { describe, expect, it, vi } from 'vitest'

import {
  activeControlCenterEventSource,
  activeGateway,
  closeSecondaryGateways,
  ensureGatewayForProfile,
  requestControlCenterSnapshotRefresh,
  setPrimaryGateway
} from './gateway'

// Fake client injection: the runtime bridge opens real sockets through HermesGateway.connect,
// which must not be exercised in a unit test (it would resolve ws://secondary.test over DNS).
vi.mock('@/hermes', () => {
  class FakeHermesGateway {
    connectionState: string = 'closed'
    onEvent() {
      return () => undefined
    }
    onState() {
      return () => undefined
    }
    async connect() {
      this.connectionState = 'open'
    }
    close() {
      this.connectionState = 'closed'
    }
  }

  return { HermesGateway: FakeHermesGateway }
})

describe('requestControlCenterSnapshotRefresh', () => {
  it('requests control-center.snapshot.refresh from the open active gateway (P1-1)', async () => {
    const requests: Array<[string, Record<string, unknown>]> = []
    const gateway = {
      connectionState: 'open',
      on() {
        return () => undefined
      },
      onState() {
        return () => undefined
      },
      request(method: string, params: Record<string, unknown>) {
        requests.push([method, params])
        return Promise.resolve({ replayed: 2 })
      }
    } as never

    setPrimaryGateway(gateway)
    const result = await requestControlCenterSnapshotRefresh()

    expect(requests).toEqual([['control-center.snapshot.refresh', {}]])
    expect(result).toEqual({ replayed: 2 })
    setPrimaryGateway(null)
  })

  it('returns null without requesting when the active gateway is not open (P1-1)', () => {
    const requests: string[] = []
    const gateway = {
      connectionState: 'closed',
      on() {
        return () => undefined
      },
      onState() {
        return () => undefined
      },
      request(method: string) {
        requests.push(method)
        return Promise.resolve({})
      }
    } as never

    setPrimaryGateway(gateway)
    expect(requestControlCenterSnapshotRefresh()).toBeNull()
    expect(requests).toEqual([])
    setPrimaryGateway(null)
  })

  it('returns null without requesting when no active gateway exists (P1-1)', () => {
    setPrimaryGateway(null)
    expect(requestControlCenterSnapshotRefresh()).toBeNull()
  })
})

describe('activeControlCenterEventSource', () => {
  it('adapts the active JsonRpcGatewayClient event stream and keeps disposer ownership', () => {
    const listeners = new Map<string, (event: unknown) => void>()

    const gateway = {
      on(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler)

        return () => listeners.delete(type)
      }
    } as never

    const received: unknown[] = []

    setPrimaryGateway(gateway)
    const source = activeControlCenterEventSource()
    const dispose = source?.on('control-center.messaging.snapshot.v1', event => received.push(event))

    const snapshotEvent = {
      profile_id: 'default',
      connection_id: 'connection-a',
      protocol_version: 1,
      sequence: 1,
      type: 'control-center.messaging.snapshot.v1'
    }

    listeners.get('control-center.messaging.snapshot.v1')?.(snapshotEvent)
    expect(received).toEqual([snapshotEvent])

    dispose?.()
    expect(listeners.has('control-center.messaging.snapshot.v1')).toBe(false)
    setPrimaryGateway(null)
    expect(activeGateway()).toBeNull()
  })

  it('exposes lineage reset and disposal on the active gateway source', () => {
    const listeners = new Map<string, (event: unknown) => void>()
    const stateListeners = new Set<(state: string) => void>()

    const gateway = {
      on(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler)

        return () => listeners.delete(type)
      },
      onState(handler: (state: string) => void) {
        stateListeners.add(handler)

        return () => stateListeners.delete(handler)
      }
    } as never

    setPrimaryGateway(gateway)
    const source = activeControlCenterEventSource()
    const resets: unknown[] = []
    source?.onLineageReset(identity => resets.push(identity))
    source?.on('control-center.messaging.snapshot.v1', () => undefined)
    listeners.get('control-center.messaging.snapshot.v1')?.({
      profile_id: 'default',
      connection_id: 'connection-a',
      protocol_version: 1,
      sequence: 1,
      type: 'control-center.messaging.snapshot.v1'
    })
    stateListeners.forEach(listener => listener('closed'))
    listeners.get('control-center.messaging.snapshot.v1')?.({
      profile_id: 'default',
      connection_id: 'connection-b',
      protocol_version: 1,
      sequence: 1,
      type: 'control-center.messaging.snapshot.v1'
    })

    expect(resets).toEqual([{ profileId: 'default', connectionId: 'connection-b' }])
    source?.dispose()
    expect(listeners.size).toBe(0)
    expect(stateListeners.size).toBe(0)
    setPrimaryGateway(null)
  })

  it('selects the active secondary source and rejects the primary profile scope', async () => {
    const primaryListeners = new Map<string, (event: unknown) => void>()
    const secondaryListeners = new Map<string, (event: unknown) => void>()

    const primary = {
      on(type: string, handler: (event: unknown) => void) {
        primaryListeners.set(type, handler)

        return () => primaryListeners.delete(type)
      },
      onState() {
        return () => undefined
      }
    } as never

    const secondary = {
      on(type: string, handler: (event: unknown) => void) {
        secondaryListeners.set(type, handler)

        return () => secondaryListeners.delete(type)
      },
      onState() {
        return () => undefined
      },
      connectionState: 'open'
    } as never

    setPrimaryGateway(primary, 'profile-a')
    ;(window as { hermesDesktop?: unknown }).hermesDesktop = {
      getConnection: vi.fn(async () => ({ wsUrl: 'ws://secondary.test', profile: 'profile-b' })),
      getGatewayWsUrl: vi.fn(async () => 'ws://secondary.test'),
      touchBackend: vi.fn(async () => undefined)
    }
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as never)
    await ensureGatewayForProfile('profile-b')

    const secondarySource = activeControlCenterEventSource({ profileId: 'profile-b' })
    expect(secondarySource).not.toBeNull()
    expect(activeControlCenterEventSource({ profileId: 'profile-a' })).toBeNull()
    expect(primaryListeners.size).toBe(0)
    secondarySource?.dispose()
    vi.restoreAllMocks()
    setPrimaryGateway(null)
  })

  it('fails closed when the active secondary entry is unavailable instead of falling back to primary', async () => {
    const primary = {
      on() {
        return () => undefined
      },
      onState() {
        return () => undefined
      }
    } as never

    setPrimaryGateway(primary, 'profile-a')
    ;(window as { hermesDesktop?: unknown }).hermesDesktop = {
      getConnection: vi.fn(async () => ({ wsUrl: 'ws://secondary.test', profile: 'profile-b' })),
      getGatewayWsUrl: vi.fn(async () => 'ws://secondary.test'),
      touchBackend: vi.fn(async () => undefined)
    }
    vi.spyOn(globalThis, 'setTimeout').mockImplementation(() => 0 as never)
    await ensureGatewayForProfile('profile-b')

    closeSecondaryGateways()

    expect(activeControlCenterEventSource()).toBeNull()
    vi.restoreAllMocks()
    setPrimaryGateway(null)
  })
})

  it('rebuilds the event source after dispose so onState observers recover', async () => {
    const listeners = new Map<string, (event: unknown) => void>()
    const stateListeners = new Set<(state: string) => void>()

    const gateway = {
      on(type: string, handler: (event: unknown) => void) {
        listeners.set(type, handler)

        return () => listeners.delete(type)
      },
      onState(handler: (state: string) => void) {
        stateListeners.add(handler)

        return () => stateListeners.delete(handler)
      }
    } as never

    // The gateway store is a module-level singleton shared across tests; a prior
    // secondary-selection test may leave activeKey on a closed secondary. Reset to
    // the primary profile so this test exercises the primary path deterministically.
    await ensureGatewayForProfile('default')
    setPrimaryGateway(gateway)
    const first = activeControlCenterEventSource()
    expect(first).not.toBeNull()
    expect(stateListeners.size).toBe(1)

    // Host unmount / route change disposes the source; the store must NOT hand
    // the destroyed object out again from its scope cache (P1-2).
    first?.dispose()
    expect(stateListeners.size).toBe(0)

    const second = activeControlCenterEventSource()
    expect(second).not.toBeNull()
    expect(second).not.toBe(first)
    // The rebuilt source re-registers the onState observer (the gateway-ready /
    // profile-switch recovery path).
    expect(stateListeners.size).toBe(1)

    // The rebuilt source is live: subscriptions register and events flow.
    const received: unknown[] = []
    second?.on('control-center.messaging.snapshot.v1', event => received.push(event))

    const snapshotEvent = {
      profile_id: 'default',
      connection_id: 'connection-a',
      protocol_version: 1,
      sequence: 1,
      type: 'control-center.messaging.snapshot.v1'
    }

    listeners.get('control-center.messaging.snapshot.v1')?.(snapshotEvent)
    expect(received).toEqual([snapshotEvent])

    second?.dispose()
    setPrimaryGateway(null)
  })