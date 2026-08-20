export const PROFILES_PROJECTION_SCHEMA_VERSION: 'control-center.profiles-projection.v1'

export type ProfileStatus = 'active' | 'create-failed' | 'create-invalid' | 'creating' | 'deleting' | 'ready' | 'recovered' | 'switching'

export interface Profile {
  id: string
  label: string
  status: ProfileStatus
  isActive: boolean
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

export interface ProfilesProjectionInput {
  profiles: Profile[]
  runtime: RuntimeReadinessEnvelope
}

export interface ProfilesProjection {
  schemaVersion: typeof PROFILES_PROJECTION_SCHEMA_VERSION
  identity: RuntimeIdentity
  freshness: { sequence: number }
  profiles: Profile[]
}

export type ProfilesProjectionResult =
  | { ok: true, value: ProfilesProjection }
  | { ok: false, error: { code: string } }

export function applyProfilesProjection(
  previous: ProfilesProjection | null,
  candidate: unknown
): ProfilesProjectionResult
