export const ARTIFACTS_PROJECTION_SCHEMA_VERSION: 'control-center.artifacts-projection.v1'

export type ArtifactReadiness = 'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'
export type ArtifactState = 'failed' | 'idle' | 'loading' | 'recovering' | 'recovered' | 'reviewing'
export type ArtifactKind = 'document' | 'image' | 'spreadsheet' | 'text'
export type ArtifactSizeBucket = 'empty' | 'small' | 'medium' | 'large'
export type ArtifactErrorCode = 'missing' | 'none' | 'stale' | 'unavailable'

export interface ArtifactSummary {
  readiness: ArtifactReadiness
  artifactId: string
  sessionId: string
  state: ArtifactState
  progress: number
  kind: ArtifactKind
  sizeBucket: ArtifactSizeBucket
  errorCode: ArtifactErrorCode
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

export interface ArtifactsProjectionInput {
  artifacts: ArtifactSummary
  runtime: RuntimeReadinessEnvelope
}

export interface ArtifactsProjection {
  schemaVersion: typeof ARTIFACTS_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  artifacts: ArtifactSummary
}

export type ArtifactsProjectionResult =
  | { ok: true; value: ArtifactsProjection }
  | { ok: false; error: { code: string } }

export function applyArtifactsProjection(
  previous: ArtifactsProjection | null,
  candidate: unknown
): ArtifactsProjectionResult
