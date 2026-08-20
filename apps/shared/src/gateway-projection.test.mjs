import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const moduleUrl = new URL('./gateway-projection.ts', import.meta.url)

async function loadProjectionModule() {
  try {
    return await import(moduleUrl.href)
  } catch {
    return {}
  }
}

test('projects a completion only for the expected profile and session', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.equal(typeof projectGatewayEvent, 'function')

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'message.complete',
        profile: 'profile-a',
        session_id: 'session-a',
        payload: { content: 'private response body' }
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    {
      accepted: true,
      projection: {
        completion: 'completed',
        profile: 'profile-a',
        sessionId: 'session-a',
        type: 'message.complete'
      }
    }
  )

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'message.complete',
        profile: 'profile-b',
        session_id: 'session-a'
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'profile_mismatch' }
  )

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'message.complete',
        profile: 'profile-a',
        session_id: 'session-b'
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'session_mismatch' }
  )
})

test('rejects event types outside the lifecycle projection allowlist', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'secret.request',
        profile: 'profile-a',
        session_id: 'session-a',
        payload: { secret: 'must not cross the projection boundary' }
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'unsupported_event' }
  )
})

test('projects gateway.ready as a global ready state without forwarding payload', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'gateway.ready',
        profile: 'profile-a',
        payload: {
          change_events: true,
          secret: 'must not cross the projection boundary',
          skin: { name: 'upstream-skin' }
        }
      },
      { profile: 'profile-a' }
    ),
    {
      accepted: true,
      projection: {
        connection: 'open',
        profile: 'profile-a',
        readiness: 'ready',
        type: 'gateway.ready'
      }
    }
  )
})

test('rejects a message.start without session_id instead of binding the foreground session', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'message.start',
        profile: 'profile-a',
        payload: { prompt: 'must not cross the projection boundary' }
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'session_mismatch' }
  )
})

test('rejects a message.complete without session_id instead of binding the foreground session', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'message.complete',
        profile: 'profile-a',
        payload: { text: 'must not cross the projection boundary' }
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'session_mismatch' }
  )
})

test('rejects an error without session_id instead of binding the foreground session', async () => {
  const { projectGatewayEvent } = await loadProjectionModule()

  assert.deepEqual(
    projectGatewayEvent(
      {
        type: 'error',
        profile: 'profile-a',
        payload: {
          message: 'provider response may contain sensitive details',
          stack: 'must not cross the projection boundary'
        }
      },
      { profile: 'profile-a', sessionId: 'session-a' }
    ),
    { accepted: false, reason: 'session_mismatch' }
  )
})

test('derives reconnect readiness from the existing local ConnectionState', async () => {
  const { projectGatewayConnectionState } = await loadProjectionModule()

  assert.equal(typeof projectGatewayConnectionState, 'function')
  assert.deepEqual(projectGatewayConnectionState('idle', { wasOpen: false }), {
    connection: 'idle',
    readiness: 'idle'
  })
  assert.deepEqual(projectGatewayConnectionState('connecting', { wasOpen: false }), {
    connection: 'connecting',
    readiness: 'connecting'
  })
  assert.deepEqual(projectGatewayConnectionState('connecting', { wasOpen: true }), {
    connection: 'connecting',
    readiness: 'reconnecting'
  })
  assert.deepEqual(projectGatewayConnectionState('open', { wasOpen: true }), {
    connection: 'open',
    readiness: 'ready'
  })
  assert.deepEqual(projectGatewayConnectionState('closed', { wasOpen: true }), {
    connection: 'closed',
    readiness: 'disconnected'
  })
  assert.deepEqual(projectGatewayConnectionState('error', { wasOpen: true }), {
    connection: 'error',
    readiness: 'error'
  })
})

test('publishes the projection adapter through the shared package', async () => {
  const packageJson = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  )

  assert.equal(
    packageJson.exports['./gateway-projection'],
    './src/gateway-projection.ts'
  )
})
