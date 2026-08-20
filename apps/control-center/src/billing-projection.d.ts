export const BILLING_PROJECTION_SCHEMA_VERSION: 'control-center.billing-projection.v1'

export type BillingSummaryStatus =
  | 'active'
  | 'empty'
  | 'failed'
  | 'pending'
  | 'ready'
  | 'recovered'
  | 'retrying'
  | 'unavailable'

export type BillingSettlementStatus =
  | 'ambiguous'
  | 'auto-reload'
  | 'balance'
  | 'cancelled'
  | 'confirmation'
  | 'idle'
  | 'loading'
  | 'portal'
  | 'recovered'
  | 'refusal'
  | 'retrying'
  | 'success'
  | 'usage'

export type BillingIdempotencyStatus =
  | 'ambiguous'
  | 'cancelled'
  | 'confirmed'
  | 'not-started'
  | 'pending'
  | 'recovered'
  | 'retrying'

export interface BillingSummary {
  status: BillingSummaryStatus
  summary: string
}

export interface BillingBalance {
  status: BillingSummaryStatus
  amount: string
  currency: string
}

export interface BillingSettlement {
  status: BillingSettlementStatus
  idempotencyStatus: BillingIdempotencyStatus
}

export interface RuntimeIdentity {
  connectionId: string
  profileId: string
  projectId?: string
  runtimeSessionId?: string
  storedSessionId?: string
}

export interface RuntimeReadinessEnvelope {
  identity: RuntimeIdentity
  protocolVersion: 1
  sequence: number
}

export interface BillingProjectionInput {
  balance: BillingBalance
  plan: BillingSummary
  runtime: RuntimeReadinessEnvelope
  settlement: BillingSettlement
  usage: BillingSummary
}

export interface BillingProjection {
  schemaVersion: typeof BILLING_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  balance: BillingBalance
  plan: BillingSummary
  settlement: BillingSettlement
  usage: BillingSummary
}

export type BillingProjectionResult =
  | { ok: true; value: BillingProjection }
  | { ok: false; error: { code: string } }

export function applyBillingProjection(
  previous: BillingProjection | null,
  candidate: unknown
): BillingProjectionResult
