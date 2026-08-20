import assert from 'node:assert/strict'
import test from 'node:test'

const moduleUrl = new URL('./control-center-event-source.ts', import.meta.url)

async function loadModule() {
  try {
    return await import(moduleUrl.href)
  } catch {
    return {}
  }
}

test('adapts JsonRpcGatewayClient event subscriptions and disposes both snapshot listeners', async () => {
  const { createControlCenterEventSource } = await loadModule()
  assert.equal(typeof createControlCenterEventSource, 'function')

  const listeners = new Map()
  const client = {
    on(type, handler) {
      listeners.set(type, handler)
      return () => listeners.delete(type)
    }
  }

  const source = createControlCenterEventSource(client)
  const received = []
  const dispose = source.on('control-center.messaging.snapshot.v1', event => received.push(event))

  listeners.get('control-center.messaging.snapshot.v1')({ type: 'control-center.messaging.snapshot.v1', sequence: 1 })
  assert.equal(received.length, 1)

  dispose()
  assert.equal(listeners.has('control-center.messaging.snapshot.v1'), false)
})

test('keeps subscriptions across reconnect because the gateway owns the listener lifecycle', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const listeners = new Map()
  const client = {
    on(type, handler) {
      listeners.set(type, handler)
      return () => listeners.delete(type)
    }
  }

  const source = createControlCenterEventSource(client)
  const sequences = []
  source.on('control-center.webhooks.snapshot.v1', event => sequences.push(event.sequence))

  // A JsonRpcGatewayClient reconnect does not replace its event handler map.
  listeners.get('control-center.webhooks.snapshot.v1')({ type: 'control-center.webhooks.snapshot.v1', sequence: 1 })
  listeners.get('control-center.webhooks.snapshot.v1')({ type: 'control-center.webhooks.snapshot.v1', sequence: 2 })

  assert.deepEqual(sequences, [1, 2])
})

test('resets snapshot lineage before the first event of a new connection identity', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const listeners = new Map()
  const stateListeners = new Set()
  const client = {
    on(type, handler) {
      listeners.set(type, handler)
      return () => listeners.delete(type)
    },
    onState(handler) {
      stateListeners.add(handler)
      return () => stateListeners.delete(handler)
    }
  }

  const source = createControlCenterEventSource(client)
  assert.equal(typeof source.onLineageReset, 'function')
  const resets = []
  const received = []
  source.onLineageReset(identity => resets.push(identity))
  source.on('control-center.messaging.snapshot.v1', event => received.push(event))

  listeners.get('control-center.messaging.snapshot.v1')({
    type: 'control-center.messaging.snapshot.v1',
    profile_id: 'profile-a',
    connection_id: 'connection-a',
    protocol_version: 1,
    sequence: 1
  })
  for (const handler of stateListeners) handler('closed')
  for (const handler of stateListeners) handler('open')
  listeners.get('control-center.messaging.snapshot.v1')({
    type: 'control-center.messaging.snapshot.v1',
    profile_id: 'profile-a',
    connection_id: 'connection-b',
    protocol_version: 1,
    sequence: 1
  })

  assert.deepEqual(resets, [{ profileId: 'profile-a', connectionId: 'connection-b' }])
  assert.equal(received.length, 2)
})

test('disposes the gateway state observer and all event subscriptions', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const listeners = new Map()
  const stateListeners = new Set()
  const client = {
    on(type, handler) {
      listeners.set(type, handler)
      return () => listeners.delete(type)
    },
    onState(handler) {
      stateListeners.add(handler)
      return () => stateListeners.delete(handler)
    }
  }
  const source = createControlCenterEventSource(client)
  source.on('control-center.messaging.snapshot.v1', () => {})
  source.onLineageReset(() => {})
  source.dispose()

  assert.equal(listeners.size, 0)
  assert.equal(stateListeners.size, 0)
})

test('filters snapshot events to the requested profile and connection scope', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const listeners = new Map()
  const client = {
    on(type, handler) {
      listeners.set(type, handler)
      return () => listeners.delete(type)
    }
  }
  const source = createControlCenterEventSource(client, {
    profileId: 'profile-b',
    connectionId: 'connection-b'
  })
  const received = []
  source.on('control-center.messaging.snapshot.v1', event => received.push(event))

  listeners.get('control-center.messaging.snapshot.v1')({
    type: 'control-center.messaging.snapshot.v1',
    profile_id: 'profile-a',
    connection_id: 'connection-a',
    protocol_version: 1,
    sequence: 1
  })
  listeners.get('control-center.messaging.snapshot.v1')({
    type: 'control-center.messaging.snapshot.v1',
    profile_id: 'profile-b',
    connection_id: 'connection-b',
    protocol_version: 1,
    sequence: 1
  })

  assert.equal(received.length, 1)
  assert.equal(received[0].profile_id, 'profile-b')
  source.dispose()
})

