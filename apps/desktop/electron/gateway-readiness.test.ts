import assert from 'node:assert/strict'

import { test } from 'vitest'

import { probeGatewayReadiness } from './gateway-readiness'

function makeFakeWs(): { FakeWs: new (url: string) => any; instances: any[] } {
  const instances = []

  class FakeWs {
    closed = false
    listeners: Record<string, Array<(event: any) => void>> = {}
    sent: string[] = []

    constructor(public url: string) {
      instances.push(this)
    }

    addEventListener(type, handler) {
      ;(this.listeners[type] ||= []).push(handler)
    }

    close() {
      this.closed = true
    }

    emit(type, event = {}) {
      for (const handler of this.listeners[type] || []) {
        handler(event)
      }
    }

    send(frame: string) {
      this.sent.push(frame)
    }
  }

  return { FakeWs, instances }
}

const READY = JSON.stringify({
  jsonrpc: '2.0',
  method: 'event',
  params: { payload: { change_events: true }, type: 'gateway.ready' }
})

function options(FakeWs, overrides = {}) {
  return {
    WebSocketImpl: FakeWs,
    connectionId: 'connection-1',
    connectTimeoutMs: 1_000,
    durableSessionProbe: async () => ({ storedSessionId: 'stored-1' }),
    profileId: 'default',
    readyTimeoutMs: 1_000,
    ...overrides
  }
}

test('creates a local versioned readiness envelope from a legacy b4f8 ready event and durable probe', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs))

  instances[0].emit('open')
  instances[0].emit('message', { data: READY })

  const result = await pending
  assert.deepEqual(result, {
    ok: true,
    value: {
      identity: { connectionId: 'connection-1', profileId: 'default', storedSessionId: 'stored-1' },
      protocolVersion: 1,
      sequence: 0
    }
  })
  assert.equal(instances[0].closed, true)
})

test('fails closed when the first gateway frame is malformed', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs))

  instances[0].emit('open')
  instances[0].emit('message', { data: '{nope' })

  assert.deepEqual(await pending, { ok: false, error: { code: 'INVALID_FRAME' } })
})

test('fails closed when the first gateway event is not gateway.ready', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs))

  instances[0].emit('open')
  instances[0].emit('message', { data: JSON.stringify({ jsonrpc: '2.0', method: 'event', params: { type: 'message.delta' } }) })

  assert.deepEqual(await pending, { ok: false, error: { code: 'INVALID_READY_EVENT' } })
})

test('rejects enriched ready events with a mismatched profile or connection identity', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs))

  instances[0].emit('open')
  instances[0].emit('message', {
    data: JSON.stringify({
      jsonrpc: '2.0',
      method: 'event',
      params: { connection_id: 'other-connection', profile_id: 'other', protocol_version: 1, sequence: 1, type: 'gateway.ready' }
    })
  })

  assert.deepEqual(await pending, { ok: false, error: { code: 'PROFILE_MISMATCH' } })
})

test('fails closed when the durable session probe fails', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness(
    'ws://gateway/api/ws',
    options(FakeWs, { durableSessionProbe: async () => Promise.reject(new Error('session list unavailable')) })
  )

  instances[0].emit('open')
  instances[0].emit('message', { data: READY })

  assert.deepEqual(await pending, { ok: false, error: { code: 'DURABLE_PROBE_FAILED' } })
})

test('uses a read-only session.list JSON-RPC request as the default durable probe', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const pending = probeGatewayReadiness(
    'ws://gateway/api/ws',
    options(FakeWs, { durableSessionProbe: undefined })
  )

  instances[0].emit('open')
  instances[0].emit('message', { data: READY })

  const request = JSON.parse(instances[0].sent[0])
  assert.equal(request.method, 'session.list')
  assert.deepEqual(request.params, {})
  instances[0].emit('message', { data: JSON.stringify({ id: request.id, jsonrpc: '2.0', result: { sessions: [] } }) })

  const result = await pending
  assert.equal(result.ok, true)
})

test('allows a retry with a new connection identity while rejecting an old connection event', async () => {
  const { FakeWs, instances } = makeFakeWs()
  const first = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs, { connectionId: 'connection-1' }))
  instances[0].emit('open')
  instances[0].emit('close', { code: 1006 })
  assert.deepEqual(await first, { ok: false, error: { code: 'SOCKET_CLOSED' } })

  const retry = probeGatewayReadiness('ws://gateway/api/ws', options(FakeWs, { connectionId: 'connection-2' }))
  instances[1].emit('open')
  instances[1].emit('message', {
    data: JSON.stringify({
      jsonrpc: '2.0',
      method: 'event',
      params: { connection_id: 'connection-1', profile_id: 'default', protocol_version: 1, sequence: 1, type: 'gateway.ready' }
    })
  })

  assert.deepEqual(await retry, { ok: false, error: { code: 'CONNECTION_MISMATCH' } })
})
