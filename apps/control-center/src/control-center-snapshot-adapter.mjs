// @ts-check

import { mountAdminMessaging, mountAdminWebhooks } from './admin-view.mjs'
import { mountAdminCrew } from './crew-view.mjs'
import { applyMessagingProjection } from './messaging-projection.mjs'
import { applyWebhooksProjection } from './webhooks-projection.mjs'
import { applyCrewProjection } from './crew-projection.mjs'

export const CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION = 1
export const CONTROL_CENTER_MESSAGING_SNAPSHOT_EVENT_TYPE = 'control-center.messaging.snapshot.v1'
export const CONTROL_CENTER_WEBHOOKS_SNAPSHOT_EVENT_TYPE = 'control-center.webhooks.snapshot.v1'
export const CONTROL_CENTER_CREW_SNAPSHOT_EVENT_TYPE = 'control-center.crew.snapshot.v1'

const MAX_ID_LENGTH = 512
const MAX_EVENT_SUMMARY_LENGTH = 256
const TOP_LEVEL_FIELDS = new Set([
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
const MESSAGING_PAYLOAD_FIELDS = new Set(['platforms'])
const WEBHOOKS_PAYLOAD_FIELDS = new Set(['webhooks'])
const MESSAGING_PLATFORM_FIELDS = new Set([
  'display_name',
  'enabled',
  'last_event_at',
  'pending_count',
  'platform_id',
  'session_count',
  'status'
])
const WEBHOOK_FIELDS = new Set([
  'delivery_count',
  'display_name',
  'enabled',
  'failure_count',
  'last_delivery_at',
  'status',
  'webhook_id'
])
const SNAPSHOT_STATUSES = new Set(['connected', 'connecting', 'disabled', 'disconnected', 'error', 'unknown'])

/**
 * @typedef {'connection_mismatch' | 'identity_mismatch' | 'invalid_identity' | 'invalid_payload' | 'invalid_sequence' | 'profile_mismatch' | 'protocol_mismatch' | 'stale_event' | 'unsupported_event'} SnapshotProjectionReason
 * @typedef {{ connectionId: string, profileId: string, projectId?: string, runtimeSessionId?: string, storedSessionId?: string }} SnapshotIdentity
 * @typedef {{ identity: SnapshotIdentity, sequence: number }} SnapshotCursor
 * @typedef {{ accepted: false, reason: SnapshotProjectionReason }} RejectedSnapshotProjection
 * @typedef {{ accepted: true, cursor: SnapshotCursor, projectionResult: import('./messaging-projection.mjs').MessagingProjectionResult }} AcceptedMessagingProjection
 * @typedef {{ accepted: true, cursor: SnapshotCursor, projectionResult: import('./webhooks-projection.mjs').WebhooksProjectionResult }} AcceptedWebhooksProjection
 * @typedef {AcceptedMessagingProjection | RejectedSnapshotProjection} MessagingSnapshotProjection
 * @typedef {AcceptedWebhooksProjection | RejectedSnapshotProjection} WebhooksSnapshotProjection
 */

/** @param {SnapshotProjectionReason} reason @returns {RejectedSnapshotProjection} */
function reject(reason) {
  return { accepted: false, reason }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value */
function isIdentityPart(value) {
  return typeof value === 'string' && value.trim().length > 0 && value.length <= MAX_ID_LENGTH
}

/** @param {unknown} value */
function isOptionalIdentityPart(value) {
  return value === undefined || isIdentityPart(value)
}

/** @param {unknown} value */
function isSequence(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

/** @param {unknown} value */
function isOptionalBoolean(value) {
  return value === undefined || typeof value === 'boolean'
}

/** @param {unknown} value */
function isOptionalString(value) {
  return value === undefined || typeof value === 'string'
}

/** @param {unknown} value */
function isOptionalNonNegativeInteger(value) {
  return value === undefined || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0)
}

/** @param {Record<string, unknown>} value @param {Set<string>} allowed */
function hasOnlyKeys(value, allowed) {
  return Object.keys(value).every(key => allowed.has(key))
}

/** @param {unknown} value */
function isSnapshotStatus(value) {
  return typeof value === 'string' && SNAPSHOT_STATUSES.has(value)
}

/** @param {SnapshotIdentity} identity */
function createCursor(identity) {
  return { identity, sequence: 0 }
}

/** @param {SnapshotCursor | null} cursor @param {Record<string, unknown>} event */
function validateBaseEvent(cursor, event) {
  if (!hasOnlyKeys(event, TOP_LEVEL_FIELDS)) return reject('invalid_payload')
  if (event.protocol_version !== CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION) return reject('protocol_mismatch')
  if (!isIdentityPart(event.profile_id) || !isIdentityPart(event.connection_id)) return reject('invalid_identity')
  if (
    !isOptionalIdentityPart(event.project_id) ||
    !isOptionalIdentityPart(event.runtime_session_id) ||
    !isOptionalIdentityPart(event.stored_session_id)
  ) {
    return reject('invalid_identity')
  }
  if (!isSequence(event.sequence)) return reject('invalid_sequence')
  const eventSequence = /** @type {number} */ (event.sequence)

  if (!cursor) return null
  if (event.profile_id !== cursor.identity.profileId) return reject('profile_mismatch')
  if (event.connection_id !== cursor.identity.connectionId) return reject('connection_mismatch')
  const nextIdentity = eventIdentity(event)
  if (
    nextIdentity.projectId !== cursor.identity.projectId ||
    nextIdentity.runtimeSessionId !== cursor.identity.runtimeSessionId ||
    nextIdentity.storedSessionId !== cursor.identity.storedSessionId
  ) {
    return reject('identity_mismatch')
  }
  if (eventSequence <= cursor.sequence) return reject('stale_event')
  return null
}

/** @param {Record<string, unknown>} event @returns {SnapshotIdentity} */
function eventIdentity(event) {
  return {
    connectionId: /** @type {string} */ (event.connection_id),
    profileId: /** @type {string} */ (event.profile_id),
    ...(event.project_id === undefined ? {} : { projectId: /** @type {string} */ (event.project_id) }),
    ...(event.runtime_session_id === undefined ? {} : { runtimeSessionId: /** @type {string} */ (event.runtime_session_id) }),
    ...(event.stored_session_id === undefined ? {} : { storedSessionId: /** @type {string} */ (event.stored_session_id) })
  }
}

/**
 * These buckets are local UI affordances only. They do not widen the bridge
 * contract or claim runtime semantics the snapshot does not expose.
 * @param {string} status
 * @param {number | undefined} pendingCount
 */
function toMessagingPairing(status, pendingCount) {
  if (status === 'connecting' || (pendingCount ?? 0) > 0) return 'pending'
  if (status === 'error') return 'malformed'
  if (status === 'connected') return 'paired'
  return 'unpaired'
}

/** @param {string} status */
function toMessagingDelivery(status) {
  if (status === 'connecting') return 'retrying'
  if (status === 'error') return 'failed'
  return 'idle'
}

/**
 * These buckets are local UI affordances only. They do not widen the bridge
 * contract or claim runtime semantics the snapshot does not expose.
 * @param {string} status
 * @param {boolean | undefined} enabled
 */
function toWebhookStatus(status, enabled) {
  if (status === 'connected' && enabled !== false) return 'active'
  if (status === 'connecting') return 'retrying'
  if (status === 'error' || status === 'disconnected') return 'failed'
  return 'invalid'
}

/** @param {Record<string, unknown>} value */
function toSafeWebhookSummary(value) {
  /** @type {string[]} */
  const parts = []
  if (typeof value.delivery_count === 'number') parts.push(`${String(value.delivery_count)} deliveries`)
  if (typeof value.failure_count === 'number') parts.push(`${String(value.failure_count)} failures`)
  if (typeof value.last_delivery_at === 'string' && value.last_delivery_at.trim().length > 0) parts.push(`last ${value.last_delivery_at}`)
  const summary = parts.join(', ')
  if (summary.length === 0) return 'safe summary'
  return summary.length <= MAX_EVENT_SUMMARY_LENGTH ? summary : `${summary.slice(0, MAX_EVENT_SUMMARY_LENGTH - 3)}...`
}

/** @param {SnapshotCursor | null} previous @param {unknown} event @returns {MessagingSnapshotProjection} */
export function projectControlCenterMessagingSnapshotEvent(previous, event) {
  if (!isObject(event)) return reject('invalid_payload')
  const baseFailure = validateBaseEvent(previous, event)
  if (baseFailure) return baseFailure
  if (event.type !== CONTROL_CENTER_MESSAGING_SNAPSHOT_EVENT_TYPE) return reject('unsupported_event')
  if (!isObject(event.payload) || !hasOnlyKeys(event.payload, MESSAGING_PAYLOAD_FIELDS) || !Array.isArray(event.payload.platforms)) {
    return reject('invalid_payload')
  }

  const identity = eventIdentity(event)
  const normalized = {
    runtime: {
      identity,
      protocolVersion: CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION,
      sequence: /** @type {number} */ (event.sequence)
    },
    platforms: event.payload.platforms.map(candidate => {
      if (!isObject(candidate) || !hasOnlyKeys(candidate, MESSAGING_PLATFORM_FIELDS)) return null
      if (
        !isIdentityPart(candidate.platform_id) ||
        !isOptionalString(candidate.display_name) ||
        !isOptionalBoolean(candidate.enabled) ||
        !isOptionalString(candidate.last_event_at) ||
        !isOptionalNonNegativeInteger(candidate.pending_count) ||
        !isOptionalNonNegativeInteger(candidate.session_count) ||
        !isSnapshotStatus(candidate.status)
      ) {
        return null
      }
      const snapshotStatus = /** @type {'connected' | 'connecting' | 'disabled' | 'disconnected' | 'error' | 'unknown'} */ (candidate.status)

      return {
        id: /** @type {string} */ (candidate.platform_id),
        label: typeof candidate.display_name === 'string' && candidate.display_name.trim().length > 0
          ? candidate.display_name
          : /** @type {string} */ (candidate.platform_id),
        status: snapshotStatus === 'connected' ? 'connected' : snapshotStatus === 'connecting' ? 'pending' : snapshotStatus === 'error' ? 'failed' : 'disconnected',
        pairing: toMessagingPairing(snapshotStatus, /** @type {number | undefined} */ (candidate.pending_count)),
        delivery: toMessagingDelivery(snapshotStatus)
      }
    })
  }

  if (normalized.platforms.some(platform => platform === null)) return reject('invalid_payload')
  const projectionResult = applyMessagingProjection(null, /** @type {unknown} */ (normalized))
  if (!projectionResult.ok) return reject(mapProjectionError(projectionResult.error.code))
  return {
    accepted: true,
    cursor: { identity, sequence: /** @type {number} */ (event.sequence) },
    projectionResult
  }
}

/** @param {SnapshotCursor | null} previous @param {unknown} event @returns {WebhooksSnapshotProjection} */
export function projectControlCenterWebhooksSnapshotEvent(previous, event) {
  if (!isObject(event)) return reject('invalid_payload')
  const baseFailure = validateBaseEvent(previous, event)
  if (baseFailure) return baseFailure
  if (event.type !== CONTROL_CENTER_WEBHOOKS_SNAPSHOT_EVENT_TYPE) return reject('unsupported_event')
  if (!isObject(event.payload) || !hasOnlyKeys(event.payload, WEBHOOKS_PAYLOAD_FIELDS) || !Array.isArray(event.payload.webhooks)) {
    return reject('invalid_payload')
  }

  const identity = eventIdentity(event)
  const normalized = {
    runtime: {
      identity,
      protocolVersion: CONTROL_CENTER_SNAPSHOT_PROTOCOL_VERSION,
      sequence: /** @type {number} */ (event.sequence)
    },
    webhooks: event.payload.webhooks.map(candidate => {
      if (!isObject(candidate) || !hasOnlyKeys(candidate, WEBHOOK_FIELDS)) return null
      if (
        !isIdentityPart(candidate.webhook_id) ||
        !isOptionalString(candidate.display_name) ||
        !isOptionalBoolean(candidate.enabled) ||
        !isOptionalString(candidate.last_delivery_at) ||
        !isOptionalNonNegativeInteger(candidate.delivery_count) ||
        !isOptionalNonNegativeInteger(candidate.failure_count) ||
        !isSnapshotStatus(candidate.status)
      ) {
        return null
      }
      const snapshotStatus = /** @type {'connected' | 'connecting' | 'disabled' | 'disconnected' | 'error' | 'unknown'} */ (candidate.status)

      return {
        id: /** @type {string} */ (candidate.webhook_id),
        label: typeof candidate.display_name === 'string' && candidate.display_name.trim().length > 0
          ? candidate.display_name
          : /** @type {string} */ (candidate.webhook_id),
        status: toWebhookStatus(snapshotStatus, /** @type {boolean | undefined} */ (candidate.enabled)),
        eventSummary: toSafeWebhookSummary(candidate)
      }
    })
  }

  if (normalized.webhooks.some(webhook => webhook === null)) return reject('invalid_payload')
  const projectionResult = applyWebhooksProjection(null, /** @type {unknown} */ (normalized))
  if (!projectionResult.ok) return reject(mapProjectionError(projectionResult.error.code))
  return {
    accepted: true,
    cursor: { identity, sequence: /** @type {number} */ (event.sequence) },
    projectionResult
  }
}

/** @param {string} code @returns {SnapshotProjectionReason} */
function mapProjectionError(code) {
  if (code === 'CONNECTION_MISMATCH') return 'connection_mismatch'
  if (code === 'PROFILE_MISMATCH') return 'profile_mismatch'
  if (code === 'INVALID_SEQUENCE') return 'invalid_sequence'
  if (code === 'PROTOCOL_MISMATCH') return 'protocol_mismatch'
  if (code === 'STALE_EVENT') return 'stale_event'
  return 'invalid_payload'
}

/** @param {SnapshotCursor | null} previous @param {unknown} event @returns {{ accepted: true, cursor: SnapshotCursor, projectionResult: import('./crew-projection.mjs').CrewProjectionResult } | RejectedSnapshotProjection} */
export function projectControlCenterCrewSnapshotEvent(previous, event) {
  if (!isObject(event)) return reject('invalid_payload')
  const baseFailure = validateBaseEvent(previous, event)
  if (baseFailure) return baseFailure
  if (event.type !== CONTROL_CENTER_CREW_SNAPSHOT_EVENT_TYPE) return reject('unsupported_event')

  const identity = eventIdentity(event)
  const projectionResult = applyCrewProjection(event.payload)
  if (!projectionResult.ok) return reject(mapProjectionError(projectionResult.error.code))
  return {
    accepted: true,
    cursor: { identity, sequence: /** @type {number} */ (event.sequence) },
    projectionResult
  }
}

/** @param {unknown} value @returns {SnapshotCursor | null} */
function normalizeCursor(value) {
  if (!isObject(value)) return null
  const connectionId = value.connectionId
  const profileId = value.profileId
  const projectId = value.projectId
  const runtimeSessionId = value.runtimeSessionId
  const storedSessionId = value.storedSessionId
  if (
    !isIdentityPart(connectionId) ||
    !isIdentityPart(profileId) ||
    !isOptionalIdentityPart(projectId) ||
    !isOptionalIdentityPart(runtimeSessionId) ||
    !isOptionalIdentityPart(storedSessionId)
  ) {
    return null
  }
  /** @type {SnapshotIdentity} */
  const identity = {
    connectionId: /** @type {string} */ (connectionId),
    profileId: /** @type {string} */ (profileId),
    ...(projectId === undefined ? {} : { projectId: /** @type {string} */ (projectId) }),
    ...(runtimeSessionId === undefined ? {} : { runtimeSessionId: /** @type {string} */ (runtimeSessionId) }),
    ...(storedSessionId === undefined ? {} : { storedSessionId: /** @type {string} */ (storedSessionId) })
  }
  return createCursor(identity)
}

/** @param {SnapshotCursor | null} cursor */
function currentCursor(cursor) {
  return cursor
}

/** @param {Document} document */
export function createMessagingSnapshotConsumer(document) {
  /** @type {SnapshotCursor | null} */
  let cursor = null
  /** @type {import('./messaging-projection.mjs').MessagingProjectionResult | null} */
  let projectionResult = null

  const render = () => mountAdminMessaging(document, projectionResult)
  render()

  return {
    /** @param {unknown} event */
    applyEvent(event) {
      const next = projectControlCenterMessagingSnapshotEvent(currentCursor(cursor), event)
      if (!next.accepted) return next
      cursor = next.cursor
      projectionResult = next.projectionResult
      render()
      return next
    },
    /** @param {unknown} identity */
    resetLineage(identity) {
      const next = normalizeCursor(identity)
      if (!next) return false
      cursor = next
      projectionResult = null
      render()
      return true
    }
  }
}

/** @param {Document} document */
export function createWebhooksSnapshotConsumer(document) {
  /** @type {SnapshotCursor | null} */
  let cursor = null
  /** @type {import('./webhooks-projection.mjs').WebhooksProjectionResult | null} */
  let projectionResult = null

  const render = () => mountAdminWebhooks(document, projectionResult)
  render()

  return {
    /** @param {unknown} event */
    applyEvent(event) {
      const next = projectControlCenterWebhooksSnapshotEvent(currentCursor(cursor), event)
      if (!next.accepted) return next
      cursor = next.cursor
      projectionResult = next.projectionResult
      render()
      return next
    },
    /** @param {unknown} identity */
    resetLineage(identity) {
      const next = normalizeCursor(identity)
      if (!next) return false
      cursor = next
      projectionResult = null
      render()
      return true
    }
  }
}

/** @type {number} */
const MAX_ACCUMULATED_CREW_EVENTS = 50

/** @param {Document} document */
export function createCrewSnapshotConsumer(document) {
  /** @type {SnapshotCursor | null} */
  let cursor = null
  /** @type {import('./crew-projection.mjs').CrewProjectionResult | null} */
  let projectionResult = null
  /** @type {import('./crew-projection.mjs').CrewEvent[]} */
  let accumulatedEvents = []

  const render = () => {
    const merged = projectionResult && projectionResult.ok
      ? { ok: /** @type {true} */ (true), value: { ...projectionResult.value, events: accumulatedEvents } }
      : projectionResult
    mountAdminCrew(document, merged)
  }
  render()

  return {
    /** @param {unknown} event */
    applyEvent(event) {
      const next = projectControlCenterCrewSnapshotEvent(currentCursor(cursor), event)
      if (!next.accepted) return next
      cursor = next.cursor
      projectionResult = next.projectionResult
      if (projectionResult.ok) {
        accumulatedEvents = [...accumulatedEvents, ...projectionResult.value.events].slice(-MAX_ACCUMULATED_CREW_EVENTS)
      }
      render()
      return next
    },
    /** @param {unknown} identity */
    resetLineage(identity) {
      const next = normalizeCursor(identity)
      if (!next) return false
      cursor = next
      projectionResult = null
      accumulatedEvents = []
      render()
      return true
    }
  }
}

/**
 * Attach route-owned consumers to the existing gateway event subscription seam.
 * The source is intentionally dependency-injected: Desktop/shared owns the
 * JsonRpcGatewayClient and passes its `on(type, handler)` surface here.
 *
 * @param {{ on: (type: string, handler: (event: unknown) => void) => (() => void) | void, onLineageReset?: (handler: (identity: unknown) => void) => (() => void) | void } | null} eventSource
 * @param {{ messaging?: { applyEvent: (event: unknown) => unknown, resetLineage: (identity: unknown) => boolean }, webhooks?: { applyEvent: (event: unknown) => unknown, resetLineage: (identity: unknown) => boolean } }} consumers
 */
export function subscribeControlCenterSnapshotEvents(eventSource, consumers) {
  if (!eventSource || typeof eventSource.on !== 'function') return () => {}
  /** @type {Array<() => void>} */
  const disposers = []
  if (consumers.messaging) {
    const dispose = eventSource.on(CONTROL_CENTER_MESSAGING_SNAPSHOT_EVENT_TYPE, event => {
      consumers.messaging?.applyEvent(event)
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  if (consumers.webhooks) {
    const dispose = eventSource.on(CONTROL_CENTER_WEBHOOKS_SNAPSHOT_EVENT_TYPE, event => {
      consumers.webhooks?.applyEvent(event)
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  if (consumers.crew) {
    const dispose = eventSource.on(CONTROL_CENTER_CREW_SNAPSHOT_EVENT_TYPE, event => {
      consumers.crew?.applyEvent(event)
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  if (typeof eventSource.onLineageReset === 'function') {
    const dispose = eventSource.onLineageReset(identity => {
      consumers.messaging?.resetLineage(identity)
      consumers.webhooks?.resetLineage(identity)
      consumers.crew?.resetLineage(identity)
    })
    if (typeof dispose === 'function') disposers.push(dispose)
  }
  return () => {
    for (const dispose of disposers.splice(0)) dispose()
  }
}