test('provides a host bootstrap adapter that injects and disposes the selected source', async () => {
  const { CONTROL_CENTER_HOST_INTEGRATION_CONTRACT, createControlCenterHostBootstrap } = await loadModule()
  assert.equal(typeof createControlCenterHostBootstrap, 'function')
  assert.deepEqual(CONTROL_CENTER_HOST_INTEGRATION_CONTRACT, {
    requiredCaller: 'external_control_center_host',
    sourceScope: 'desktop_owned_active_profile_source_only',
    onLineageReset: 'required',
    dispose: 'required_on_remount_route_change_profile_switch_and_unmount',
    authBoundary: 'caller_must_use_desktop_owned_event_source_without_renderer_selected_scope_or_source_overrides',
    runtimeAcceptanceCommand: 'blocked_missing_host_entry_define_host_launch_and_live_snapshot_acceptance_before_pass'
  })

  const source = { dispose: () => {}, on: () => () => {}, onLineageReset: () => () => {} }
  const mounted = []
  const bootstrap = createControlCenterHostBootstrap({
    getEventSource: () => source,
    mount: options => {
      mounted.push(options)
      return { dispose: () => mounted.push('disposed') }
    }
  })

  const handle = bootstrap.mount({ document: {}, pathname: '/admin/messaging' })
  assert.equal(bootstrap.contract, CONTROL_CENTER_HOST_INTEGRATION_CONTRACT)
  assert.equal(mounted[0].eventSource, source)
  handle.dispose()
  assert.deepEqual(mounted, [{ document: {}, pathname: '/admin/messaging', eventSource: source }, 'disposed'])
})

test('replaces the prior mounted host on remount and exposes an idempotent bootstrap disposer', async () => {
  const { createControlCenterHostBootstrap } = await loadModule()
  const sources = [
    { dispose: () => {}, on: () => () => {}, onLineageReset: () => () => {} },
    { dispose: () => {}, on: () => () => {}, onLineageReset: () => () => {} }
  ]
  const mounted = []
  let sourceIndex = 0
  let disposedCount = 0
  const bootstrap = createControlCenterHostBootstrap({
    getEventSource: () => sources[sourceIndex++],
    mount: options => {
      mounted.push(options)
      return {
        dispose: () => {
          disposedCount += 1
        }
      }
    }
  })

  const first = bootstrap.mount({ document: {}, pathname: '/admin/messaging' })
  bootstrap.mount({ document: {}, pathname: '/admin/webhooks' })
  assert.equal(disposedCount, 1)
  first.dispose()
  assert.equal(disposedCount, 1)

  bootstrap.dispose()
  bootstrap.dispose()
  assert.equal(disposedCount, 2)
  assert.equal(mounted[1].eventSource, sources[1])
})

test('invokes scope.onDispose when the event source is disposed', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const client = {
    on() {
      return () => {}
    },
    onState() {
      return () => {}
    }
  }
  let disposed = null
  const source = createControlCenterEventSource(client, {
    profileId: 'default',
    onDispose: candidate => {
      disposed = candidate
    }
  })

  source.dispose()

  assert.equal(disposed, source, 'the owner is notified with the disposed source')
})

test('onState observer is re-registered on a rebuilt source after dispose', async () => {
  const { createControlCenterEventSource } = await loadModule()
  const stateListeners = new Set()
  const client = {
    on() {
      return () => {}
    },
    onState(handler) {
      stateListeners.add(handler)
      return () => stateListeners.delete(handler)
    }
  }

  const first = createControlCenterEventSource(client, { profileId: 'default', onDispose: () => {} })
  assert.equal(stateListeners.size, 1, 'first source registers the onState observer')

  first.dispose()
  assert.equal(stateListeners.size, 0, 'dispose removes the observer')

  const second = createControlCenterEventSource(client, { profileId: 'default', onDispose: () => {} })
  assert.equal(stateListeners.size, 1, 'a rebuilt source re-registers the onState observer')
  second.dispose()
  assert.equal(stateListeners.size, 0)
})