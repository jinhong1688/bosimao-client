import { useStore } from '@nanostores/react'
import { useEffect, useRef } from 'react'

import { $connection } from '@/store/session'

/**
 * Embedded Bosimao client surface (S4a renderer groundwork).
 *
 * Renders the built bosimao-client (vite base "/client/") in a sandboxed
 * iframe inside the workspace pane. The client build is served at /client/
 * by the hermes serve backend (hermes_cli/web_server.py). The desktop's
 * file:// document base cannot resolve the absolute /client/* paths, so the
 * iframe points at the backend HTTP origin once the gateway connection is
 * known. A host can override the URL via window.__BOSIMAO_CLIENT_URL__
 * (highest precedence).
 */

export interface BosimaoClientViewProps {
  /** Client page to show inside the iframe (the client is a BrowserRouter with basename /client/). */
  target?: 'workbench' | 'settings'
}

export type BosimaoClientTarget = 'login' | 'workbench' | 'settings'

export interface BosimaoClientConnection {
  wsUrl?: string | null
}

/** Convert the desktop backend's WS URL (ws://127.0.0.1:<port>/api/ws) to its HTTP origin. */
export function bosimaoClientOrigin(connection: BosimaoClientConnection | null | undefined): string | null {
  const wsUrl = connection?.wsUrl
  if (!wsUrl) return null
  try {
    const url = new URL(wsUrl)
    url.protocol = url.protocol === 'wss:' ? 'https:' : 'http:'
    return url.origin
  } catch {
    return null
  }
}

/** Client page path under the /client/ mount. */
function bosimaoClientPath(target: BosimaoClientTarget): string {
  return target === 'login' ? '/client/login' : target === 'settings' ? '/client/settings' : '/client/'
}

/**
 * Resolve the iframe URL for a client page: the backend HTTP origin when the
 * gateway connection is known, else the relative /client/* path (dev server
 * and pre-connection fallback).
 */
export function bosimaoClientUrl(
  target: BosimaoClientTarget,
  connection: BosimaoClientConnection | null | undefined
): string {
  const origin = bosimaoClientOrigin(connection)
  return origin ? `${origin}${bosimaoClientPath(target)}` : bosimaoClientPath(target)
}

export function BosimaoClientView({ target = 'workbench' }: BosimaoClientViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const connection = useStore($connection)
  const hostUrl =
    typeof window !== 'undefined'
      ? (window as { __BOSIMAO_CLIENT_URL__?: string }).__BOSIMAO_CLIENT_URL__
      : undefined
  const frameSrc = hostUrl ?? bosimaoClientUrl(target, connection)

  useEffect(() => {
    const container = containerRef.current
    if (!container) return
    const frame = document.createElement('iframe')
    frame.title = 'Bosimao client'
    frame.dataset.surface = 'bosimao-client-frame'
    frame.dataset.target = target
    frame.src = frameSrc
    frame.style.width = '100%'
    frame.style.height = '100%'
    frame.style.border = '0'
    container.replaceChildren(frame)
    return () => {
      container.replaceChildren()
    }
  }, [target, frameSrc])

  return (
    <div className="h-full min-h-0 bg-(--ui-editor-surface-background)" data-surface="bosimao-client" ref={containerRef} />
  )
}
