export const CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION = 1 as const

export type ControlCenterSnapshotEventType =
  | 'control-center.messaging.snapshot.v1'
  | 'control-center.webhooks.snapshot.v1'

export type ControlCenterSnapshotProjectionReason =
  | 'connection_mismatch'
  | 'identity_mismatch'
  | 'invalid_identity'
  | 'invalid_payload'
  | 'invalid_sequence'
  | 'profile_mismatch'
  | 'protocol_mismatch'
  | 'stale_event'
  | 'unsupported_event'

export interface ControlCenterSnapshotIdentity {
  connectionId: string
  profileId: string
  projectId?: string
  runtimeSessionId?: string
  storedSessionId?: string
}

export interface ControlCenterSnapshotCursor {
  identity: ControlCenterSnapshotIdentity
  sequence: number
}

export interface ControlCenterSnapshotEvent {
  connection_id?: unknown
  profile_id?: unknown
  project_id?: unknown
  protocol_version?: unknown
  runtime_session_id?: unknown
  sequence?: unknown
  stored_session_id?: unknown
  type?: unknown
  payload?: unknown
}

export interface MessagingPlatformProjection {
  displayName?: string
  enabled?: boolean
  lastEventAt?: string
  pendingCount?: number
  platformId: string
  sessionCount?: number
  status?: SnapshotStatus
}

export interface WebhookProjection {
  deliveryCount?: number
  displayName?: string
  enabled?: boolean
  failureCount?: number
  lastDeliveryAt?: string
  status?: SnapshotStatus
  webhookId: string
}

export type SnapshotStatus = 'connected' | 'connecting' | 'disabled' | 'disconnected' | 'error' | 'unknown'

export type ControlCenterSnapshotProjection =
  | {
      connectionId: string
      profileId: string
      projectId?: string
      protocolVersion: typeof CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION
      runtimeSessionId?: string
      sequence: number
      storedSessionId?: string
      type: 'control-center.messaging.snapshot.v1'
      payload: { platforms: MessagingPlatformProjection[] }
    }
  | {
      connectionId: string
      profileId: string
      projectId?: string
      protocolVersion: typeof CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION
      runtimeSessionId?: string
      sequence: number
      storedSessionId?: string
      type: 'control-center.webhooks.snapshot.v1'
      payload: { webhooks: WebhookProjection[] }
    }

export type ControlCenterSnapshotProjectionResult =
  | {
      accepted: true
      cursor: ControlCenterSnapshotCursor
      projection: ControlCenterSnapshotProjection
    }
  | {
      accepted: false
      reason: ControlCenterSnapshotProjectionReason
    }

const MAX_ID_LENGTH = 512
const TOP_LEVEL_KEYS = new Set([
  'connection_id',
  'profile_id',
  'project_id',
  'protocol_version',
  'runtime_session_id',
  'sequence',
  'stored_session_id',
  'type',
  'payload'
])
const MESSAGING_PAYLOAD_KEYS = new Set(['platforms'])
const WEBHOOK_PAYLOAD_KEYS = new Set(['webhooks'])
const PLATFORM_KEYS = new Set([
  'display_name',
  'enabled',
  'last_event_at',
  'pending_count',
  'platform_id',
  'session_count',
  'status'
])
const WEBHOOK_KEYS = new Set([
  'delivery_count',
  'display_name',
  'enabled',
  'failure_count',
  'last_delivery_at',
  'status',
  'webhook_id'
])
const SNAPSHOT_STATUSES = new Set<SnapshotStatus>([
  'connected',
  'connecting',
  'disabled',
  'disconnected',
  'error',
  'unknown'
])

function reject(reason: ControlCenterSnapshotProjectionReason): ControlCenterSnapshotProjectionResult {
  return { accepted: false, reason }
}

