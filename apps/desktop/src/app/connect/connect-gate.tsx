import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Navigate } from 'react-router-dom'

import { NEW_CHAT_ROUTE } from '@/app/routes'
import { activateEmployeeGateway, connectEmployeeScopedGateway } from '@/store/gateway'
import { $connectionSession, clearConnectionSession, setConnectionSession, type ConnectionSession } from '@/store/connection-session'
import { $customerSession } from '@/store/customer-auth'

import { createConnectionCodeClient } from './connection-code-client'
import { ConnectView } from './index'

export type GatewayRequest = (method: string, params: Record<string, unknown>) => Promise<unknown>

type ConnectionPhase = 'idle' | 'connecting' | 'ready' | 'error'

interface ConnectGateProps {
  requestGateway: GatewayRequest
}

/**
 * /connect route gate (B1 + B6b). While no redeemed session exists the gate
 * renders the connect form. On redemption (or on restoring a persisted
 * session) the gate opens the EMPLOYEE-scoped gateway with the redeemed
 * ws_ticket via `connectEmployeeScopedGateway` — only after that connection
 * succeeds does it route into the full desktop (new chat). A missing ticket /
 * gateway URL or a failed connection renders an honest error state instead of
 * fabricated success; disconnect closes the employee gateway, clears the
 * session, and returns to the connect form.
 */
export function ConnectGate({ requestGateway }: ConnectGateProps) {
  const session = useStore($connectionSession)
  // 第1层身份（契约 §4/§5.2）：redeem 必须携带由登录会话派生的服务端令牌；
  // 无客户会话时后端 fail-closed 拒绝（此处仅把身份传入客户端适配器）。
  const customerSession = useStore($customerSession)
  const [phase, setPhase] = useState<ConnectionPhase>('idle')
  const [connectError, setConnectError] = useState<string | null>(null)
  const employeeGatewayRef = useRef<{ close: () => void; deactivate?: () => void } | null>(null)

  const establish = useCallback(async (target: ConnectionSession) => {
    setPhase('connecting')
    setConnectError(null)

    if (!target.wsTicket || !target.gatewayUrl) {
      setPhase('error')
      setConnectError('员工网关地址不可用，请联系中控获取新的连接码。')
      return
    }

    try {
      const gateway = await connectEmployeeScopedGateway({
        gatewayUrl: target.gatewayUrl,
        wsTicket: target.wsTicket,
        employeeId: target.employeeId
      })
      employeeGatewayRef.current?.close?.()
      // Root-cause fix 2026-08-04: the employee socket must become the active
      // $gateway (and $gatewayState 'open') so the chat/sidebar surface mounts.
      employeeGatewayRef.current = {
        close: () => {
          void gateway.close()
        },
        deactivate: activateEmployeeGateway(gateway)
      }
      setPhase('ready')
    } catch {
      setPhase('error')
      setConnectError('无法连接到员工网关，请稍后重试。')
    }
  }, [])

  // Restore / reconnect: a persisted session (or a fresh redemption) triggers
  // the employee-gateway connection once; `ready` is the only state that
  // routes into the chat desktop.
  useEffect(() => {
    if (session && phase === 'idle') void establish(session)
  }, [session, phase, establish])

  const handleConnected = useCallback(
    (connected: ConnectionSession) => {
      setConnectionSession(connected)
      void establish(connected)
    },
    [establish]
  )

  const disconnect = useCallback(() => {
    employeeGatewayRef.current?.deactivate?.()
    employeeGatewayRef.current?.close?.()
    employeeGatewayRef.current = null
    clearConnectionSession()
    setPhase('idle')
    setConnectError(null)
  }, [])

  if (session && phase === 'ready') {
    return <Navigate replace to={NEW_CHAT_ROUTE} />
  }

  if (session && phase === 'connecting') {
    return (
      <section data-surface="client-connect" data-connect-state="connecting">
        <h1>正在连接员工…</h1>
      </section>
    )
  }

  if (session && phase === 'error') {
    return (
      <section data-surface="client-connect" data-connect-state="error">
        <h1>连接失败</h1>
        <p data-testid="connect-gate-error" role="alert">
          {connectError}
        </p>
        <button onClick={disconnect} type="button">
          断开连接
        </button>
      </section>
    )
  }

  return (
    <ConnectView
      client={createConnectionCodeClient(requestGateway, () => customerSession)}
      onConnected={handleConnected}
      onDisconnected={disconnect}
      session={null}
    />
  )
}
