// @ts-check

/** Local UI schema, not a runtime wire version. */
export const ARTIFACTS_PROJECTION_SCHEMA_VERSION = 'control-center.artifacts-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'command', 'content', 'cookie', 'download', 'downloadPath', 'env', 'environment', 'filename', 'html', 'mime', 'mimeType', 'origin', 'path', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token', 'url'])
const INPUT_FIELDS = new Set(['artifacts', 'runtime'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const ARTIFACT_FIELDS = new Set(['artifactId', 'errorCode', 'kind', 'progress', 'readiness', 'sessionId', 'sizeBucket', 'state'])
/** @type {Set<string>} */
const ARTIFACT_READINESS = new Set(['failed', 'pending', 'ready', 'recovered', 'unavailable'])
/** @type {Set<string>} */
const ARTIFACT_STATES = new Set(['failed', 'idle', 'loading', 'recovering', 'recovered', 'reviewing'])
/** @type {Set<string>} */
const ARTIFACT_KINDS = new Set(['document', 'image', 'spreadsheet', 'text'])
/** @type {Set<string>} */
const ARTIFACT_SIZE_BUCKETS = new Set(['empty', 'small', 'medium', 'large'])
/** @type {Set<string>} */
const ARTIFACT_ERROR_CODES = new Set(['missing', 'none', 'stale', 'unavailable'])

/** @typedef {'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'} ArtifactReadiness */
/** @typedef {'failed' | 'idle' | 'loading' | 'recovering' | 'recovered' | 'reviewing'} ArtifactState */
/** @typedef {'document' | 'image' | 'spreadsheet' | 'text'} ArtifactKind */
/** @typedef {'empty' | 'small' | 'medium' | 'large'} ArtifactSizeBucket */
/** @typedef {'missing' | 'none' | 'stale' | 'unavailable'} ArtifactErrorCode */
/** @typedef {{ readiness: ArtifactReadiness, artifactId: string, sessionId: string, state: ArtifactState, progress: number, kind: ArtifactKind, sizeBucket: ArtifactSizeBucket, errorCode: ArtifactErrorCode }} ArtifactSummary */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ artifacts: ArtifactSummary, runtime: RuntimeReadinessEnvelope }} ArtifactsProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, artifacts: ArtifactSummary }} ArtifactsProjection */
/** @typedef {{ ok: true, value: ArtifactsProjection } | { ok: false, error: { code: string } }} ArtifactsProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength @returns {value is string} */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value @returns {value is string} */
function isOpaqueId(value) { return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/.test(value) }
/** @param {unknown} value @returns {value is number} */
function isProgress(value) { return typeof value === 'number' && Number.isFinite(value) && value >= 0 && value <= 100 }
/** @param {string} code @returns {ArtifactsProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: ArtifactsProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.artifacts)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (typeof value.runtime.sequence !== 'number' || !Number.isSafeInteger(value.runtime.sequence) || value.runtime.sequence < 0) return { ok: false, code: 'INVALID_SEQUENCE' }
  const artifacts = value.artifacts; const artifactError = checkFields(artifacts, ARTIFACT_FIELDS); if (artifactError) return { ok: false, code: artifactError }
  if (!isOpaqueId(artifacts.artifactId) || !isOpaqueId(artifacts.sessionId) || typeof artifacts.readiness !== 'string' || !ARTIFACT_READINESS.has(artifacts.readiness) || typeof artifacts.state !== 'string' || !ARTIFACT_STATES.has(artifacts.state) || !isProgress(artifacts.progress) || typeof artifacts.kind !== 'string' || !ARTIFACT_KINDS.has(artifacts.kind) || typeof artifacts.sizeBucket !== 'string' || !ARTIFACT_SIZE_BUCKETS.has(artifacts.sizeBucket) || typeof artifacts.errorCode !== 'string' || !ARTIFACT_ERROR_CODES.has(artifacts.errorCode)) return { ok: false, code: 'INVALID_ARTIFACTS' }
  return { ok: true, value: /** @type {ArtifactsProjectionInput} */ ({ artifacts: { readiness: artifacts.readiness, artifactId: artifacts.artifactId, sessionId: artifacts.sessionId, state: artifacts.state, progress: artifacts.progress, kind: artifacts.kind, sizeBucket: artifacts.sizeBucket, errorCode: artifacts.errorCode }, runtime: value.runtime }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {ArtifactsProjection | null} previous @param {unknown} candidate @returns {ArtifactsProjectionResult} */
export function applyArtifactsProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { artifacts: parsed.value.artifacts, freshness: { sequence }, identity, schemaVersion: ARTIFACTS_PROJECTION_SCHEMA_VERSION } }
}
