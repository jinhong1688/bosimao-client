import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import test from 'node:test'

const moduleUrl = new URL('./control-center-snapshot.ts', import.meta.url)

async function loadSnapshotModule() {
  try {
    return await import(moduleUrl.href)
  } catch {
    return {}
  }
}

const identity = {
  connectionId: 'connection-1',
  profileId: 'profile-a',
  projectId: 'project-a',
  runtimeSessionId: 'runtime-a',
  storedSessionId: 'stored-a'
}

const cursor = { identity, sequence: 10 }

test('accepts a minimal messaging snapshot with strict versioned identity', async () => {
  const { projectControlCenterSnapshotEvent } = await loadSnapshotModule()

  assert.equal(typeof projectControlCenterSnapshotEvent, 'function')
  assert.deepEqual(
    projectControlCenterSnapshotEvent(
      {
        connection_id: 'connection-1',
        profile_id: 'profile-a',
        project_id: 'project-a',
        protocol_version: 1,
        runtime_session_id: 'runtime-a',
        sequence: 11,
        stored_session_id: 'stored-a',
        type: 'control-center.messaging.snapshot.v1',
        payload: {
          platforms: [
            {
              enabled: true,
              last_event_at: '2026-08-01T00:00:00Z',
              platform_id: 'telegram',
              session_count: 2,
              status: 'connected'
            }
          ]
        }
      },
      cursor
    ),
    {
      accepted: true,
      cursor: { identity, sequence: 11 },
      projection: {
        connectionId: 'connection-1',
        profileId: 'profile-a',
        projectId: 'project-a',
        protocolVersion: 1,
        runtimeSessionId: 'runtime-a',
        sequence: 11,
        storedSessionId: 'stored-a',
        type: 'control-center.messaging.snapshot.v1',
        payload: {
          platforms: [
            {
              enabled: true,
              lastEventAt: '2026-08-01T00:00:00Z',
              platformId: 'telegram',
              sessionCount: 2,
              status: 'connected'
            }
          ]
        }
      }
    }
  )
})

test('accepts a minimal webhook snapshot without leaking endpoint data', async () => {
  const { projectControlCenterSnapshotEvent } = await loadSnapshotModule()

  const result = projectControlCenterSnapshotEvent(
    {
      connection_id: 'connection-1',
      profile_id: 'profile-a',
      protocol_version: 1,
      sequence: 12,
      type: 'control-center.webhooks.snapshot.v1',
      payload: {
        webhooks: [
          {
            enabled: false,
            failure_count: 1,
            last_delivery_at: '2026-08-01T00:01:00Z',
            status: 'error',
            webhook_id: 'api_server'
          }
        ]
      }
    },
    { identity, sequence: 11 }
  )

  assert.equal(result.accepted, true)
  assert.deepEqual(result.projection.payload.webhooks, [
    {
      enabled: false,
      failureCount: 1,
      lastDeliveryAt: '2026-08-01T00:01:00Z',
      status: 'error',
      webhookId: 'api_server'
    }
  ])
  assert.equal(JSON.stringify(result).includes('http'), false)
})

test('rejects stale duplicate and cross-profile snapshot events', async () => {
  const { projectControlCenterSnapshotEvent } = await loadSnapshotModule()

  const event = {
    connection_id: 'connection-1',
    profile_id: 'profile-a',
    protocol_version: 1,
    sequence: 10,
    type: 'control-center.messaging.snapshot.v1',
    payload: { platforms: [] }
  }

  assert.deepEqual(projectControlCenterSnapshotEvent(event, cursor), {
    accepted: false,
    reason: 'stale_event'
  })
  assert.deepEqual(projectControlCenterSnapshotEvent({ ...event, profile_id: 'profile-b', sequence: 11 }, cursor), {
    accepted: false,
    reason: 'profile_mismatch'
  })
})

test('recovers by accepting a new connection lineage while rejecting old connection events', async () => {
  const { projectControlCenterSnapshotEvent } = await loadSnapshotModule()
  const nextIdentity = { ...identity, connectionId: 'connection-2' }

  assert.deepEqual(
    projectControlCenterSnapshotEvent(
      {
        connection_id: 'connection-1',
        profile_id: 'profile-a',
        protocol_version: 1,
        sequence: 13,
        type: 'control-center.messaging.snapshot.v1',
        payload: { platforms: [] }
      },
      { identity: nextIdentity, sequence: 0 }
    ),
    { accepted: false, reason: 'connection_mismatch' }
  )

  const recovered = projectControlCenterSnapshotEvent(
    {
      connection_id: 'connection-2',
      profile_id: 'profile-a',
      protocol_version: 1,
      sequence: 1,
      type: 'control-center.messaging.snapshot.v1',
      payload: { platforms: [] }
    },
    { identity: nextIdentity, sequence: 0 }
  )

  assert.equal(recovered.accepted, true)
  assert.deepEqual(recovered.cursor, { identity: nextIdentity, sequence: 1 })
})

test('rejects credentials qr pairing urls headers payload prompts tool args stacks and unknown fields', async () => {
  const { projectControlCenterSnapshotEvent } = await loadSnapshotModule()
  const forbidden = [
    ['credential', { credential: 'token' }],
    ['credentials', { credentials: { token: 'x' } }],
    ['qr', { qr: 'pairing' }],
    ['pairing_data', { pairing_data: 'secret' }],
    ['url', { url: 'https://example.test/hook' }],
    ['headers', { headers: { authorization: 'bearer x' } }],
    ['payload', { payload: { raw: true } }],
    ['prompt', { prompt: 'raw user prompt' }],
    ['tool_args', { tool_args: { path: 'secret' } }],
    ['stack', { stack: 'trace' }],
    ['unknown', { unknown: 'field' }]
  ]

  for (const [name, field] of forbidden) {
    assert.deepEqual(
      projectControlCenterSnapshotEvent(
        {
          connection_id: 'connection-1',
          profile_id: 'profile-a',
          protocol_version: 1,
          sequence: 11,
          type: 'control-center.messaging.snapshot.v1',
          payload: { platforms: [{ platform_id: 'telegram', ...field }] }
        },
        cursor
      ),
      { accepted: false, reason: 'invalid_payload' },
      name
    )
  }
})

test('publishes the snapshot bridge through the shared package', async () => {
  const packageJson = JSON.parse(
    await readFile(new URL('../package.json', import.meta.url), 'utf8')
  )

  assert.equal(
    packageJson.exports['./control-center-snapshot'],
    './src/control-center-snapshot.ts'
  )
})
