export const AGENTS_PROJECTION_SCHEMA_VERSION: 'control-center.agents-projection.v1'

export type AgentTaskStatus = 'active' | 'failed' | 'interrupted' | 'reclaimed' | 'reconciled' | 'running'

export interface AgentTask {
  id: string
  label: string
  status: AgentTaskStatus
  parentId?: string
  summary?: string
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

export interface AgentsProjectionInput {
  runtime: RuntimeReadinessEnvelope
  tasks: AgentTask[]
}

export interface AgentsProjection {
  schemaVersion: typeof AGENTS_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  tasks: AgentTask[]
}

export type AgentsProjectionResult =
  | { ok: true, value: AgentsProjection }
  | { ok: false, error: { code: string } }

export function applyAgentsProjection(
  previous: AgentsProjection | null,
  candidate: unknown
): AgentsProjectionResult
