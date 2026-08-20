export const UPDATES_PROJECTION_SCHEMA_VERSION: 'control-center.updates-projection.v1'

export type UpdateOperationStatus = 'idle' | 'update-in-progress' | 'update-success' | 'update-failure' | 'repair-pending' | 'repair-success' | 'repair-failure' | 'rollback-pending' | 'rollback-success' | 'rollback-failure' | 'recovery'

export interface VersionSummary {
  version: string
  summary: string
}

export interface UpdateOperation {
  status: UpdateOperationStatus
  progress: number
  summary: string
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

export interface UpdatesProjectionInput {
  available: VersionSummary
  current: VersionSummary
  lastKnownGood: VersionSummary
  operation: UpdateOperation
  runtime: RuntimeReadinessEnvelope
}

export interface UpdatesProjection {
  schemaVersion: typeof UPDATES_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  available: VersionSummary
  current: VersionSummary
  lastKnownGood: VersionSummary
  operation: UpdateOperation
}

export type UpdatesProjectionResult =
  | { ok: true, value: UpdatesProjection }
  | { ok: false, error: { code: string } }

export function applyUpdatesProjection(
  previous: UpdatesProjection | null,
  candidate: unknown
): UpdatesProjectionResult
