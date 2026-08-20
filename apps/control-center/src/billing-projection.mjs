// @ts-check

/** Local UI schema, not a runtime wire version. */
export const BILLING_PROJECTION_SCHEMA_VERSION = 'control-center.billing-projection.v1'

const RUNTIME_READINESS_PROTOCOL_VERSION = 1
const SENSITIVE_FIELDS = new Set(['api_key', 'authHeader', 'cardNumber', 'cookie', 'paymentToken', 'rawConfig', 'raw_prompt', 'raw_tool_args', 'soul', 'stack_trace', 'token'])
const INPUT_FIELDS = new Set(['balance', 'plan', 'runtime', 'settlement', 'usage'])
const RUNTIME_FIELDS = new Set(['identity', 'protocolVersion', 'sequence'])
const IDENTITY_FIELDS = new Set(['connectionId', 'profileId', 'projectId', 'runtimeSessionId', 'storedSessionId'])
const SUMMARY_FIELDS = new Set(['status', 'summary'])
const BALANCE_FIELDS = new Set(['amount', 'currency', 'status'])
const SETTLEMENT_FIELDS = new Set(['idempotencyStatus', 'status'])
/** @type {Set<string>} */
const SUMMARY_STATUSES = new Set(['active', 'empty', 'failed', 'pending', 'ready', 'recovered', 'retrying', 'unavailable'])
/** @type {Set<string>} */
const SETTLEMENT_STATUSES = new Set(['ambiguous', 'auto-reload', 'balance', 'cancelled', 'confirmation', 'idle', 'loading', 'portal', 'recovered', 'refusal', 'retrying', 'success', 'usage'])
/** @type {Set<string>} */
const IDEMPOTENCY_STATUSES = new Set(['ambiguous', 'cancelled', 'confirmed', 'not-started', 'pending', 'recovered', 'retrying'])

