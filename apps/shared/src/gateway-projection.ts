import type { ConnectionState, GatewayEvent } from './json-rpc-gateway'

export interface GatewayProjectionIdentity {
  profile?: string
  sessionId?: string
}

const SESSION_SCOPED_LIFECYCLE_EVENTS = new Set(['message.start', 'message.complete', 'error'])

export type GatewayLifecycleProjection =
  | {
      connection: 'open'
      profile?: string
      readiness: 'ready'
      type: 'gateway.ready'
    }
  | {
      completion: 'completed'
      profile?: string
      sessionId?: string
      type: 'message.complete'
    }
  | {
      completion: 'running'
      profile?: string
      sessionId?: string
      type: 'message.start'
    }
  | {
      completion: 'failed'
      profile?: string
      sessionId?: string
      type: 'error'
    }

export type GatewayProjectionResult =
  | { accepted: true; projection: GatewayLifecycleProjection }
  | { accepted: false; reason: 'profile_mismatch' | 'session_mismatch' | 'unsupported_event' }

export type GatewayReadiness = 'connecting' | 'disconnected' | 'error' | 'idle' | 'ready' | 'reconnecting'

export interface GatewayConnectionProjection {
  connection: ConnectionState
  readiness: GatewayReadiness
}

export function projectGatewayConnectionState(
  connection: ConnectionState,
  { wasOpen }: { wasOpen: boolean }
): GatewayConnectionProjection {
  switch (connection) {
    case 'idle':
      return { connection, readiness: 'idle' }
    case 'connecting':
      return { connection, readiness: wasOpen ? 'reconnecting' : 'connecting' }
    case 'open':
      return { connection, readiness: 'ready' }
    case 'closed':
      return { connection, readiness: 'disconnected' }
    case 'error':
      return { connection, readiness: 'error' }
  }
}

export function projectGatewayEvent(
  event: GatewayEvent,
  expected: GatewayProjectionIdentity
): GatewayProjectionResult {
  if (expected.profile !== undefined && event.profile !== expected.profile) {
    return { accepted: false, reason: 'profile_mismatch' }
  }

  if (
    expected.sessionId !== undefined &&
    SESSION_SCOPED_LIFECYCLE_EVENTS.has(event.type) &&
    event.session_id !== expected.sessionId
  ) {
    return { accepted: false, reason: 'session_mismatch' }
  }

  if (event.type === 'gateway.ready') {
    return {
      accepted: true,
      projection: {
        connection: 'open',
        ...(event.profile === undefined ? {} : { profile: event.profile }),
        readiness: 'ready',
        type: 'gateway.ready'
      }
    }
  }

  if (event.type === 'message.complete') {
    return {
      accepted: true,
      projection: {
        completion: 'completed',
        ...(event.profile === undefined ? {} : { profile: event.profile }),
        ...(event.session_id === undefined ? {} : { sessionId: event.session_id }),
        type: 'message.complete'
      }
    }
  }

  if (event.type === 'message.start') {
    return {
      accepted: true,
      projection: {
        completion: 'running',
        ...(event.profile === undefined ? {} : { profile: event.profile }),
        ...(event.session_id === undefined ? {} : { sessionId: event.session_id }),
        type: 'message.start'
      }
    }
  }

  if (event.type === 'error') {
    return {
      accepted: true,
      projection: {
        completion: 'failed',
        ...(event.profile === undefined ? {} : { profile: event.profile }),
        ...(event.session_id === undefined ? {} : { sessionId: event.session_id }),
        type: 'error'
      }
    }
  }

  return { accepted: false, reason: 'unsupported_event' }
}
