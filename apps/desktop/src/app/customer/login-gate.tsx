import { useStore } from '@nanostores/react'
import { useEffect, type ReactNode } from 'react'

import { ConnectGate, type GatewayRequest } from '@/app/connect/connect-gate'
import { bosimaoClientUrl } from '@/app/bosimao-client'
import { isCustomerSession, readCustomerSession, type CustomerSession } from '@/app/customer/customer-session'
import { $customerSession, refreshCustomerSession } from '@/store/customer-auth'
import { $connectionSession } from '@/store/connection-session'
import { $connection } from '@/store/session'

/**
 * Customer entry gate (两层认证, contract §4.1).
 *
 *   login  → no CloudBase customer session: mount the real bosimao-client
 *            login page (/client/login) as an iframe and poll for the
 *            server-issued session (shared sessionStorage).
 *   bind   → customer logged in but no redeemed connection session: the
 *            existing ConnectGate (连接码绑定 = 第2层员工绑定), never a login
 *            substitute.
 *   authed → both layers present: render the customer shell.
 *
 * The gate never self-reports identity: the session only appears through the
 * client login flow, and the connection only through a redeem.
 */

export type CustomerEntryState = 'login' | 'bind' | 'authed'

export function customerEntryState(customerSession: unknown, connectionActive: boolean): CustomerEntryState {
  if (!isCustomerSession(customerSession)) return 'login'
  return connectionActive ? 'authed' : 'bind'
}

export function isConnectionActive(
  connection: { expiresAt: string } | null | undefined,
  now: Date = new Date(),
): boolean {
  return connection !== null && connection !== undefined && Date.parse(connection.expiresAt) > now.getTime()
}

interface CustomerLoginViewProps {
  /** URL of the real client login page (defaults to the built bosimao-client). */
  iframeUrl?: string
  pollIntervalMs?: number
  /** Injectable storage reader for tests; defaults to the shared sessionStorage. */
  readSession?: () => CustomerSession | null
}

/**
 * Full-screen customer login: the REAL bosimao-client ConnectPage in an
 * iframe. While mounted we poll the shared sessionStorage key so the shell
 * learns when the server-issued customer session lands (sessionStorage does
 * not fire `storage` events). Polling stops the moment the view unmounts.
 */
export function CustomerLoginView({ iframeUrl, pollIntervalMs = 800, readSession = readCustomerSession }: CustomerLoginViewProps) {
  // The packaged app's file:// document base resolves an absolute /client/login
  // to file:///C:/client/login (chrome-error), so once the hermes serve backend
  // is up we point the iframe at its HTTP origin (http://127.0.0.1:<port>/client/login).
  // An explicit iframeUrl prop still wins (tests / host injection).
  const connection = useStore($connection)
  const resolvedIframeUrl = iframeUrl ?? bosimaoClientUrl('login', connection)
  useEffect(() => {
    const timer = window.setInterval(() => {
      if (readSession()) {
        refreshCustomerSession()
      }
    }, pollIntervalMs)
    return () => window.clearInterval(timer)
  }, [pollIntervalMs, readSession])

  return (
    <div className="h-screen w-screen bg-(--ui-bg-chrome)" data-surface="customer-login">
      <iframe
        className="h-full w-full border-0"
        data-surface="customer-login-frame"
        src={resolvedIframeUrl}
        title="波斯猫登录"
      />
    </div>
  )
}

interface CustomerEntryGateProps {
  requestGateway: GatewayRequest
  children: ReactNode
}

/**
 * Top-level customer gate. Rendered by the wiring ONLY in the customer window
 * (the admin window bypasses it entirely). When a layer is missing the whole
 * shell (titlebar/sidebar/panes/overlays) is replaced so no hermes surface is
 * reachable before both layers are present.
 */
export function CustomerEntryGate({ requestGateway, children }: CustomerEntryGateProps) {
  const customerSession = useStore($customerSession)
  const connection = useStore($connectionSession)
  const state = customerEntryState(customerSession, isConnectionActive(connection))

  // LOCAL fast-path (Owner decision 08-04): without a configured CloudBase
  // identity layer, both 'login' and 'bind' land on the connection-code gate
  // so the desktop works with a code as the single entry (backend
  // BOSIMAO_LOCAL_SELF_REDEEM=1 derives the code-bound identity locally).
  if (state === 'login' || state === 'bind') {
    return <ConnectGate requestGateway={requestGateway} />
  }
  return <>{children}</>
}