/** @typedef {{ status: string, summary: string }} BillingSummary */
/** @typedef {{ status: string, amount: string, currency: string }} BillingBalance */
/** @typedef {{ status: string, idempotencyStatus: string }} BillingSettlement */
/** @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} RuntimeIdentity */
/** @typedef {{ identity: RuntimeIdentity, protocolVersion: 1, sequence: number }} RuntimeReadinessEnvelope */
/** @typedef {{ balance: BillingBalance, plan: BillingSummary, runtime: RuntimeReadinessEnvelope, settlement: BillingSettlement, usage: BillingSummary }} BillingProjectionInput */
/** @typedef {{ schemaVersion: string, identity: RuntimeIdentity, freshness: { sequence: number }, balance: BillingBalance, plan: BillingSummary, settlement: BillingSettlement, usage: BillingSummary }} BillingProjection */
/** @typedef {{ ok: true, value: BillingProjection } | { ok: false, error: { code: string } }} BillingProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }
/** @param {unknown} value @param {number} maxLength @returns {value is string} */
function isText(value, maxLength) { return typeof value === 'string' && value.trim().length > 0 && value.length <= maxLength }
/** @param {unknown} value */
function isSequence(value) { return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0 }
/** @param {string} code @returns {BillingProjectionResult} */
function failure(code) { return { ok: false, error: { code } } }
/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function checkFields(value, allowed) { for (const key of Object.keys(value)) { if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'; if (!allowed.has(key)) return 'UNKNOWN_FIELD' } return null }

/** @param {unknown} value @returns {{ ok: true, value: BillingProjectionInput } | { ok: false, code: string }} */
function parseInput(value) {
  if (!isObject(value)) return { ok: false, code: 'INVALID_FRAME' }
  const rootError = checkFields(value, INPUT_FIELDS); if (rootError) return { ok: false, code: rootError }
  if (!isObject(value.runtime) || !isObject(value.plan) || !isObject(value.usage) || !isObject(value.balance) || !isObject(value.settlement)) return { ok: false, code: 'INVALID_FRAME' }
  const runtimeError = checkFields(value.runtime, RUNTIME_FIELDS); if (runtimeError) return { ok: false, code: runtimeError }
  if (!isObject(value.runtime.identity)) return { ok: false, code: 'INVALID_IDENTITY' }
  const identityError = checkFields(value.runtime.identity, IDENTITY_FIELDS); if (identityError) return { ok: false, code: identityError }
  const identity = value.runtime.identity
  if (!isText(identity.profileId, 512) || !isText(identity.connectionId, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  for (const optional of [identity.projectId, identity.runtimeSessionId, identity.storedSessionId]) if (optional !== undefined && !isText(optional, 512)) return { ok: false, code: 'INVALID_IDENTITY' }
  if (value.runtime.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) return { ok: false, code: 'PROTOCOL_MISMATCH' }
  if (!isSequence(value.runtime.sequence)) return { ok: false, code: 'INVALID_SEQUENCE' }
  /** @param {unknown} candidate @returns {{ ok: true, value: BillingSummary } | { ok: false, code: string }} */
  const parseSummary = candidate => { if (!isObject(candidate)) return { ok: false, code: 'INVALID_SUMMARY' }; const fieldError = checkFields(candidate, SUMMARY_FIELDS); if (fieldError) return { ok: false, code: fieldError }; if (typeof candidate.status !== 'string' || !SUMMARY_STATUSES.has(candidate.status) || !isText(candidate.summary, 512)) return { ok: false, code: 'INVALID_SUMMARY' }; return { ok: true, value: { status: candidate.status, summary: candidate.summary } } }
  const plan = parseSummary(value.plan); if (!plan.ok) return plan
  const usage = parseSummary(value.usage); if (!usage.ok) return usage
  const balance = value.balance; const balanceError = checkFields(balance, BALANCE_FIELDS); if (balanceError) return { ok: false, code: balanceError }
  if (typeof balance.status !== 'string' || !SUMMARY_STATUSES.has(balance.status) || !/^(0|[1-9]\d*)(\.\d{2})?$/.test(String(balance.amount)) || typeof balance.currency !== 'string' || !/^[A-Z]{3}$/.test(balance.currency)) return { ok: false, code: 'INVALID_BALANCE' }
  const settlement = value.settlement; const settlementError = checkFields(settlement, SETTLEMENT_FIELDS); if (settlementError) return { ok: false, code: settlementError }
  if (typeof settlement.status !== 'string' || !SETTLEMENT_STATUSES.has(settlement.status) || typeof settlement.idempotencyStatus !== 'string' || !IDEMPOTENCY_STATUSES.has(settlement.idempotencyStatus)) return { ok: false, code: 'INVALID_SETTLEMENT' }
  return { ok: true, value: /** @type {BillingProjectionInput} */ ({ balance: { status: balance.status, amount: String(balance.amount), currency: balance.currency }, plan: plan.value, runtime: value.runtime, settlement: { status: settlement.status, idempotencyStatus: settlement.idempotencyStatus }, usage: usage.value }) }
}

/** @param {RuntimeIdentity} left @param {RuntimeIdentity} right */
function identityMismatch(left, right) { if (left.profileId !== right.profileId) return 'PROFILE_MISMATCH'; if (left.connectionId !== right.connectionId) return 'CONNECTION_MISMATCH'; return null }

/** @param {BillingProjection | null} previous @param {unknown} candidate @returns {BillingProjectionResult} */
export function applyBillingProjection(previous, candidate) {
  const parsed = parseInput(candidate); if (!parsed.ok) return failure(parsed.code)
  const { identity, sequence } = parsed.value.runtime; const mismatch = previous ? identityMismatch(previous.identity, identity) : null
  if (mismatch) return failure(mismatch); if (previous && sequence <= previous.freshness.sequence) return failure('STALE_EVENT')
  return { ok: true, value: { balance: parsed.value.balance, freshness: { sequence }, identity, plan: parsed.value.plan, schemaVersion: BILLING_PROJECTION_SCHEMA_VERSION, settlement: parsed.value.settlement, usage: parsed.value.usage } }
}
