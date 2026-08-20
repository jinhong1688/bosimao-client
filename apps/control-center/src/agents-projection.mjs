// @ts-check

/** Local UI schema, not a runtime wire version. */
export const AGENTS_PROJECTION_SCHEMA_VERSION = 'control-center.agents-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set([
  'api_key',
  'cookie',
  'credential',
  'output',
  'raw_prompt',
  'raw_tool_args',
  'soul',
  'stack_trace',
  'token'
])
const INPUT_FIELDS = new Set(['runtime', 'tasks'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const TASK_FIELDS = new Set(['id', 'label', 'parentId', 'status', 'summary'])
/** @type {Set<string>} */
const TASK_STATUSES = new Set(['active', 'failed', 'interrupted', 'reclaimed', 'reconciled', 'running'])

/**
 * @typedef {'active' | 'failed' | 'interrupted' | 'reclaimed' | 'reconciled' | 'running'} AgentTaskStatus
 * @typedef {{ id: string, label: string, status: AgentTaskStatus, parentId?: string, summary?: string }} AgentTask
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity
 * @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope
 * @typedef {{ runtime: RuntimeReadinessEnvelope, tasks: AgentTask[] }} AgentsProjectionInput
 * @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, tasks: AgentTask[] }} AgentsProjection
 * @typedef {{ ok: true, value: AgentsProjection } | { ok: false, error: { code: string } }} AgentsProjectionResult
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

/** @param {unknown} value @returns {value is AgentTaskStatus} */
function isTaskStatus(value) {
  return typeof value === 'string' && TASK_STATUSES.has(value)
}

/** @param {string} code @returns {AgentsProjectionResult} */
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

/** @param {unknown} value @returns {{ ok: true, value: AgentsProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.tasks) || !isObject(value.runtime)) return { ok: false, code: 'INVALID_FRAME' }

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
  /** @type {AgentTask[]} */
  const tasks = []
  for (const candidate of value.tasks) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_TASK' }
    const fieldError = checkFields(candidate, TASK_FIELDS)
    if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const label = typeof candidate.label === 'string' ? candidate.label : null
    const parentId = candidate.parentId === undefined ? undefined : (typeof candidate.parentId === 'string' ? candidate.parentId : null)
    const summary = candidate.summary === undefined ? undefined : (typeof candidate.summary === 'string' ? candidate.summary : null)
    const status = candidate.status
    if (id === null || label === null || !isText(id, 128) || !isText(label, 256) || parentId === null || summary === null) return { ok: false, code: 'INVALID_TASK' }
    if (parentId !== undefined && (!isText(parentId, 128) || parentId === id)) return { ok: false, code: 'INVALID_PARENT' }
    if (summary !== undefined && !isText(summary, 512)) return { ok: false, code: 'INVALID_TASK' }
    if (!isTaskStatus(status)) return { ok: false, code: 'INVALID_TASK' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_TASK' }
    seen.add(id)
    tasks.push({ id, label, status, ...(parentId === undefined ? {} : { parentId }), ...(summary === undefined ? {} : { summary }) })
  }
  for (const task of tasks) {
    if (task.parentId !== undefined && !seen.has(task.parentId)) return { ok: false, code: 'INVALID_PARENT' }
  }
  return { ok: true, value: /** @type {AgentsProjectionInput} */ ({ runtime: value.runtime, tasks }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) {
  if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'
  if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'
  return null
}

/** @param {AgentsProjection | null} previous @param {unknown} candidate @returns {AgentsProjectionResult} */
export function applyAgentsProjection(previous, candidate) {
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
      schemaVersion: AGENTS_PROJECTION_SCHEMA_VERSION,
      tasks: parsed.value.tasks
    }
  }
}
