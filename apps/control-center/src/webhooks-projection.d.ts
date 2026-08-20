export const WEBHOOKS_PROJECTION_SCHEMA_VERSION: 'control-center.webhooks-projection.v1'

export type WebhookStatus = 'active' | 'creating' | 'deleting' | 'failed' | 'invalid' | 'recovered' | 'retrying' | 'updating'

export interface Webhook {
  id: string
  label: string
  status: WebhookStatus
  eventSummary: string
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

export interface WebhooksProjectionInput {
  runtime: RuntimeReadinessEnvelope
  webhooks: Webhook[]
}

export interface WebhooksProjection {
  schemaVersion: typeof WEBHOOKS_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  webhooks: Webhook[]
}

export type WebhooksProjectionResult =
  | { ok: true, value: WebhooksProjection }
  | { ok: false, error: { code: string } }

export function applyWebhooksProjection(
  previous: WebhooksProjection | null,
  candidate: unknown
): WebhooksProjectionResult
