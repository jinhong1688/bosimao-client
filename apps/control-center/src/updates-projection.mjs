// @ts-check

/** Local UI schema, not a runtime wire version. */
export const UPDATES_PROJECTION_SCHEMA_VERSION = 'control-center.updates-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'authHeader', 'command', 'cookie', 'environment', 'packageUrl', 'path', 'rawManifest', 'raw_prompt', 'raw_tool_args', 'signature', 'soul', 'stack_trace', 'token'])
const INPUT_FIELDS = new Set(['available', 'current', 'lastKnownGood', 'operation', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const VERSION_FIELDS = new Set(['summary', 'version'])
const OPERATION_FIELDS = new Set(['progress', 'status', 'summary'])
/** @type {Set<string>} */
const OPERATION_STATUSES = new Set(['idle', 'update-in-progress', 'update-success', 'update-failure', 'repair-pending', 'repair-success', 'repair-failure', 'rollback-pending', 'rollback-success', 'rollback-failure', 'recovery'])

/** @typedef {{ version: string, summary: string }} VersionSummary */
/** @typedef {'idle' | 'update-in-progress' | 'update-success' | 'update-failure' | 'repair-pending' | 'repair-success' | 'repair-failure' | 'rollback-pending' | 'rollback-success' | 'rollback-failure' | 'recovery'} UpdateOperationStatus */
/** @typedef {{ status: UpdateOperationStatus, progress: number, summary: string }} UpdateOperation */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ available: VersionSummary, current: VersionSummary, lastKnownGood: VersionSummary, operation: UpdateOperation, runtime: RuntimeReadinessEnvelope }} UpdatesProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, available: VersionSummary, current: VersionSummary, lastKnownGood: VersionSummary, operation: UpdateOperation }} UpdatesProjection */
/** @typedef {{ ok: true, value: UpdatesProjection } | { ok: false, error: { code: string } }} UpdatesProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength @returns {value is string} */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value @returns {value is number} */
function isProgress(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 }
/** @param {string} code @returns {UpdatesProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: UpdatesProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.current) || !isObject(value.available) || !isObject(value.lastKnownGood) || !isObject(value.operation)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (typeof value.runtime.sequence !== 'number' || !Number.isSafeInteger(value.runtime.sequence) || value.runtime.sequence < 0) return { ok: false, code: 'INVALID_SEQUENCE' }
  /** @param {unknown} candidate @returns {{ ok: true, value: VersionSummary } | { ok: false, code: string }} */
  const parseVersion = candidate => { if (!isObject(candidate)) return { ok: false, code: 'INVALID_VERSION' }; const fieldError = checkFields(candidate, VERSION_FIELDS); if (fieldError) return { ok: false, code: fieldError }; if (!isText(candidate.version, 128) || !isText(candidate.summary, 512)) return { ok: false, code: 'INVALID_VERSION' }; return { ok: true, value: { version: candidate.version, summary: candidate.summary } } }
  const current = parseVersion(value.current); if (!current.ok) return current
  const available = parseVersion(value.available); if (!available.ok) return available
  const lastKnownGood = parseVersion(value.lastKnownGood); if (!lastKnownGood.ok) return lastKnownGood
  const operation = value.operation; const operationError = checkFields(operation, OPERATION_FIELDS); if (operationError) return { ok: false, code: operationError }
  if (typeof operation.status !== 'string' || !OPERATION_STATUSES.has(operation.status) || !isProgress(operation.progress) || !isText(operation.summary, 512)) return { ok: false, code: 'INVALID_OPERATION' }
  return { ok: true, value: /** @type {UpdatesProjectionInput} */ ({ available: available.value, current: current.value, lastKnownGood: lastKnownGood.value, operation: { status: operation.status, progress: operation.progress, summary: operation.summary }, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {UpdatesProjection | null} previous @param {unknown} candidate @returns {UpdatesProjectionResult} */
export function applyUpdatesProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { available: parsed.value.available, current: parsed.value.current, freshness: { sequence }, identity, lastKnownGood: parsed.value.lastKnownGood, operation: parsed.value.operation, schemaVersion: UPDATES_PROJECTION_SCHEMA_VERSION } }
}
