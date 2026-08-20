import { cleanup, fireEvent, render, waitFor } from '@testing-library/react'
import { MemoryRouter, Route, Routes, useNavigate } from 'react-router-dom'
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { ControlCenterSnapshotIdentity } from '@hermes/shared'
import { activeControlCenterEventSource, requestControlCenterSnapshotRefresh } from '@/store/gateway'

import { ControlCenterView } from './index'

vi.mock('@/store/gateway', () => ({
  activeControlCenterEventSource: vi.fn(() => null),
  requestControlCenterSnapshotRefresh: vi.fn(() => Promise.resolve({ replayed: 2 }))
}))

const MESSAGING_EVENT_TYPE = 'control-center.messaging.snapshot.v1'
const WEBHOOKS_EVENT_TYPE = 'control-center.webhooks.snapshot.v1'

/**
 * Fake desktop-owned event source. Mirrors the frozen shared contract:
 * dispose clears current handlers and lineage resets, but `on` keeps working
 * afterwards (the store caches one source per active-profile scope, so a
 * re-mount re-subscribes on the same object).
 */
function makeEventSource() {
  const subscriptions = new Set<{ type: string; handler: (event: unknown) => void }>()
  const lineageHandlers = new Set<(identity: ControlCenterSnapshotIdentity) => void>()
  let disposeCalls = 0

  return {
    get subscriptions() {
      return [...subscriptions]
    },
    get disposeCalls() {
      return disposeCalls
    },
    on(type: string, handler: (event: unknown) => void) {
      const entry = { type, handler }
      subscriptions.add(entry)
      return () => subscriptions.delete(entry)
    },
    onLineageReset(handler: (identity: ControlCenterSnapshotIdentity) => void) {
      lineageHandlers.add(handler)
      return () => { lineageHandlers.delete(handler); return undefined }
    },
    dispose() {
      disposeCalls += 1
      subscriptions.clear()
      lineageHandlers.clear()
    },
    emit(type: string, event: unknown) {
      for (const entry of [...subscriptions]) {
        if (entry.type === type) entry.handler(event)
      }
    }
  }
}

function messagingEvent({
  connection_id = 'connection-1',
  profile_id = 'profile-1',
  sequence = 1,
  type = MESSAGING_EVENT_TYPE,
  payload = {
    platforms: [
      {
        display_name: 'Telegram',
        enabled: true,
        last_event_at: '2026-08-01T00:00:00Z',
        pending_count: 0,
        platform_id: 'telegram',
        session_count: 2,
        status: 'connected'
      }
    ]
  },
  ...overrides
}: Record<string, unknown> = {}) {
  return {
    connection_id,
    profile_id,
    protocol_version: 1,
    sequence,
    type,
    payload,
    ...overrides
  }
}

function webhooksEvent({
  connection_id = 'connection-1',
  profile_id = 'profile-1',
  sequence = 1,
  type = WEBHOOKS_EVENT_TYPE,
  payload = {
    webhooks: [
      {
        delivery_count: 1,
        display_name: 'Deploy events',
        enabled: true,
        failure_count: 0,
        last_delivery_at: '2026-08-01T00:01:00Z',
        status: 'connected',
        webhook_id: 'webhook-1'
      }
    ]
  },
  ...overrides
}: Record<string, unknown> = {}) {
  return {
    connection_id,
    profile_id,
    protocol_version: 1,
    sequence,
    type,
    payload,
    ...overrides
  }
}

function RouteHarness() {
  const navigate = useNavigate()
  return (
    <div>
      <button onClick={() => navigate('/admin/webhooks')} type="button">
        to-webhooks
      </button>
      <button onClick={() => navigate('/chat')} type="button">
        to-chat
      </button>
      <Routes>
        <Route element={<ControlCenterView />} path="/admin/messaging" />
        <Route element={<ControlCenterView />} path="/admin/webhooks" />
        <Route element={<div data-testid="chat-page">chat</div>} path="/chat" />
      </Routes>
    </div>
  )
}

afterEach(() => {
  cleanup()
  vi.mocked(activeControlCenterEventSource).mockReset()
  vi.mocked(activeControlCenterEventSource).mockReturnValue(null)
  vi.mocked(requestControlCenterSnapshotRefresh).mockReset()
})

