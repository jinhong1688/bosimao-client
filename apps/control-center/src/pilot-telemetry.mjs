// @ts-check

/**
 * Pilot telemetry client (blueprint §17.4): buffers structured events and
 * flushes them to the admin-gated `bosimao.telemetry.record` RPC.
 *
 * Best-effort and silent: a dead backend or a rejected batch never blocks the
 * UI. Events are validated server-side against the six-category schema
 * whitelist; this client only shapes payloads and never sends message bodies,
 * prompts, file contents, tokens or passwords (schema rejects them anyway).
 */

/** @typedef {(method: string, params: unknown) => Promise<unknown>} RequestGateway */

/**
 * @param {RequestGateway} requestGateway
 * @param {{ enabled?: boolean, maxBuffer?: number, flushMs?: number }} [options]
 */
export function createPilotTelemetry(
  requestGateway,
  { enabled = true, maxBuffer = 5, flushMs = 2000, adminToken = null } = {}
) {
  /** @type {Array<{ category: string, name: string, payload: Record<string, unknown> }>} */
  let buffer = []
  let timer = null
  let active = Boolean(enabled)

  function scheduleFlush() {
    if (timer !== null) return
    timer = setTimeout(() => {
      timer = null
      void flush()
    }, flushMs)
  }

  async function flush() {
    const pending = buffer
    buffer = []
    if (pending.length === 0) return { accepted: 0, rejected: 0 }
    try {
      // bosimao.telemetry.record is admin-gated; the host passes adminToken
      // (desktop/control-center main process) when available.
      const params = { events: pending }
      if (adminToken) params.admin_token = adminToken
      const result = await requestGateway('bosimao.telemetry.record', params)
      return result && typeof result === 'object' ? result : { accepted: 0, rejected: pending.length }
    } catch {
      // best-effort: drop the batch, never surface to the UI
      return { accepted: 0, rejected: pending.length }
    }
  }

  return {
    /** Fire-and-forget; payload must match the server schema (validated there). */
    record(category, name, payload) {
      if (!active) return
      if (payload === null || typeof payload !== 'object') return
      buffer.push({ category, name, payload })
      if (buffer.length >= maxBuffer) {
        void flush()
      } else {
        scheduleFlush()
      }
    },
    flush,
    setEnabled(next) {
      active = Boolean(next)
      if (!active) {
        buffer = []
        if (timer !== null) {
          clearTimeout(timer)
          timer = null
        }
      }
    },
    get enabled() {
      return active
    },
    pendingCount() {
      return buffer.length
    },
  }
}