// @ts-check

/** Local UI schema, not a runtime wire version. */
export const BROWSER_PROJECTION_SCHEMA_VERSION = 'control-center.browser-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'command', 'cookie', 'cookies', 'downloadPath', 'env', 'environment', 'headers', 'pageContent', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token', 'url'])
const INPUT_FIELDS = new Set(['browser', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const BROWSER_FIELDS = new Set(['errorCode', 'progress', 'readiness', 'sessionId', 'state'])
/** @type {Set<string>} */
const BROWSER_READINESS = new Set(['failed', 'pending', 'ready', 'recovered', 'unavailable'])
/** @type {Set<string>} */
const BROWSER_STATES = new Set(['failed', 'idle', 'navigating', 'recovering', 'recovered', 'starting'])
/** @type {Set<string>} */
const BROWSER_ERROR_CODES = new Set(['denied', 'none', 'ssrf-blocked', 'timed-out', 'unavailable'])

/** @typedef {'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'} BrowserReadiness */
/** @typedef {'failed' | 'idle' | 'navigating' | 'recovering' | 'recovered' | 'starting'} BrowserState */
/** @typedef {'denied' | 'none' | 'ssrf-blocked' | 'timed-out' | 'unavailable'} BrowserErrorCode */
/** @typedef {{ readiness: BrowserReadiness, sessionId: string, state: BrowserState, progress: number, errorCode: BrowserErrorCode }} BrowserSummary */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ browser: BrowserSummary, runtime: RuntimeReadinessEnvelope }} BrowserProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, browser: BrowserSummary }} BrowserProjection */
/** @typedef {{ ok: true, value: BrowserProjection } | { ok: false, error: { code: string } }} BrowserProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength @returns {value is string} */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value @returns {value is number} */
function isProgress(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 }
/** @param {string} code @returns {BrowserProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: BrowserProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.browser)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (typeof value.runtime.sequence !== 'number' || !Number.isSafeInteger(value.runtime.sequence) || value.runtime.sequence < 0) return { ok: false, code: 'INVALID_SEQUENCE' }
  const browser = value.browser; const browserError = checkFields(browser, BROWSER_FIELDS); if (browserError) return { ok: false, code: browserError }
  if (!isText(browser.sessionId, 128) || typeof browser.readiness !== 'string' || !BROWSER_READINESS.has(browser.readiness) || typeof browser.state !== 'string' || !BROWSER_STATES.has(browser.state) || !isProgress(browser.progress) || typeof browser.errorCode !== 'string' || !BROWSER_ERROR_CODES.has(browser.errorCode)) return { ok: false, code: 'INVALID_BROWSER' }
  return { ok: true, value: /** @type {BrowserProjectionInput} */ ({ browser: { readiness: browser.readiness, sessionId: browser.sessionId, state: browser.state, progress: browser.progress, errorCode: browser.errorCode }, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {BrowserProjection | null} previous @param {unknown} candidate @returns {BrowserProjectionResult} */
export function applyBrowserProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { browser: parsed.value.browser, freshness: { sequence }, identity, schemaVersion: BROWSER_PROJECTION_SCHEMA_VERSION } }
}
