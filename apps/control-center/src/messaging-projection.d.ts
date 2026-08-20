export const MESSAGING_PROJECTION_SCHEMA_VERSION: 'control-center.messaging-projection.v1'

export type MessagingPlatformStatus = 'connected' | 'disconnected' | 'failed' | 'pending'
export type PairingState = 'expired' | 'locked' | 'malformed' | 'paired' | 'pending' | 'unpaired'
export type DeliveryState = 'failed' | 'idle' | 'recovered' | 'retrying'

export interface MessagingPlatform {
  id: string
  label: string
  status: MessagingPlatformStatus
  pairing: PairingState
  delivery: DeliveryState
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

export interface MessagingProjectionInput {
  platforms: MessagingPlatform[]
  runtime: RuntimeReadinessEnvelope
}

export interface MessagingProjection {
  schemaVersion: typeof MESSAGING_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  platforms: MessagingPlatform[]
}

export type MessagingProjectionResult =
  | { ok: true, value: MessagingProjection }
  | { ok: false, error: { code: string } }

export function applyMessagingProjection(
  previous: MessagingProjection | null,
  candidate: unknown
): MessagingProjectionResult
