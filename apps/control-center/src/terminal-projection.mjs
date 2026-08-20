// @ts-check

/** Local UI schema, not a runtime wire version. */
export const TERMINAL_PROJECTION_SCHEMA_VERSION = 'control-center.terminal-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'command', 'cookie', 'cwd', 'env', 'environment', 'output', 'raw_output', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token'])
const INPUT_FIELDS = new Set(['runtime', 'terminal'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const TERMINAL_FIELDS = new Set(['errorCode', 'progress', 'readiness', 'sessionId', 'state'])
/** @type {Set<string>} */
const TERMINAL_READINESS = new Set(['failed', 'pending', 'ready', 'recovered', 'unavailable'])
/** @type {Set<string>} */
const TERMINAL_STATES = new Set(['failed', 'idle', 'recovering', 'recovered', 'running', 'starting'])
/** @type {Set<string>} */
const TERMINAL_ERROR_CODES = new Set(['denied', 'none', 'timed-out', 'unavailable'])

/** @typedef {'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'} TerminalReadiness */
/** @typedef {'failed' | 'idle' | 'recovering' | 'recovered' | 'running' | 'starting'} TerminalState */
/** @typedef {'denied' | 'none' | 'timed-out' | 'unavailable'} TerminalErrorCode */
/** @typedef {{ readiness: TerminalReadiness, sessionId: string, state: TerminalState, progress: number, errorCode: TerminalErrorCode }} TerminalSummary */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ runtime: RuntimeReadinessEnvelope, terminal: TerminalSummary }} TerminalProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, terminal: TerminalSummary }} TerminalProjection */
/** @typedef {{ ok: true, value: TerminalProjection } | { ok: false, error: { code: string } }} TerminalProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength @returns {value is string} */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value @returns {value is number} */
function isProgress(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 }
/** @param {string} code @returns {TerminalProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: TerminalProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.terminal)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (typeof value.runtime.sequence !== 'number' || !Number.isSafeInteger(value.runtime.sequence) || value.runtime.sequence < 0) return { ok: false, code: 'INVALID_SEQUENCE' }
  const terminal = value.terminal; const terminalError = checkFields(terminal, TERMINAL_FIELDS); if (terminalError) return { ok: false, code: terminalError }
  if (!isText(terminal.sessionId, 128) || typeof terminal.readiness !== 'string' || !TERMINAL_READINESS.has(terminal.readiness) || typeof terminal.state !== 'string' || !TERMINAL_STATES.has(terminal.state) || !isProgress(terminal.progress) || typeof terminal.errorCode !== 'string' || !TERMINAL_ERROR_CODES.has(terminal.errorCode)) return { ok: false, code: 'INVALID_TERMINAL' }
  return { ok: true, value: /** @type {TerminalProjectionInput} */ ({ runtime: value.runtime, terminal: { readiness: terminal.readiness, sessionId: terminal.sessionId, state: terminal.state, progress: terminal.progress, errorCode: terminal.errorCode } }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {TerminalProjection | null} previous @param {unknown} candidate @returns {TerminalProjectionResult} */
export function applyTerminalProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { freshness: { sequence }, identity, schemaVersion: TERMINAL_PROJECTION_SCHEMA_VERSION, terminal: parsed.value.terminal } }
}
