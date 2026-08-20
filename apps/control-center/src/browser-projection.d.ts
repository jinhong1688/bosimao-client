export const BROWSER_PROJECTION_SCHEMA_VERSION: 'control-center.browser-projection.v1'

export type BrowserReadiness = 'failed' | 'pending' | 'ready' | 'recovered' | 'unavailable'
export type BrowserState = 'failed' | 'idle' | 'navigating' | 'recovering' | 'recovered' | 'starting'
export type BrowserErrorCode = 'denied' | 'none' | 'ssrf-blocked' | 'timed-out' | 'unavailable'

export interface BrowserSummary {
  readiness: BrowserReadiness
  sessionId: string
  state: BrowserState
  progress: number
  errorCode: BrowserErrorCode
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

export interface BrowserProjectionInput {
  browser: BrowserSummary
  runtime: RuntimeReadinessEnvelope
}

export interface BrowserProjection {
  schemaVersion: typeof BROWSER_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  browser: BrowserSummary
}

export type BrowserProjectionResult =
  | { ok: true; value: BrowserProjection }
  | { ok: false; error: { code: string } }

export function applyBrowserProjection(
  previous: BrowserProjection | null,
  candidate: unknown
): BrowserProjectionResult