describe('ControlCenterView desktop host surface', () => {
  it('mounts /admin/messaging on the desktop-owned source and renders snapshot events', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    expect(root?.dataset.surface).toBe('control-center-messaging')
    expect(root?.dataset.viewState).toBe('loading')
    expect(source.subscriptions.map(item => item.type)).toEqual([MESSAGING_EVENT_TYPE])

    source.emit(MESSAGING_EVENT_TYPE, messagingEvent())

    expect(root?.dataset.viewState).toBe('list')
    expect(root?.textContent ?? '').toContain('Telegram')
  })

  it('mounts /admin/webhooks on the desktop-owned source and renders snapshot events', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/webhooks']}>
        <RouteHarness />
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    expect(root?.dataset.surface).toBe('control-center-webhooks')
    expect(root?.dataset.viewState).toBe('loading')

    source.emit(WEBHOOKS_EVENT_TYPE, webhooksEvent())

    expect(root?.dataset.viewState).toBe('list')
    expect(root?.textContent ?? '').toContain('Deploy events')
  })

  it('requests a snapshot refresh when mounting a snapshot route after the socket opened (P1-1)', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)
    vi.mocked(requestControlCenterSnapshotRefresh).mockClear()

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    // Mounting /admin/messaging after the socket opened missed the
    // connection-time emission: the host must ask the backend to replay the
    // current snapshot frames so the view leaves loading (connect-then-
    // navigate scenario).
    expect(requestControlCenterSnapshotRefresh).toHaveBeenCalledTimes(1)
    expect(container.querySelector('#control-center-root')).not.toBeNull()
  })

  it('requests a snapshot refresh on the webhooks snapshot route as well (P1-1)', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)
    vi.mocked(requestControlCenterSnapshotRefresh).mockClear()

    render(
      <MemoryRouter initialEntries={['/admin/webhooks']}>
        <RouteHarness />
      </MemoryRouter>
    )

    expect(requestControlCenterSnapshotRefresh).toHaveBeenCalledTimes(1)
  })

  it('does not request a snapshot refresh for non-snapshot routes (P1-1)', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)
    vi.mocked(requestControlCenterSnapshotRefresh).mockClear()

    render(
      <MemoryRouter initialEntries={['/admin/employees']}>
        <Routes>
          <Route element={<ControlCenterView />} path="/admin/employees" />
        </Routes>
      </MemoryRouter>
    )

    expect(requestControlCenterSnapshotRefresh).not.toHaveBeenCalled()
  })

  it('rejects wrong profile, stale sequence, and sensitive fields without changing the rendered view', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    source.emit(MESSAGING_EVENT_TYPE, messagingEvent())
    expect(root?.dataset.viewState).toBe('list')
    const before = root?.textContent ?? ''

    source.emit(MESSAGING_EVENT_TYPE, messagingEvent({ profile_id: 'profile-2', sequence: 2 }))
    source.emit(MESSAGING_EVENT_TYPE, messagingEvent({ connection_id: 'connection-2', sequence: 2 }))
    source.emit(MESSAGING_EVENT_TYPE, messagingEvent({ sequence: 1 }))
    source.emit(MESSAGING_EVENT_TYPE, messagingEvent({
      sequence: 2,
      payload: { platforms: [{ platform_id: 'telegram', credential: 'secret' }] }
    }))

    expect(root?.dataset.viewState).toBe('list')
    expect(root?.textContent ?? '').toBe(before)
  })

  it('disposes the previous source on route switch and subscribes the next route', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    let root = container.querySelector<HTMLElement>('#control-center-root')
    source.emit(MESSAGING_EVENT_TYPE, messagingEvent())
    expect(root?.dataset.viewState).toBe('list')
    expect(source.disposeCalls).toBe(0)

    fireEvent.click(container.querySelector<HTMLButtonElement>('button[type="button"]')!)

    root = container.querySelector<HTMLElement>('#control-center-root')
    expect(source.disposeCalls).toBe(1)
    expect(source.subscriptions.map(item => item.type)).toEqual([WEBHOOKS_EVENT_TYPE])
    expect(root?.dataset.surface).toBe('control-center-webhooks')
    expect(root?.dataset.viewState).toBe('loading')

    source.emit(WEBHOOKS_EVENT_TYPE, webhooksEvent())
    expect(root?.dataset.viewState).toBe('list')
    expect(root?.textContent ?? '').toContain('Deploy events')
  })

  it('disposes the source on unmount and stops updating', () => {
    const source = makeEventSource()
    vi.mocked(activeControlCenterEventSource).mockReturnValue(source)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()

    fireEvent.click(container.querySelectorAll<HTMLButtonElement>('button[type="button"]')[1]!)

    expect(source.disposeCalls).toBe(1)
    expect(source.subscriptions.length).toBe(0)
    expect(container.querySelector('#control-center-root')).toBeNull()
    expect(container.querySelector('[data-testid="chat-page"]')).not.toBeNull()

    source.emit(MESSAGING_EVENT_TYPE, messagingEvent({ sequence: 2 }))
    expect(container.querySelector('#control-center-root')).toBeNull()
  })

  it('keeps the degraded loading view when no desktop source is available', () => {
    vi.mocked(activeControlCenterEventSource).mockReturnValue(null)

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/messaging']}>
        <RouteHarness />
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    expect(root?.dataset.surface).toBe('control-center-messaging')
    expect(root?.dataset.viewState).toBe('loading')
    expect(root?.textContent ?? '').not.toContain('error')
  })
})

