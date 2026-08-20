export const TERMINAL_PROJECTION_SCHEMA_VERSION: 'control-center.terminal-projection.v1'

export type TerminalReadiness = 'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'
export type TerminalState = 'failed' | 'idle' | 'recovering' | 'recovered' | 'running' | 'starting'
export type TerminalErrorCode = 'denied' | 'none' | 'timed-out' | 'unavailable'

export interface TerminalSummary {
  readiness: TerminalReadiness
  sessionId: string
  state: TerminalState
  progress: number
  errorCode: TerminalErrorCode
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

export interface TerminalProjectionInput {
  runtime: RuntimeReadinessEnvelope
  terminal: TerminalSummary
}

export interface TerminalProjection {
  schemaVersion: typeof TERMINAL_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  terminal: TerminalSummary
}

export type TerminalProjectionResult =
  | { ok: true; value: TerminalProjection }
  | { ok: false; error: { code: string } }

export function applyTerminalProjection(
  previous: TerminalProjection | null,
  candidate: unknown
): TerminalProjectionResult
