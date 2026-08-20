export const COMMAND_CENTER_PROJECTION_SCHEMA_VERSION: 'control-center.command-center-projection.v1'

export type CommandCenterSectionStatus = 'empty' | 'failed' | 'pending' | 'ready' | 'recovered' | 'retrying' | 'unavailable'

export interface CommandCenterSection {
  status: CommandCenterSectionStatus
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

export interface CommandCenterProjectionInput {
  logs: CommandCenterSection
  maintenance: CommandCenterSection
  runtime: RuntimeReadinessEnvelope
  system: CommandCenterSection
  usage: CommandCenterSection
}

export interface CommandCenterProjection {
  schemaVersion: typeof COMMAND_CENTER_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  logs: CommandCenterSection
  maintenance: CommandCenterSection
  system: CommandCenterSection
  usage: CommandCenterSection
}

export type CommandCenterProjectionResult =
  | { ok: true, value: CommandCenterProjection }
  | { ok: false, error: { code: string } }

export function applyCommandCenterProjection(
  previous: CommandCenterProjection | null,
  candidate: unknown
): CommandCenterProjectionResult
