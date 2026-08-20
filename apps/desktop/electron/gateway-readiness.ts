import {
  RUNTIME_READINESS_PROTOCOL_VERSION,
  type RuntimeContractErrorCode,
  type RuntimeContractResult,
  type RuntimeEventEnvelope,
  type RuntimeIdentity,
  type RuntimeReadinessEnvelope,
  validateGatewayReadyIdentity,
  validateRuntimeReadinessEnvelope
} from '../../shared/src/runtime-contract'

const DEFAULT_CONNECT_TIMEOUT_MS = 10_000
const DEFAULT_READY_TIMEOUT_MS = 10_000
const DEFAULT_DURABLE_PROBE_TIMEOUT_MS = 10_000

type ReadinessSocket = {
  addEventListener: (type: string, listener: (event: any) => void) => void
  close?: () => void
  send?: (frame: string) => void
}

export interface DurableSessionIdentity {
  runtimeSessionId?: string
  storedSessionId?: string
}

export interface GatewayReadinessOptions {
  WebSocketImpl?: new (url: string) => ReadinessSocket
  connectTimeoutMs?: number
  connectionId: string
  durableProbeTimeoutMs?: number
  durableSessionProbe?: (socket: ReadinessSocket) => Promise<DurableSessionIdentity | void>
  profileId: string
  readyTimeoutMs?: number
}

function failure<T>(code: RuntimeContractErrorCode): RuntimeContractResult<T> {
  return { ok: false, error: { code } }
}

function failureFrom<T>(result: { ok: false; error: { code: RuntimeContractErrorCode } }): RuntimeContractResult<T> {
  return { ok: false, error: result.error }
}

function asGatewayReadyFrame(raw: unknown): RuntimeContractResult<RuntimeEventEnvelope> {
  if (typeof raw !== 'string') {
    return failure('INVALID_FRAME')
  }

  let frame: unknown
  try {
    frame = JSON.parse(raw)
  } catch {
    return failure('INVALID_FRAME')
  }

  if (!frame || typeof frame !== 'object') {
    return failure('INVALID_FRAME')
  }

  const jsonRpc = frame as { jsonrpc?: unknown; method?: unknown; params?: unknown }
  if (jsonRpc.jsonrpc !== '2.0' || jsonRpc.method !== 'event' || !jsonRpc.params || typeof jsonRpc.params !== 'object') {
    return failure('INVALID_FRAME')
  }

  const event = jsonRpc.params as RuntimeEventEnvelope & { type?: unknown }
  if (event.type !== 'gateway.ready') {
    return failure('INVALID_READY_EVENT')
  }

  return { ok: true, value: event }
}

function defaultDurableSessionProbe(socket: ReadinessSocket, timeoutMs: number): Promise<DurableSessionIdentity> {
  if (typeof socket.send !== 'function') {
    return Promise.reject(new Error('WebSocket send unavailable'))
  }

  const requestId = `desktop-readiness-${Date.now()}`

  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Durable session probe timed out')), timeoutMs)
    socket.addEventListener('message', event => {
      if (typeof event?.data !== 'string') {
        return
      }

      let frame: unknown
      try {
        frame = JSON.parse(event.data)
      } catch {
        return
      }

      if (!frame || typeof frame !== 'object') {
        return
      }

      const response = frame as { error?: unknown; id?: unknown; result?: unknown }
      if (response.id !== requestId) {
        return
      }

      clearTimeout(timer)
      if (response.error || !response.result || typeof response.result !== 'object') {
        reject(new Error('Durable session probe failed'))

        return
      }

      const result = response.result as { sessions?: unknown }
      if (!Array.isArray(result.sessions)) {
        reject(new Error('Durable session probe returned an invalid result'))

        return
      }

      resolve({})
    })

    try {
      socket.send(JSON.stringify({ id: requestId, jsonrpc: '2.0', method: 'session.list', params: {} }))
    } catch (error) {
      clearTimeout(timer)
      reject(error)
    }
  })
}

/**
 * Verifies the WebSocket leg required by Desktop and creates an Electron-owned
 * readiness envelope. It intentionally closes its probe socket afterwards; the
 * renderer establishes its own long-lived gateway connection.
 */
