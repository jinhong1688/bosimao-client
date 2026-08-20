// @ts-check

/** Local UI schema, not a runtime wire version. */
export const MCP_PROJECTION_SCHEMA_VERSION = 'control-center.mcp-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['auth', 'cookie', 'headers', 'localPath', 'path', 'prompt', 'rawToolSchema', 'raw_tool_args', 'soul', 'stack_trace', 'token', 'url'])
const INPUT_FIELDS = new Set(['runtime', 'servers'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const SERVER_FIELDS = new Set(['capabilitySummary', 'id', 'label', 'status'])
/** @type {Set<string>} */
const SERVER_STATUSES = new Set(['connected', 'disconnected', 'failed', 'loading', 'recovered', 'reloading', 'unavailable'])

/** @typedef {'connected' | 'disconnected' | 'failed' | 'loading' | 'recovered' | 'reloading' | 'unavailable'} McpServerStatus */
/** @typedef {{ id: string, label: string, status: McpServerStatus, capabilitySummary: string }} McpServer */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ runtime: RuntimeReadinessEnvelope, servers: McpServer[] }} McpProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, servers: McpServer[] }} McpProjection */
/** @typedef {{ ok: true, value: McpProjection } | { ok: false, error: { code: string } }} McpProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value */
function isSequence(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** @param {unknown} value @returns {value is McpServerStatus} */
function isServerStatus(value) { return typeof value === 'string' && SERVER_STATUSES.has(value) }
/** @param {string} code @returns {McpProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: McpProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.servers) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }
  const seen = new Set(); /** @type {McpServer[]} */ const servers = []
  for (const candidate of value.servers) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_SERVER' }
    const fieldError = checkFields(candidate, SERVER_FIELDS); if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const label = typeof candidate.label === 'string' ? candidate.label : null
    const capabilitySummary = typeof candidate.capabilitySummary === 'string' ? candidate.capabilitySummary : null
    const status = candidate.status
    if (id === null || label === null || capabilitySummary === null || !isText(id, 128) || !isText(label, 256) || !isText(capabilitySummary, 512)) return { ok: false, code: 'INVALID_SERVER' }
    if (!isServerStatus(status)) return { ok: false, code: 'INVALID_SERVER' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_SERVER' }
    seen.add(id); servers.push({ id, label, status, capabilitySummary })
  }
  return { ok: true, value: /** @type {McpProjectionInput} */ ({ runtime: value.runtime, servers }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {McpProjection | null} previous @param {unknown} candidate @returns {McpProjectionResult} */
export function applyMcpProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { freshness: { sequence }, identity, schemaVersion: MCP_PROJECTION_SCHEMA_VERSION, servers: parsed.value.servers } }
}
