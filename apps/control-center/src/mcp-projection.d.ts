export const MCP_PROJECTION_SCHEMA_VERSION: 'control-center.mcp-projection.v1'

export type McpServerStatus = 'connected' | 'disconnected' | 'failed' | 'loading' | 'recovered' | 'reloading' | 'unavailable'

export interface McpServer {
  id: string
  label: string
  status: McpServerStatus
  capabilitySummary: string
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

export interface McpProjectionInput {
  runtime: RuntimeReadinessEnvelope
  servers: McpServer[]
}

export interface McpProjection {
  schemaVersion: typeof MCP_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  servers: McpServer[]
}

export type McpProjectionResult =
  | { ok: true, value: McpProjection }
  | { ok: false, error: { code: string } }

export function applyMcpProjection(
  previous: McpProjection | null,
  candidate: unknown
): McpProjectionResult
