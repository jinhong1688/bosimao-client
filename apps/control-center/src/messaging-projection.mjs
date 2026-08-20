// @ts-check

/** Local UI schema, not a runtime wire version. */
export const MESSAGING_PROJECTION_SCHEMA_VERSION = 'control-center.messaging-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set([
  'api_key',
  'cookie',
  'credential',
  'pairing_secret',
  'qr',
  'raw_prompt',
  'raw_tool_args',
  'soul',
  'stack_trace',
  'token'
])
const INPUT_FIELDS = new Set(['platforms', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const PLATFORM_FIELDS = new Set(['delivery', 'id', 'label', 'pairing', 'status'])
/** @type {Set<string>} */
const PLATFORM_STATUSES = new Set(['connected', 'disconnected', 'failed', 'pending'])
/** @type {Set<string>} */
const PAIRING_STATES = new Set(['expired', 'locked', 'malformed', 'paired', 'pending', 'unpaired'])
/** @type {Set<string>} */
const DELIVERY_STATES = new Set(['failed', 'idle', 'recovered', 'retrying'])

/** @param {unknown} value @returns {value is MessagingPlatformStatus} */
function isPlatformStatus(value) {
  return typeof value === 'string' && PLATFORM_STATUSES.has(value)
}

/** @param {unknown} value @returns {value is PairingState} */
function isPairingState(value) {
  return typeof value === 'string' && PAIRING_STATES.has(value)
}

/** @param {unknown} value @returns {value is DeliveryState} */
function isDeliveryState(value) {
  return typeof value === 'string' && DELIVERY_STATES.has(value)
}

/**
 * @typedef {'connected' | 'disconnected' | 'failed' | 'pending'} MessagingPlatformStatus
 * @typedef {'expired' | 'locked' | 'malformed' | 'paired' | 'pending' | 'unpaired'} PairingState
 * @typedef {'failed' | 'idle' | 'recovered' | 'retrying'} DeliveryState
 * @typedef {{ id: string, label: string, status: MessagingPlatformStatus, pairing: PairingState, delivery: DeliveryState }} MessagingPlatform
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity
 * @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope
 * @typedef {{ platforms: MessagingPlatform[], runtime: RuntimeReadinessEnvelope }} MessagingProjectionInput
 * @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, platforms: MessagingPlatform[] }} MessagingProjection
 * @typedef {{ ok: true, value: MessagingProjection } | { ok: false, error: { code: string } }} MessagingProjectionResult
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value @param {number} maxLength */
function isText(value, maxLength) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength
}

/** @param {unknown} value */
function isSequence(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** @param {string} code @returns {MessagingProjectionResult} */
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

/** @param {unknown} value @returns {{ ok: true, value: MessagingProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.platforms) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }

  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS)
  if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS)
  if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) {
    if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }

  const seen = new Set()
  /** @type {MessagingPlatform[]} */
  const platforms = []
  for (const candidate of value.platforms) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_PLATFORM' }
    const fieldError = checkFields(candidate, PLATFORM_FIELDS)
    if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const label = typeof candidate.label === 'string' ? candidate.label : null
    const status = typeof candidate.status === 'string' ? candidate.status : null
    const pairing = typeof candidate.pairing === 'string' ? candidate.pairing : null
    const delivery = typeof candidate.delivery === 'string' ? candidate.delivery : null
    if (id === null || label === null || !isText(id, 128) || !isText(label, 256)) return { ok: false, code: 'INVALID_PLATFORM' }
    if (!isPlatformStatus(status)) return { ok: false, code: 'INVALID_PLATFORM' }
    if (!isPairingState(pairing)) return { ok: false, code: 'INVALID_PAIRING' }
    if (!isDeliveryState(delivery)) return { ok: false, code: 'INVALID_DELIVERY' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_PLATFORM' }
    seen.add(id)
    platforms.push({ id, label, status, pairing, delivery })
  }

  return { ok: true, value: /** @type {MessagingProjectionInput} */ ({ platforms, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) {
  if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'
  if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'
  return null
}

/** @param {MessagingProjection | null} previous @param {unknown} candidate @returns {MessagingProjectionResult} */
export function applyMessagingProjection(previous, candidate) {
  const parsed = parseInput(candidate)
  if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime
  const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch)
  if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return {
    ok: true,
    value: {
      freshness: { sequence },
      identity,
      platforms: parsed.value.platforms,
      schemaVersion: MESSAGING_PROJECTION_SCHEMA_VERSION
    }
  }
}
