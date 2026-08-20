// @ts-check

/** Local UI schema, not a runtime wire version. */
export const CRON_PROJECTION_SCHEMA_VERSION = 'control-center.cron-projection.v1'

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
const INPUT_FIELDS = new Set(['jobs', 'runtime', 'scheduler'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const SCHEDULER_FIELDS = new Set(['operation', 'status'])
const JOB_FIELDS = new Set(['id', 'label', 'schedule', 'status'])
/** @type {Set<string>} */
const SCHEDULER_STATUSES = new Set(['failed', 'pending', 'ready', 'unavailable'])
/** @type {Set<string>} */
const SCHEDULER_OPERATIONS = new Set(['created', 'failed', 'idle', 'pausing', 'paused', 'creating'])
/** @type {Set<string>} */
const JOB_STATUSES = new Set(['active', 'paused'])

/** @param {unknown} value @returns {value is CronJobStatus} */
function isJobStatus(value) {
  return typeof value === 'string' && JOB_STATUSES.has(value)
}

/**
 * @typedef {'failed' | 'pending' | 'ready' | 'unavailable'} SchedulerStatus
 * @typedef {'created' | 'failed' | 'idle' | 'pausing' | 'paused' | 'creating'} SchedulerOperation
 * @typedef {'active' | 'paused'} CronJobStatus
 * @typedef {{ id: string, label: string, schedule: string, status: CronJobStatus }} CronJob
 * @typedef {{ status: SchedulerStatus, operation: SchedulerOperation }} SchedulerState
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity
 * @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope
 * @typedef {{ jobs: CronJob[], runtime: RuntimeReadinessEnvelope, scheduler: SchedulerState }} CronProjectionInput
 * @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, jobs: CronJob[], scheduler: SchedulerState }} CronProjection
 * @typedef {{ ok: true, value: CronProjection } | { ok: false, error: { code: string } }} CronProjectionResult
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

/** @param {string} code @returns {CronProjectionResult} */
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

/** @param {unknown} value @returns {{ ok: true, value: CronProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS)
  if (rootError) return { ok: false, code: rootError }
  if (!Array.isArray(value.jobs) || !isObject(value.runtime) || !isObject(value.scheduler)) {
    return { ok: false, code: 'INVALID_FRAME' }
  }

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

  const schedulerError = checkFields(value.scheduler, SCHEDULER_FIELDS)
  if (schedulerError) return { ok: false, code: schedulerError }
  const schedulerStatus = value.scheduler.status
  const schedulerOperation = value.scheduler.operation
  if (typeof schedulerStatus !== 'string' || !SCHEDULER_STATUSES.has(schedulerStatus)) return { ok: false, code: 'INVALID_SCHEDULER' }
  if (typeof schedulerOperation !== 'string' || !SCHEDULER_OPERATIONS.has(schedulerOperation)) return { ok: false, code: 'INVALID_SCHEDULER' }

  const seen = new Set()
  /** @type {CronJob[]} */
  const jobs = []
  for (const candidate of value.jobs) {
    if (!isObject(candidate)) return { ok: false, code: 'INVALID_JOB' }
    const fieldError = checkFields(candidate, JOB_FIELDS)
    if (fieldError) return { ok: false, code: fieldError }
    const id = typeof candidate.id === 'string' ? candidate.id : null
    const label = typeof candidate.label === 'string' ? candidate.label : null
    const schedule = typeof candidate.schedule === 'string' ? candidate.schedule : null
    const status = typeof candidate.status === 'string' ? candidate.status : null
    if (id === null || label === null || schedule === null || !isText(id, 128) || !isText(label, 256) || !isText(schedule, 256)) return { ok: false, code: 'INVALID_SCHEDULE' }
    if (!isJobStatus(status)) return { ok: false, code: 'INVALID_JOB' }
    if (seen.has(id)) return { ok: false, code: 'DUPLICATE_JOB' }
    seen.add(id)
    jobs.push({ id, label, schedule, status })
  }

  return {
    ok: true,
    value: /** @type {CronProjectionInput} */ ({ jobs, runtime: value.runtime, scheduler: { operation: schedulerOperation, status: schedulerStatus } })
  }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) {
  if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'
  if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'
  return null
}

/**
 * Produces a redacted Cron operator DTO with sequence and identity guards.
 * @param {CronProjection | null} previous
 * @param {unknown} candidate
 * @returns {CronProjectionResult}
 */
export function applyCronProjection(previous, candidate) {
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
      jobs: parsed.value.jobs,
      scheduler: parsed.value.scheduler,
      schemaVersion: CRON_PROJECTION_SCHEMA_VERSION
    }
  }
}
