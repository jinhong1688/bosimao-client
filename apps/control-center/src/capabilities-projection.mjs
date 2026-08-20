// @ts-check

/** Local UI schema, not a runtime wire version. */
export const CAPABILITIES_PROJECTION_SCHEMA_VERSION = 'control-center.capabilities-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set([
  'api_key',
  'cookie',
  'raw_prompt',
  'raw_tool_args',
  'soul',
  'stack_trace',
  'token'
])
const INPUT_FIELDS = new Set(['capabilities', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const CAPABILITY_FIELDS = new Set(['id', 'availability'])
/** @type {Set<string>} */
const CAPABILITY_IDS = new Set([
  'acp',
  'agents',
  'artifacts',
  'approvals',
  'browser',
  'compression',
  'cron',
  'desktop',
  'gateway',
  'memory',
  'mcp',
  'messaging',
  'plugins',
  'profiles',
  'redaction',
  'sessions',
  'skills',
  'terminal',
  'voice',
  'webhooks'
])
/** @type {Set<string>} */
const AVAILABILITIES = new Set(['available', 'failed', 'pending', 'unavailable'])

/**
 * @typedef {'available' | 'failed' | 'pending' | 'unavailable'} CapabilityAvailability
 * @typedef {{ id: string, availability: CapabilityAvailability }} CapabilityStatus
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity
 * @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope
 * @typedef {{ capabilities: CapabilityStatus[], runtime: RuntimeReadinessEnvelope }} CapabilitiesProjectionInput
 * @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, capabilities: CapabilityStatus[] }} CapabilitiesProjection
 * @typedef {{ ok: true, value: CapabilitiesProjection } | { ok: false, error: { code: string } }} CapabilitiesProjectionResult
 */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value */
function isId(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= 128
}

/** @param {unknown} value */
function isOptionalId(value) {
  return value === undefined || isId(value)
}

/** @param {unknown} value */
function isSequence(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** @param {string} code @returns {CapabilitiesProjectionResult} */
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

/** @param {unknown} value @returns {{ ok: true, value: CapabilitiesProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.capabilities) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }

  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS)
  if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS)
  if (identityError) return { ok: false, code: identityError }

  const identity = value.runtime.identity
  if (
    !isId(identity.profileId) ||
    !isId(identity.connectionId) ||
    !isOptionalId(identity.projectId) ||
    !isOptionalId(identity.runtimeSessionId) ||
    !isOptionalId(identity.storedSessionId)
  ) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }

  const seen = new Set()
  const capabilities = []
  for (const candidate of value.capabilities) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_CAPABILITY' }
    const fieldError = checkFields(candidate, CAPABILITY_FIELDS)
    if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const availability = typeof candidate.availability === 'string' ? candidate.availability : null
    if (id === null || !CAPABILITY_IDS.has(id) || availability === null) {
      return { ok: false, code: 'INVALID_CAPABILITY' }
    }
    if (!AVAILABILITIES.has(availability)) return { ok: false, code: 'INVALID_CAPABILITY' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_CAPABILITY' }
    seen.add(id)
    capabilities.push({ id, availability })
  }

  return { ok: true, value: /** @type {CapabilitiesProjectionInput} */ ({ capabilities, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) {
  if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'
  if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'
  return null
}

/**
 * Produces a redacted, ordered capability availability DTO. It exposes only
 * the local schema and runtime sequence; no raw provider or tool payloads.
 * @param {CapabilitiesProjection | null} previous
 * @param {unknown} candidate
 * @returns {CapabilitiesProjectionResult}
 */
export function applyCapabilitiesProjection(previous, candidate) {
  const parsed = parseInput(candidate)
  if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime
  const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch)
  if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')

  return {
    ok: true,
    value: {
      capabilities: parsed.value.capabilities,
      freshness: { sequence },
      identity,
      schemaVersion: CAPABILITIES_PROJECTION_SCHEMA_VERSION
    }
  }
}
