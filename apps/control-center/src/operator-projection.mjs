// @ts-check

/** Local UI schema, not a runtime wire version. */
export const OPERATOR_PROJECTION_SCHEMA_VERSION = 'control-center.operator-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const MAX_ID_LENGTH = 512

const SENSITIVE_FIELDS = new Set([
  'api_key',
  'cookie',
  'raw_prompt',
  'raw_tool_args',
  'soul',
  'stack_trace',
  'token'
])

const INPUT_FIELDS = new Set(['gateway', 'runtime'])
const GATEWAY_FIELDS = new Set(['readiness'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set([
  'connectionId',
  'profileId',
  'projectId',
  'runtimeSessionId',
  'storedSessionId'
])

const GATEWAY_READINESS = new Set([
  'connecting',
  'disconnected',
  'error',
  'idle',
  'ready',
  'reconnecting'
])

/**
 * @typedef {'backend_pending' | 'failed' | 'ready' | 'unavailable'} OperatorAvailability
 * @typedef {'connecting' | 'disconnected' | 'error' | 'idle' | 'ready' | 'reconnecting'} GatewayReadiness
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity
 * @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope
 * @typedef {{ gateway: { readiness: GatewayReadiness }, runtime: RuntimeReadinessEnvelope }} OperatorProjectionInput
 * @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, availability: OperatorAvailability, profile: { state: 'bound' }, health: { gatewayReadiness: GatewayReadiness, runtimeReadiness: OperatorAvailability } }} OperatorProjection
 * @typedef {{ ok: true, value: OperatorProjection } | { ok: false, error: { code: string } }} OperatorProjectionResult
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value */
function isId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID_LENGTH
}

/** @param {unknown} value */
function isOptionalId(value) {
  return value === undefined || isId(value)
}

/** @param {unknown} value */
function isSequence(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** @param {string} code @returns {OperatorProjectionResult} */
function failure(code) {
  return { ok: false, error: { code } }
}

/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) {
  for (const key of Object.keys(value)) {
    if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'
    if (!allowed.has(key)) return 'UNKNOWN_FIELD'
  }
  return null
}

/** @param {unknown} value @returns {{ ok: true, value: OperatorProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }

  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.gateway) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }

  const gatewayError = checkFields(value.gateway, GATEWAY_FIELDS)
  if (gatewayError) return { ok: false, code: gatewayError }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS)
  if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }

  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS)
  if (identityError) return { ok: false, code: identityError }

  const readiness = value.gateway.readiness
  if (typeof readiness !== 'string' || !GATEWAY_READINESS.has(readiness)) {
    return { ok: false, code: 'INVALID_FRAME' }
  }

  const identity = value.runtime.identity
  if (
    !isId(identity.profileId) ||
    !isId(identity.connectionId) ||
    !isOptionalId(identity.projectId) ||
    !isOptionalId(identity.runtimeSessionId) ||
    !isOptionalId(identity.storedSessionId)
  ) {
    return { ok: false, code: 'INVALID_IDENTITY' }
  }

  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) {
    return { ok: false, code: 'PROTOCOL_MISMATCH' }
  }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }

  return {
    ok: true,
    value: /** @type {OperatorProjectionInput} */ (value)
  }
}

/** @param {GatewayReadiness} readiness @returns {OperatorAvailability} */
function availabilityFor(readiness) {
  switch (readiness) {
    case 'ready':
      return 'ready'
    case 'disconnected':
      return 'unavailable'
    case 'error':
      return 'failed'
    case 'connecting':
    case 'idle':
    case 'reconnecting':
      return 'backend_pending'
  }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) {
  if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'
  if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'
  return null
}

/**
 * Produces a safe operator DTO from already-supported runtime and gateway data.
 * `freshness` intentionally exposes only the contract's sequence: the runtime
 * contract defines no observation timestamp, so this layer must not fabricate one.
 *
 * @param {OperatorProjection | null} previous
 * @param {unknown} candidate
 * @returns {OperatorProjectionResult}
 */
export function applyOperatorProjection(previous, candidate) {
  const parsed = parseInput(candidate)
  if (parsed.ok === false) return failure(parsed.code)

  const { identity, protocolVersion: _protocolVersion, sequence } = parsed.value.runtime
  const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch)
  if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')

  const availability = availabilityFor(parsed.value.gateway.readiness)

  return {
    ok: true,
    value: {
      availability,
      freshness: { sequence },
      health: {
        gatewayReadiness: parsed.value.gateway.readiness,
        runtimeReadiness: availability
      },
      identity,
      profile: { state: 'bound' },
      schemaVersion: OPERATOR_PROJECTION_SCHEMA_VERSION
    }
  }
}
