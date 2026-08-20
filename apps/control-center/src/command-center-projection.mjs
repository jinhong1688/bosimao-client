// @ts-check

/** Local UI schema, not a runtime wire version. */
export const COMMAND_CENTER_PROJECTION_SCHEMA_VERSION = 'control-center.command-center-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'command', 'cookie', 'environment', 'filePath', 'rawLogs', 'raw_prompt', 'raw_tool_args', 'token', 'paths', 'soul', 'stack_trace'])
const INPUT_FIELDS = new Set(['logs', 'maintenance', 'runtime', 'system', 'usage'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const SECTION_FIELDS = new Set(['status', 'summary'])
/** @type {Set<string>} */
const SECTION_STATUSES = new Set(['empty', 'failed', 'pending', 'ready', 'recovered', 'retrying', 'unavailable'])

/** @typedef {'empty' | 'failed' | 'pending' | 'ready' | 'recovered' | 'retrying' | 'unavailable'} CommandCenterSectionStatus */
/** @typedef {{ status: CommandCenterSectionStatus, summary: string }} CommandCenterSection */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ logs: CommandCenterSection, maintenance: CommandCenterSection, runtime: RuntimeReadinessEnvelope, system: CommandCenterSection, usage: CommandCenterSection }} CommandCenterProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, logs: CommandCenterSection, maintenance: CommandCenterSection, system: CommandCenterSection, usage: CommandCenterSection }} CommandCenterProjection */
/** @typedef {{ ok: true, value: CommandCenterProjection } | { ok: false, error: { code: string } }} CommandCenterProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value */
function isSequence(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** @param {unknown} value @returns {value is CommandCenterSectionStatus} */
function isSectionStatus(value) { return typeof value === 'string' && SECTION_STATUSES.has(value) }
/** @param {string} code @returns {CommandCenterProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: CommandCenterProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.system) || !isObject(value.usage) || !isObject(value.logs) || !isObject(value.maintenance)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }
  /** @param {unknown} candidate @returns {{ ok: true, value: CommandCenterSection } | { ok: false, code: string }} */
  function parseSection(candidate) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_SECTION' }
    const fieldError = checkFields(candidate, SECTION_FIELDS); if (fieldError) return { ok: false, code: fieldError }
    const status = candidate.status
    const summary = candidate.summary
    if (!isSectionStatus(status) || typeof summary !== 'string' || !isText(summary, 512)) return { ok: false, code: 'INVALID_SECTION' }
    return { ok: true, value: { status, summary } }
  }
  const system = parseSection(value.system); if (!system.ok) return system
  const usage = parseSection(value.usage); if (!usage.ok) return usage
  const logs = parseSection(value.logs); if (!logs.ok) return logs
  const maintenance = parseSection(value.maintenance); if (!maintenance.ok) return maintenance
  return { ok: true, value: /** @type {CommandCenterProjectionInput} */ ({ system: system.value, usage: usage.value, logs: logs.value, maintenance: maintenance.value, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {CommandCenterProjection | null} previous @param {unknown} candidate @returns {CommandCenterProjectionResult} */
export function applyCommandCenterProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { freshness: { sequence }, identity, logs: parsed.value.logs, maintenance: parsed.value.maintenance, schemaVersion: COMMAND_CENTER_PROJECTION_SCHEMA_VERSION, system: parsed.value.system, usage: parsed.value.usage } }
}
