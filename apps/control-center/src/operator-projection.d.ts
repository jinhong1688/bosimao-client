export const OPERATOR_PROJECTION_SCHEMA_VERSION: 'control-center.operator-projection.v1'

export type OperatorAvailability = 'backend_pending' | 'failed' | 'ready' | 'unavailable'
export type GatewayReadiness = 'connecting' | 'disconnected' | 'error' | 'idle' | 'ready' | 'reconnecting'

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

export interface OperatorProjectionInput {
  gateway: { readiness: GatewayReadiness }
  runtime: RuntimeReadinessEnvelope
}

export interface OperatorProjection {
  availability: OperatorAvailability
  freshness: { sequence: number }
  health: {
    gatewayReadiness: GatewayReadiness
    runtimeReadiness: OperatorAvailability
  }
  identity: RuntimeIdentity
  profile: { state: 'bound' }
  schemaVersion: typeof OPERATOR_PROJECTION_SCHEMA_VERSION
}

export type OperatorProjectionResult =
  | { ok: true; value: OperatorProjection }
  | { ok: false; error: { code: string } }

export function applyOperatorProjection(
  previous: OperatorProjection | null,
  candidate: unknown
): OperatorProjectionResult
