export const SKILLS_PROJECTION_SCHEMA_VERSION: 'control-center.skills-projection.v1'

export type SkillStatus = 'loading' | 'provenance-invalid' | 'ready' | 'recovered' | 'reloading' | 'unavailable'

export interface Skill {
  id: string
  label: string
  status: SkillStatus
  sourceSummary: string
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

export interface SkillsProjectionInput {
  runtime: RuntimeReadinessEnvelope
  skills: Skill[]
}

export interface SkillsProjection {
  schemaVersion: typeof SKILLS_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  skills: Skill[]
}

export type SkillsProjectionResult =
  | { ok: true, value: SkillsProjection }
  | { ok: false, error: { code: string } }

export function applySkillsProjection(
  previous: SkillsProjection | null,
  candidate: unknown
): SkillsProjectionResult