export function probeGatewayReadiness(
  wsUrl: string,
  options: GatewayReadinessOptions
): Promise<RuntimeContractResult<RuntimeReadinessEnvelope>> {
  if (typeof options.WebSocketImpl !== 'function') {
    return Promise.resolve(failure('SOCKET_UNAVAILABLE'))
  }

  const baseIdentity: RuntimeIdentity = {
    connectionId: options.connectionId,
    profileId: options.profileId
  }
  const identityCheck = validateRuntimeReadinessEnvelope({
    identity: baseIdentity,
    protocolVersion: RUNTIME_READINESS_PROTOCOL_VERSION,
    sequence: 0
  })
  if (!identityCheck.ok) {
    return Promise.resolve(identityCheck)
  }

  const connectTimeoutMs = options.connectTimeoutMs ?? DEFAULT_CONNECT_TIMEOUT_MS
  const readyTimeoutMs = options.readyTimeoutMs ?? DEFAULT_READY_TIMEOUT_MS
  const durableProbeTimeoutMs = options.durableProbeTimeoutMs ?? DEFAULT_DURABLE_PROBE_TIMEOUT_MS

  return new Promise(resolve => {
    let socket: ReadinessSocket
    let settled = false
    let opened = false
    let receivedReady = false
    let connectTimer: ReturnType<typeof setTimeout> | undefined
    let readyTimer: ReturnType<typeof setTimeout> | undefined

    const finish = (result: RuntimeContractResult<RuntimeReadinessEnvelope>) => {
      if (settled) {
        return
      }
      settled = true
      if (connectTimer) clearTimeout(connectTimer)
      if (readyTimer) clearTimeout(readyTimer)
      try {
        socket?.close?.()
      } catch {
        // Probe teardown is best effort.
      }
      resolve(result)
    }

    try {
      socket = new options.WebSocketImpl(wsUrl)
    } catch {
      finish(failure('SOCKET_ERROR'))
      return
    }

    socket.addEventListener('open', () => {
      if (settled) return
      opened = true
      if (readyTimeoutMs > 0) {
        readyTimer = setTimeout(() => finish(failure('READY_TIMEOUT')), readyTimeoutMs)
      }
    })

    socket.addEventListener('error', () => finish(failure('SOCKET_ERROR')))
    socket.addEventListener('close', () => {
      if (!settled) {
        finish(failure('SOCKET_CLOSED'))
      }
    })
    socket.addEventListener('message', event => {
      if (settled || receivedReady) return
      receivedReady = true
      const frame = asGatewayReadyFrame(event?.data)
      if (frame.ok === false) {
        finish(failureFrom(frame))
        return
      }

      const readyIdentity = validateGatewayReadyIdentity(frame.value, baseIdentity)
      if (readyIdentity.ok === false) {
        finish(failureFrom(readyIdentity))
        return
      }

      const readyEvent = frame.value
      const gatewayIdentity: RuntimeIdentity = {
        ...baseIdentity,
        ...(readyEvent.project_id === undefined ? {} : { projectId: readyEvent.project_id as string }),
        ...(readyEvent.runtime_session_id === undefined ? {} : { runtimeSessionId: readyEvent.runtime_session_id as string }),
        ...(readyEvent.stored_session_id === undefined ? {} : { storedSessionId: readyEvent.stored_session_id as string })
      }
      const probe = options.durableSessionProbe ?? (candidate => defaultDurableSessionProbe(candidate, durableProbeTimeoutMs))
      void probe(socket)
        .then(sessionIdentity => {
          const identity: RuntimeIdentity = { ...gatewayIdentity, ...(sessionIdentity ?? {}) }
          const envelope = validateRuntimeReadinessEnvelope({
            identity,
            protocolVersion: RUNTIME_READINESS_PROTOCOL_VERSION,
            sequence: readyIdentity.value
          })
          finish(envelope)
        })
        .catch(() => finish(failure('DURABLE_PROBE_FAILED')))
    })

    if (connectTimeoutMs > 0) {
      connectTimer = setTimeout(() => {
        if (!opened) {
          finish(failure('CONNECT_TIMEOUT'))
        }
      }, connectTimeoutMs)
    }
  })
}
