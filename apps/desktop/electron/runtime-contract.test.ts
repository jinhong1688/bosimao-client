import assert from 'node:assert/strict'

import { test } from 'vitest'

import {
  RUNTIME_READINESS_PROTOCOL_VERSION,
  validateRuntimeEvent,
  validateRuntimeReadinessEnvelope
} from '../../shared/src/runtime-contract'

const identity = {
  connectionId: 'connection-1',
  profileId: 'default',
  runtimeSessionId: 'runtime-1',
  storedSessionId: 'stored-1'
}

test('accepts a versioned readiness envelope with explicit runtime and durable session identities', () => {
  const result = validateRuntimeReadinessEnvelope({
    identity,
    protocolVersion: RUNTIME_READINESS_PROTOCOL_VERSION,
    sequence: 0
  })

  assert.equal(result.ok, true)
  if (result.ok) {
    assert.deepEqual(result.value.identity, identity)
  }
})

test('rejects a readiness envelope without a profile identity', () => {
  const result = validateRuntimeReadinessEnvelope({
    identity: { ...identity, profileId: ' ' },
    protocolVersion: RUNTIME_READINESS_PROTOCOL_VERSION,
    sequence: 0
  })

  assert.deepEqual(result, { ok: false, error: { code: 'INVALID_IDENTITY' } })
})

test('rejects an enriched event that names a different profile', () => {
  const result = validateRuntimeEvent(
    { connection_id: 'connection-1', profile_id: 'other', protocol_version: 1, sequence: 1 },
    { identity, sequence: 0 }
  )

  assert.deepEqual(result, { ok: false, error: { code: 'PROFILE_MISMATCH' } })
})

test('rejects stale enriched events and accepts the next monotonic sequence', () => {
  const stale = validateRuntimeEvent(
    { connection_id: 'connection-1', profile_id: 'default', protocol_version: 1, sequence: 4 },
    { identity, sequence: 4 }
  )
  const next = validateRuntimeEvent(
    { connection_id: 'connection-1', profile_id: 'default', protocol_version: 1, sequence: 5 },
    { identity, sequence: 4 }
  )

  assert.deepEqual(stale, { ok: false, error: { code: 'STALE_EVENT' } })
  assert.deepEqual(next, { ok: true, value: { identity, sequence: 5 } })
})

test('rejects an event from a superseded connection after reconnect', () => {
  const currentIdentity = { ...identity, connectionId: 'connection-2' }
  const result = validateRuntimeEvent(
    { connection_id: 'connection-1', profile_id: 'default', protocol_version: 1, sequence: 1 },
    { identity: currentIdentity, sequence: 0 }
  )

  assert.deepEqual(result, { ok: false, error: { code: 'CONNECTION_MISMATCH' } })
})
