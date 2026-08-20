// @ts-check

/** Local UI schema, not a runtime wire version. */
export const AUDIT_PROJECTION_SCHEMA_VERSION = 'control-center.audit-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'command', 'cookie', 'environment', 'filePath', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token'])
const INPUT_FIELDS = new Set(['receipts', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const RECEIPT_FIELDS = new Set(['capability', 'hashPrefix', 'id', 'status', 'timestampSummary'])
/** @type {Set<string>} */
const RECEIPT_STATUSES = new Set(['fail', 'pass', 'pending', 'recovered', 'retrying', 'stale'])

/** @typedef {'fail' | 'pass' | 'pending' | 'recovered' | 'retrying' | 'stale'} ReceiptStatus */
/** @typedef {{ id: string, capability: string, status: ReceiptStatus, timestampSummary: string, hashPrefix?: string }} AuditReceipt */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ receipts: AuditReceipt[], runtime: RuntimeReadinessEnvelope }} AuditProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, receipts: AuditReceipt[] }} AuditProjection */
/** @typedef {{ ok: true, value: AuditProjection } | { ok: false, error: { code: string } }} AuditProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value */
function isSequence(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** @param {unknown} value @returns {value is ReceiptStatus} */
function isReceiptStatus(value) { return typeof value === 'string' && RECEIPT_STATUSES.has(value) }
/** @param {string} code @returns {AuditProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: AuditProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.receipts) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }
  const seen = new Set(); /** @type {AuditReceipt[]} */ const receipts = []
  for (const candidate of value.receipts) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_RECEIPT' }
    const fieldError = checkFields(candidate, RECEIPT_FIELDS); if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const capability = typeof candidate.capability === 'string' ? candidate.capability : null
    const timestampSummary = typeof candidate.timestampSummary === 'string' ? candidate.timestampSummary : null
    const status = candidate.status
    const hashPrefix = candidate.hashPrefix === undefined ? undefined : (typeof candidate.hashPrefix === 'string' ? candidate.hashPrefix : null)
    if (id === null || capability === null || timestampSummary === null || !isText(id, 128) || !isText(capability, 128) || !isText(timestampSummary, 128)) return { ok: false, code: 'INVALID_RECEIPT' }
    if (!isReceiptStatus(status)) return { ok: false, code: 'INVALID_RECEIPT' }
    if (hashPrefix === null || (hashPrefix !== undefined && !/^[a-f0-9]{4,16}$/i.test(hashPrefix))) return { ok: false, code: 'INVALID_HASH_PREFIX' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_RECEIPT' }
    seen.add(id); receipts.push({ id, capability, status, timestampSummary, ...(hashPrefix === undefined ? {} : { hashPrefix }) })
  }
  return { ok: true, value: /** @type {AuditProjectionInput} */ ({ receipts, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {AuditProjection | null} previous @param {unknown} candidate @returns {AuditProjectionResult} */
export function applyAuditProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { freshness: { sequence }, identity, receipts: parsed.value.receipts, schemaVersion: AUDIT_PROJECTION_SCHEMA_VERSION } }
}
