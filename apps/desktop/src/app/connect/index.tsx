import { useCallback, useState } from 'react'

import type { ConnectionSession } from '@/store/connection-session'

import type { ConnectionCodeClient, ConnectionCodeError } from './connection-code-client'

// Bosimao logo asset path: the logo lives in the app's public assets so
// dev, build, and the packaged app all resolve it.
const assetPath = (path: string) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`

interface ConnectViewProps {
  /** Redeem client; inject the A1 JSON-RPC adapter or a fake in tests. */
  client: ConnectionCodeClient
  /** Persisted session (restored on reconnect); null when not connected. */
  session: ConnectionSession | null
  onConnected: (session: ConnectionSession) => void
  onDisconnected: () => void
}

type SubmitState = { phase: 'idle' } | { phase: 'submitting' } | { phase: 'error'; error: ConnectionCodeError }

/**
 * Client connect page (A2). Entering a connection code redeems it through the
 * A1 `bosimao.connectionCode.redeem` contract; a successful redemption hands
 * the session to the caller (which persists it and enters the full desktop
 * surface). Wrong / expired / revoked codes render distinct error states and
 * never fabricate a session.
 */
export function ConnectView({ client, session, onConnected, onDisconnected }: ConnectViewProps) {
  const [code, setCode] = useState('')
  const [state, setState] = useState<SubmitState>({ phase: 'idle' })
  const submitting = state.phase === 'submitting'

  const submit = useCallback(async () => {
    const trimmed = code.trim()
    if (!trimmed || submitting) return
    setState({ phase: 'submitting' })
    const outcome = await client.redeem({ code: trimmed })
    if (outcome.ok) {
      setState({ phase: 'idle' })
      onConnected(outcome.session)
    } else {
      setState({ phase: 'error', error: outcome.error })
    }
  }, [client, code, onConnected, submitting])

  if (session) {
    if (Date.parse(session.expiresAt) <= Date.now()) {
      return (
        <section data-surface="client-connect" data-connect-state="expired">
          <h1>会话已过期</h1>
          <p data-testid="connect-expired">你的连接已过期。请断开后输入新的连接码。</p>
          <button onClick={onDisconnected} type="button">
            断开连接
          </button>
        </section>
      )
    }
    return (
      <section data-surface="client-connect" data-connect-state="connected">
        <h1>已连接</h1>
        <p data-testid="connect-employee">员工：{session.employeeId}</p>
        <p data-testid="connect-scopes">权限范围：{session.scopes.length > 0 ? session.scopes.join(', ') : '无'}</p>
        <p data-testid="connect-expiry">过期时间：{new Date(session.expiresAt).toLocaleString()}</p>
        <button onClick={onDisconnected} type="button">
          断开连接
        </button>
      </section>
    )
  }

  return (
    <section data-surface="client-connect" data-connect-state={state.phase === 'error' ? 'error' : 'idle'}>
      <img
        alt="波斯猫"
        className="mx-auto mb-3 block size-20 object-contain"
        src={assetPath('assets/bosimao-logo.png')}
      />
      <p className="m-0 mb-1 text-center text-[0.6875rem] font-semibold uppercase tracking-[0.22em] text-(--ui-text-tertiary)">
        Bosimao
      </p>
      <h1>连接到员工</h1>
      <form
        onSubmit={event => {
          event.preventDefault()
          void submit()
        }}
      >
        <label htmlFor="connection-code-input">连接码</label>
        <input
          autoComplete="off"
          id="connection-code-input"
          onChange={event => setCode(event.target.value)}
          placeholder="输入中控台发放的连接码"
          value={code}
        />
        <button disabled={submitting || code.trim().length === 0} type="submit">
          {submitting ? '连接中…' : '连接'}
        </button>
      </form>
      {state.phase === 'error' && (
        <p data-error-kind={state.error.kind} data-testid="connect-error" role="alert">
          {state.error.message}
        </p>
      )}
    </section>
  )
}
