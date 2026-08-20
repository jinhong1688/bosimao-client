export const PROVIDERS_PROJECTION_SCHEMA_VERSION: 'control-center.providers-projection.v1'

export type ProviderStatus = 'configured' | 'failed' | 'pending' | 'recovered' | 'retrying' | 'unavailable'

export interface Provider {
  id: string
  label: string
  status: ProviderStatus
  modelLabel: string
  healthSummary: string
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

export interface ProvidersProjectionInput {
  providers: Provider[]
  runtime: RuntimeReadinessEnvelope
}

export interface ProvidersProjection {
  schemaVersion: typeof PROVIDERS_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  providers: Provider[]
}

export type ProvidersProjectionResult =
  | { ok: true, value: ProvidersProjection }
  | { ok: false, error: { code: string } }

export function applyProvidersProjection(
  previous: ProvidersProjection | null,
  candidate: unknown
): ProvidersProjectionResult
