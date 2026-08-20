import { useEffect, useRef } from 'react'
import { useLocation } from 'react-router-dom'

import type { GatewayRequest } from '@/app/connect/connect-gate'
import { mountControlCenterEntry } from '../../../../control-center/src/admin-entry.mjs'
import { createHostBootstrap } from '../../../../control-center/src/host-bootstrap.mjs'
import { activeControlCenterEventSource, requestControlCenterSnapshotRefresh } from '@/store/gateway'

import { createDesktopCommercialService } from './commercial-service'
import { createDesktopEmployeeService } from './employee-service'
import { createDesktopKanbanService } from './kanban-service'
import { createDesktopRoomService } from './project-room-service'

interface ControlCenterViewProps {
  /**
   * Desktop gateway JSON-RPC surface. Required for the /admin/employees page
   * (employee manager service injection); the snapshot routes work without it.
   */
  requestGateway?: GatewayRequest
}

/**
 * Desktop host surface for the Control Center snapshot views.
 *
 * Mounts the apps/control-center admin-entry into a scoped DOM node and owns
 * the snapshot event-source lifecycle:
 *  - getEventSource resolves the DESKTOP-owned active-profile source
 *    (apps/desktop/src/store/gateway.ts `activeControlCenterEventSource`);
 *  - route change or unmount disposes the previous mount AND the source, so
 *    snapshot consumers never outlive the page (frozen host contract:
 *    dispose on remount/route change/profile switch/unmount);
 *  - when a gateway request surface is available it is wrapped into the A1
 *    employee service so /admin/employees can create employees and issue /
 *    revoke connection codes against the real backend.
 *
 * Degraded behavior is inherited from the entry: with no source the
 * /admin/messaging and /admin/webhooks views stay in their loading state; the
 * surface never fabricates data.
 */
export function ControlCenterView({ requestGateway }: ControlCenterViewProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const { pathname } = useLocation()

  useEffect(() => {
    const container = containerRef.current
    if (!container) return

    const root = document.createElement('main')
    root.id = 'control-center-root'
    root.dataset.surface = 'control-center-host'
    container.replaceChildren(root)

    const employeeService = requestGateway ? createDesktopEmployeeService(requestGateway) : null
    const commercialService = requestGateway ? createDesktopCommercialService(requestGateway) : null
    const kanbanService = requestGateway ? createDesktopKanbanService(requestGateway) : null
    const roomService = requestGateway ? createDesktopRoomService(requestGateway) : null

    const bootstrap = createHostBootstrap({
      getEventSource: () => activeControlCenterEventSource(),
      mount: options => mountControlCenterEntry({ ...options, employeeService, commercialService, kanbanService, roomService })
    })
    bootstrap.mount({ document, pathname })

    // Late-mount snapshot refresh (P1-1): the backend emits the snapshot frames
    // once at connection/startup, so a snapshot route mounted after the socket
    // opened missed them and would sit in loading forever. Ask the backend to
    // replay the current frames on the active connection's lineage; the event
    // source forwards them to the consumers subscribed above. No-op when the
    // gateway is not open yet (the connection-time emission is then still
    // pending and will arrive after the subscription).
    if (pathname === '/admin/messaging' || pathname === '/admin/webhooks' || pathname === '/admin/crew') {
      requestControlCenterSnapshotRefresh()
    }

    return () => {
      bootstrap.unmount()
      container.replaceChildren()
    }
  }, [pathname, requestGateway])

  return (
    <div
      className="h-full min-h-0 overflow-y-auto bg-(--ui-editor-surface-background)"
      data-surface="control-center-host"
      ref={containerRef}
    />
  )
}
