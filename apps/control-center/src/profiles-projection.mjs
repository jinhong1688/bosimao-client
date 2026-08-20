// @ts-check

/** Local UI schema, not a runtime wire version. */
export const PROFILES_PROJECTION_SCHEMA_VERSION = 'control-center.profiles-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'cookie', 'credentialPath', 'env', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token'])
const INPUT_FIELDS = new Set(['profiles', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const PROFILE_FIELDS = new Set(['id', 'isActive', 'label', 'status'])
/** @type {Set<string>} */
const PROFILE_STATUSES = new Set(['active', 'create-failed', 'create-invalid', 'creating', 'deleting', 'ready', 'recovered', 'switching'])

/** @typedef {'active' | 'create-failed' | 'create-invalid' | 'creating' | 'deleting' | 'ready' | 'recovered' | 'switching'} ProfileStatus */
/** @typedef {{ id: string, label: string, status: ProfileStatus, isActive: boolean }} Profile */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ profiles: Profile[], runtime: RuntimeReadinessEnvelope }} ProfilesProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, profiles: Profile[] }} ProfilesProjection */
/** @typedef {{ ok: true, value: ProfilesProjection } | { ok: false, error: { code: string } }} ProfilesProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value */
function isSequence(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** @param {unknown} value @returns {value is ProfileStatus} */
function isProfileStatus(value) { return typeof value === 'string' && PROFILE_STATUSES.has(value) }
/** @param {string} code @returns {ProfilesProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) {
  for (const key of Object.keys(value)) {
    if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'
    if (!allowed.has(key)) return 'UNKNOWN_FIELD'
  }
  return null
}

/** @param {unknown} value @returns {{ ok: true, value: ProfilesProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.profiles) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS)
  if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS)
  if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }
  const seen = new Set()
  /** @type {Profile[]} */
  const profiles = []
  for (const candidate of value.profiles) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_PROFILE' }
    const fieldError = checkFields(candidate, PROFILE_FIELDS)
    if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const label = typeof candidate.label === 'string' ? candidate.label : null
    const status = candidate.status
    const isActive = candidate.isActive
    if (id === null || label === null || !isText(id, 128) || !isText(label, 256) || typeof isActive !== 'boolean') return { ok: false, code: 'INVALID_PROFILE' }
    if (!isProfileStatus(status)) return { ok: false, code: 'INVALID_PROFILE' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_PROFILE' }
    seen.add(id)
    profiles.push({ id, label, status, isActive })
  }
  return { ok: true, value: /** @type {ProfilesProjectionInput} */ ({ profiles, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {ProfilesProjection | null} previous @param {unknown} candidate @returns {ProfilesProjectionResult} */
export function applyProfilesProjection(previous, candidate) {
  const parsed = parseInput(candidate)
  if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime
  const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch)
  if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { freshness: { sequence }, identity, profiles: parsed.value.profiles, schemaVersion: PROFILES_PROJECTION_SCHEMA_VERSION } }
}
