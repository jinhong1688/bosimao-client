export const CAPABILITIES_PROJECTION_SCHEMA_VERSION: 'control-center.capabilities-projection.v1'

export type CapabilityAvailability = 'available' | 'failed' | 'pending' | 'unavailable'

export interface CapabilityStatus {
  id: string
  availability: CapabilityAvailability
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

export interface CapabilitiesProjectionInput {
  capabilities: CapabilityStatus[]
  runtime: RuntimeReadinessEnvelope
}

export interface CapabilitiesProjection {
  schemaVersion: typeof CAPABILITIES_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  capabilities: CapabilityStatus[]
}

export type CapabilitiesProjectionResult =
  | { ok: true; value: CapabilitiesProjection }
  | { ok: false; error: { code: string } }

export function applyCapabilitiesProjection(
  previous: CapabilitiesProjection | null,
  candidate: unknown
): CapabilitiesProjectionResult
