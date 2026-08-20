/**
 * Desktop-owned runtime contract layered over the additive Hermes gateway wire
 * fields. The b4f8 gateway does not yet send identity or sequence metadata, so
 * callers choose the compatibility validator explicitly instead of treating a
 * legacy event as an authenticated enriched event.
 */
export const RUNTIME_READINESS_PROTOCOL_VERSION = 1 as const

export type RuntimeContractErrorCode =
  | 'CONNECT_TIMEOUT'
  | 'CONNECTION_MISMATCH'
  | 'DURABLE_PROBE_FAILED'
  | 'INVALID_FRAME'
  | 'INVALID_IDENTITY'
  | 'INVALID_READY_EVENT'
  | 'INVALID_SEQUENCE'
  | 'PROFILE_MISMATCH'
  | 'PROTOCOL_MISMATCH'
  | 'READY_TIMEOUT'
  | 'SOCKET_CLOSED'
  | 'SOCKET_ERROR'
  | 'SOCKET_UNAVAILABLE'
  | 'STALE_EVENT'

export interface RuntimeContractError {
  code: RuntimeContractErrorCode
}

export type RuntimeContractResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: RuntimeContractError }

export interface RuntimeIdentity {
  connectionId: string
  profileId: string
  projectId?: string
  runtimeSessionId?: string
  storedSessionId?: string
}

export interface RuntimeReadinessEnvelope {
  identity: RuntimeIdentity
  protocolVersion: typeof RUNTIME_READINESS_PROTOCOL_VERSION
  sequence: number
}

/** Additive snake_case fields supplied by a future gateway wire version. */
export interface RuntimeEventEnvelope {
  connection_id?: unknown
  profile_id?: unknown
  project_id?: unknown
  protocol_version?: unknown
  runtime_session_id?: unknown
  sequence?: unknown
  stored_session_id?: unknown
}

export interface RuntimeEventCursor {
  identity: RuntimeIdentity
  sequence: number
}

const MAX_ID_LENGTH = 512

function failure<T>(code: RuntimeContractErrorCode): RuntimeContractResult<T> {
  return { ok: false, error: { code } }
}

function isIdentityPart(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID_LENGTH
}

function isOptionalIdentityPart(value: unknown): value is string | undefined {
  return value === undefined || isIdentityPart(value)
}

function isSequence(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

export function validateRuntimeReadinessEnvelope(value: unknown): RuntimeContractResult<RuntimeReadinessEnvelope> {
  if (!value || typeof value !== 'object') {
    return failure('INVALID_FRAME')
  }

  const envelope = value as Partial<RuntimeReadinessEnvelope>
  const identity = envelope.identity

  if (!identity || typeof identity !== 'object') {
    return failure('INVALID_IDENTITY')
  }

  if (
    !isIdentityPart(identity.profileId) ||
    !isIdentityPart(identity.connectionId) ||
    !isOptionalIdentityPart(identity.runtimeSessionId) ||
    !isOptionalIdentityPart(identity.storedSessionId) ||
    !isOptionalIdentityPart(identity.projectId)
  ) {
    return failure('INVALID_IDENTITY')
  }

  if (envelope.protocolVersion !== RUNTIME_READINESS_PROTOCOL_VERSION) {
    return failure('PROTOCOL_MISMATCH')
  }

  if (!isSequence(envelope.sequence)) {
    return failure('INVALID_SEQUENCE')
  }

  return { ok: true, value: envelope as RuntimeReadinessEnvelope }
}

/**
 * Validates the strict, enriched event contract. Missing identity/version/
 * sequence fields are rejected here; legacy b4f8 compatibility belongs only to
 * validateGatewayReadyIdentity during initial boot.
 */
export function validateRuntimeEvent(
  event: RuntimeEventEnvelope,
  cursor: RuntimeEventCursor
): RuntimeContractResult<RuntimeEventCursor> {
  if (
    event.protocol_version === undefined ||
    event.profile_id === undefined ||
    event.connection_id === undefined ||
    event.sequence === undefined
  ) {
    return failure('PROTOCOL_MISMATCH')
  }

  const identityResult = validateGatewayReadyIdentity(event, cursor.identity)
  if (identityResult.ok === false) {
    return { ok: false, error: identityResult.error }
  }

  if (!isSequence(event.sequence)) {
    return failure('INVALID_SEQUENCE')
  }

  if (event.sequence <= cursor.sequence) {
    return failure('STALE_EVENT')
  }

  return { ok: true, value: { identity: cursor.identity, sequence: event.sequence } }
}

/**
 * Accepts the b4f8 ready event when enriched fields are absent. When a gateway
 * adds a field, validate it immediately rather than accepting contradictory
 * identity metadata from the network boundary.
 */
export function validateGatewayReadyIdentity(
  event: RuntimeEventEnvelope,
  expected: RuntimeIdentity
): RuntimeContractResult<number> {
  if (event.protocol_version !== undefined && event.protocol_version !== RUNTIME_READINESS_PROTOCOL_VERSION) {
    return failure('PROTOCOL_MISMATCH')
  }

  if (event.profile_id !== undefined) {
    if (!isIdentityPart(event.profile_id)) {
      return failure('INVALID_IDENTITY')
    }
    if (event.profile_id !== expected.profileId) {
      return failure('PROFILE_MISMATCH')
    }
  }

  if (event.connection_id !== undefined) {
    if (!isIdentityPart(event.connection_id)) {
      return failure('INVALID_IDENTITY')
    }
    if (event.connection_id !== expected.connectionId) {
      return failure('CONNECTION_MISMATCH')
    }
  }

  if (event.runtime_session_id !== undefined && !isIdentityPart(event.runtime_session_id)) {
    return failure('INVALID_IDENTITY')
  }
  if (event.stored_session_id !== undefined && !isIdentityPart(event.stored_session_id)) {
    return failure('INVALID_IDENTITY')
  }
  if (event.project_id !== undefined && !isIdentityPart(event.project_id)) {
    return failure('INVALID_IDENTITY')
  }
  if (event.sequence !== undefined && !isSequence(event.sequence)) {
    return failure('INVALID_SEQUENCE')
  }

  return { ok: true, value: (event.sequence as number | undefined) ?? 0 }
}