describe('ControlCenterView employee host wiring (B1)', () => {
  it('mounts the employee manager at /admin/employees with the injected gateway service', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'bosimao.employee.create') {
        return { employee_id: 'emp-1', profile: 'bosimao-emp-1', name: params.name ?? 'Unnamed', state: 'running', port: 4100, created_at: 1 }
      }
      if (method === 'bosimao.connectionCode.issue') {
        return { code: 'BSC-1', employee_id: 'emp-1', expires_at: 1754010300, scopes: ['gateway'] }
      }
      return { revoked: true }
    })

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/employees']}>
        <Routes>
          <Route element={<ControlCenterView requestGateway={requestGateway} />} path="/admin/employees" />
        </Routes>
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    expect(root?.dataset.surface).toBe('control-center-employees')

    const form = root?.querySelector<HTMLFormElement>('form[data-employee-create]')
    expect(form).not.toBeNull()
    const nameInput = form?.querySelector<HTMLInputElement>('input[name="name"]')
    fireEvent.change(nameInput!, { target: { value: 'Alice' } })
    fireEvent.submit(form!)

    await waitFor(() => expect(root?.querySelector('li[data-employee-id="emp-1"]')).not.toBeNull())
    expect(requestGateway).toHaveBeenCalledWith('bosimao.employee.create', { name: 'Alice' })

    const issue = root?.querySelector<HTMLButtonElement>('button[data-action="issue"]')
    fireEvent.click(issue!)
    await waitFor(() => expect(root?.querySelector('input[data-code-value]')).not.toBeNull())
    expect((root?.querySelector<HTMLInputElement>('input[data-code-value]'))?.value).toBe('BSC-1')
  })
})

describe('ControlCenterView Phase C host wiring (G2)', () => {
  it('mounts the customers page at /admin/customers with the injected gateway service', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>) => {
      if (method === 'bosimao.customer.list') {
        return { customers: [{ id: 'c1', name: 'Acme', phone: '138', created_at: 1 }] }
      }
      if (method === 'bosimao.customer.create') {
        return { id: 'c2', name: params.name, phone: params.phone, created_at: 2 }
      }
      return {}
    })

    const { container } = render(
      <MemoryRouter initialEntries={['/admin/customers']}>
        <Routes>
          <Route element={<ControlCenterView requestGateway={requestGateway} />} path="/admin/customers" />
        </Routes>
      </MemoryRouter>
    )

    const root = container.querySelector<HTMLElement>('#control-center-root')
    expect(root).not.toBeNull()
    expect(root?.dataset.surface).toBe('control-center-customers')

    const form = root?.querySelector<HTMLFormElement>('form[data-customer-create]')
    expect(form).not.toBeNull()
    fireEvent.change(form!.querySelector('input[name="name"]')!, { target: { value: 'Beta' } })
    fireEvent.change(form!.querySelector('input[name="phone"]')!, { target: { value: '139' } })
    fireEvent.change(form!.querySelector('input[name="password"]')!, { target: { value: 'pw' } })
    fireEvent.submit(form!)

    await waitFor(() => expect(root?.querySelector('[data-customer-id="c2"]')).not.toBeNull())
    expect(requestGateway).toHaveBeenCalledWith('bosimao.customer.create', { name: 'Beta', phone: '139', password: 'pw' })
  })
})