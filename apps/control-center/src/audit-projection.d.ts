export const AUDIT_PROJECTION_SCHEMA_VERSION: 'control-center.audit-projection.v1'

export type ReceiptStatus = 'fail' | 'pass' | 'pending' | 'recovered' | 'retrying' | 'stale'

export interface AuditReceipt {
  id: string
  capability: string
  status: ReceiptStatus
  timestampSummary: string
  hashPrefix?: string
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

export interface AuditProjectionInput {
  receipts: AuditReceipt[]
  runtime: RuntimeReadinessEnvelope
}

export interface AuditProjection {
  schemaVersion: typeof AUDIT_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  receipts: AuditReceipt[]
}

export type AuditProjectionResult =
  | { ok: true, value: AuditProjection }
  | { ok: false, error: { code: string } }

export function applyAuditProjection(
  previous: AuditProjection | null,
  candidate: unknown
): AuditProjectionResult