function hasOnlyKeys(value: Record<string, unknown>, allowed: Set<string>): boolean {
  return Object.keys(value).every(key => allowed.has(key))
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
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

function isNonNegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isOptionalBoolean(value: unknown): value is boolean | undefined {
  return value === undefined || typeof value === 'boolean'
}

function isOptionalString(value: unknown): value is string | undefined {
  return value === undefined || typeof value === 'string'
}

function isOptionalStatus(value: unknown): value is SnapshotStatus | undefined {
  return value === undefined || (typeof value === 'string' && SNAPSHOT_STATUSES.has(value as SnapshotStatus))
}

function projectBase(
  event: ControlCenterSnapshotEvent,
  cursor: ControlCenterSnapshotCursor
): ControlCenterSnapshotProjectionResult | null {
  if (!isRecord(event) || !hasOnlyKeys(event, TOP_LEVEL_KEYS)) {
    return reject('invalid_payload')
  }

  if (
    event.protocol_version !== CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION ||
    event.profile_id === undefined ||
    event.connection_id === undefined ||
    event.sequence === undefined
  ) {
    return reject('protocol_mismatch')
  }

  if (
    !isIdentityPart(event.profile_id) ||
    !isIdentityPart(event.connection_id) ||
    !isOptionalIdentityPart(event.runtime_session_id) ||
    !isOptionalIdentityPart(event.stored_session_id) ||
    !isOptionalIdentityPart(event.project_id)
  ) {
    return reject('invalid_identity')
  }

  if (event.profile_id !== cursor.identity.profileId) {
    return reject('profile_mismatch')
  }

  if (event.connection_id !== cursor.identity.connectionId) {
    return reject('connection_mismatch')
  }

  if (
    (event.runtime_session_id !== undefined &&
      cursor.identity.runtimeSessionId !== undefined &&
      event.runtime_session_id !== cursor.identity.runtimeSessionId) ||
    (event.stored_session_id !== undefined &&
      cursor.identity.storedSessionId !== undefined &&
      event.stored_session_id !== cursor.identity.storedSessionId) ||
    (event.project_id !== undefined &&
      cursor.identity.projectId !== undefined &&
      event.project_id !== cursor.identity.projectId)
  ) {
    return reject('identity_mismatch')
  }

  if (!isSequence(event.sequence)) {
    return reject('invalid_sequence')
  }

  if (event.sequence <= cursor.sequence) {
    return reject('stale_event')
  }

  return null
}

function projectPlatformSummary(value: unknown): MessagingPlatformProjection | null {
  if (!isRecord(value) || !hasOnlyKeys(value, PLATFORM_KEYS) || !isIdentityPart(value.platform_id)) {
    return null
  }

  if (
    !isOptionalString(value.display_name) ||
    !isOptionalBoolean(value.enabled) ||
    !isOptionalString(value.last_event_at) ||
    !isOptionalStatus(value.status) ||
    (value.session_count !== undefined && !isNonNegativeInteger(value.session_count)) ||
    (value.pending_count !== undefined && !isNonNegativeInteger(value.pending_count))
  ) {
    return null
  }

  return {
    ...(value.display_name === undefined ? {} : { displayName: value.display_name }),
    ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
    ...(value.last_event_at === undefined ? {} : { lastEventAt: value.last_event_at }),
    ...(value.pending_count === undefined ? {} : { pendingCount: value.pending_count }),
    platformId: value.platform_id,
    ...(value.session_count === undefined ? {} : { sessionCount: value.session_count }),
    ...(value.status === undefined ? {} : { status: value.status })
  }
}

function projectWebhookSummary(value: unknown): WebhookProjection | null {
  if (!isRecord(value) || !hasOnlyKeys(value, WEBHOOK_KEYS) || !isIdentityPart(value.webhook_id)) {
    return null
  }

  if (
    !isOptionalString(value.display_name) ||
    !isOptionalBoolean(value.enabled) ||
    !isOptionalString(value.last_delivery_at) ||
    !isOptionalStatus(value.status) ||
    (value.delivery_count !== undefined && !isNonNegativeInteger(value.delivery_count)) ||
    (value.failure_count !== undefined && !isNonNegativeInteger(value.failure_count))
  ) {
    return null
  }

  return {
    ...(value.delivery_count === undefined ? {} : { deliveryCount: value.delivery_count }),
    ...(value.display_name === undefined ? {} : { displayName: value.display_name }),
    ...(value.enabled === undefined ? {} : { enabled: value.enabled }),
    ...(value.failure_count === undefined ? {} : { failureCount: value.failure_count }),
    ...(value.last_delivery_at === undefined ? {} : { lastDeliveryAt: value.last_delivery_at }),
    ...(value.status === undefined ? {} : { status: value.status }),
    webhookId: value.webhook_id
  }
}

function projectIdentity(event: ControlCenterSnapshotEvent): Omit<ControlCenterSnapshotProjection, 'payload' | 'type'> {
  return {
    connectionId: event.connection_id as string,
    profileId: event.profile_id as string,
    ...(event.project_id === undefined ? {} : { projectId: event.project_id as string }),
    protocolVersion: CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION,
    ...(event.runtime_session_id === undefined ? {} : { runtimeSessionId: event.runtime_session_id as string }),
    sequence: event.sequence as number,
    ...(event.stored_session_id === undefined ? {} : { storedSessionId: event.stored_session_id as string })
  }
}

export function projectControlCenterSnapshotEvent(
  event: ControlCenterSnapshotEvent,
  cursor: ControlCenterSnapshotCursor
): ControlCenterSnapshotProjectionResult {
  const baseFailure = projectBase(event, cursor)

  if (baseFailure) {
    return baseFailure
  }

  if (event.type !== 'control-center.messaging.snapshot.v1' && event.type !== 'control-center.webhooks.snapshot.v1') {
    return reject('unsupported_event')
  }

  if (!isRecord(event.payload)) {
    return reject('invalid_payload')
  }

  if (event.type === 'control-center.messaging.snapshot.v1') {
    if (!hasOnlyKeys(event.payload, MESSAGING_PAYLOAD_KEYS) || !Array.isArray(event.payload.platforms)) {
      return reject('invalid_payload')
    }

    const platforms = event.payload.platforms.map(projectPlatformSummary)
    if (platforms.some(platform => platform === null)) {
      return reject('invalid_payload')
    }

    return {
      accepted: true,
      cursor: { identity: cursor.identity, sequence: event.sequence as number },
      projection: {
        ...projectIdentity(event),
        type: event.type,
        payload: { platforms: platforms as MessagingPlatformProjection[] }
      }
    }
  }

  if (!hasOnlyKeys(event.payload, WEBHOOK_PAYLOAD_KEYS) || !Array.isArray(event.payload.webhooks)) {
    return reject('invalid_payload')
  }

  const webhooks = event.payload.webhooks.map(projectWebhookSummary)
  if (webhooks.some(webhook => webhook === null)) {
    return reject('invalid_payload')
  }

  return {
    accepted: true,
    cursor: { identity: cursor.identity, sequence: event.sequence as number },
    projection: {
      ...projectIdentity(event),
      type: event.type,
      payload: { webhooks: webhooks as WebhookProjection[] }
    }
  }
}
