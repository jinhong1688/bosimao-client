export const CRON_PROJECTION_SCHEMA_VERSION: 'control-center.cron-projection.v1'

export type SchedulerStatus = 'failed' | 'pending' | 'ready' | 'unavailable'
export type SchedulerOperation = 'created' | 'failed' | 'idle' | 'pausing' | 'paused' | 'creating'
export type CronJobStatus = 'active' | 'paused'

export interface CronJob {
  id: string
  label: string
  schedule: string
  status: CronJobStatus
}

export interface SchedulerState {
  status: SchedulerStatus
  operation: SchedulerOperation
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

export interface CronProjectionInput {
  jobs: CronJob[]
  runtime: RuntimeReadinessEnvelope
  scheduler: SchedulerState
}

export interface CronProjection {
  schemaVersion: typeof CRON_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  jobs: CronJob[]
  scheduler: SchedulerState
}

export type CronProjectionResult =
  | { ok: true; value: CronProjection }
  | { ok: false; error: { code: string } }

export function applyCronProjection(
  previous: CronProjection | null,
  candidate: unknown
): CronProjectionResult
