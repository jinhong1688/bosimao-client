/**
 * Remote-update status (blueprint 15): asks the backend whether a setPlan has
 * bumped the entitlement version since this session was minted. When
 * `update_required` is true the client should surface a "plan updated,
 * reconnect" prompt and re-run the connection-code redeem to pick up the new
 * scopes (fail-closed server-side: the stale session is refused on verify).
 */

export interface SessionUpdateStatus {
  valid: boolean
  update_required?: boolean
  session_entitlement_version?: number | null
  current_entitlement_version?: number | null
  instance_id?: string | null
  reason?: string
}

export async function checkSessionUpdate(
  requestGateway: (method: string, params: unknown) => Promise<unknown>,
  sessionToken: string,
): Promise<SessionUpdateStatus> {
  try {
    const result = await requestGateway('bosimao.session.updateStatus', { session_token: sessionToken })
    if (result === null || typeof result !== 'object') return { valid: false, reason: 'bad_payload' }
    const value = result as Record<string, unknown>
    if (value.valid !== true) {
      // preserve the backend reason (unknown_session / expired) instead of
      // collapsing every failure to bad_payload (independent QA should)
      const reason = typeof value.reason === 'string' ? value.reason : 'bad_payload'
      return { valid: false, reason }
    }
    return {
      valid: true,
      ...(typeof value.update_required === 'boolean' ? { update_required: value.update_required } : {}),
      ...(value.session_entitlement_version !== undefined
        ? { session_entitlement_version: value.session_entitlement_version as number }
        : {}),
      ...(value.current_entitlement_version !== undefined
        ? { current_entitlement_version: value.current_entitlement_version as number }
        : {}),
      ...(value.instance_id !== undefined ? { instance_id: value.instance_id as string } : {}),
      ...(typeof value.reason === 'string' ? { reason: value.reason } : {}),
    }
  } catch {
    return { valid: false, reason: 'unavailable' }
  }
}