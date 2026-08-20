import { createMessagingSnapshotConsumer, createWebhooksSnapshotConsumer, createCrewSnapshotConsumer, subscribeControlCenterSnapshotEvents } from './control-center-snapshot-adapter.mjs'
import { createEmployeeManagerController, mountEmployeeManager } from './employee-manager.mjs'
import { createKanbanController, mountKanbanBoard } from './kanban-manager.mjs'
import { createReadOnlyKanbanService } from './kanban-service.mjs'
import { mountProjectRooms } from './project-room-manager.mjs'
import { createCommercialController, mountCommercialSurface } from './commercial-manager.mjs'
import { mountAdminAgents, mountAdminArtifacts, mountAdminAudit, mountAdminBilling, mountAdminBrowser, mountAdminCapabilities, mountAdminCommandCenter, mountAdminCron, mountAdminMcp, mountAdminProfileHealth, mountAdminProfiles, mountAdminProviders, mountAdminSkills, mountAdminTerminal, mountAdminUpdates, resolveAdminRoute, ADMIN_ROUTE, resolveWindowRoomService } from './admin-view.mjs'

/**
 * Bridge event source contract (C1, contract side). The host supplies an
 * object with `on(type, handler)` that returns an unsubscribe handle, plus
 * optional `onLineageReset(handler)` and optional `dispose()`.
 * @typedef {{ on: (type: string, handler: (event: unknown) => void) => (() => void) | void, onLineageReset?: (handler: (identity: unknown) => void) => (() => void) | void, dispose?: () => void }} ControlCenterEventSource
 */

/**
 * Resolve the browser-level event source seam. Hosts that cannot pass the
 * source explicitly (plain browser entry, embedders) publish it on
 * `window.__CONTROL_CENTER_EVENT_SOURCE__`; when absent the entry keeps its
 * existing degraded behavior (no-op subscription, loading view).
 * @returns {ControlCenterEventSource | null}
 */
export function resolveControlCenterEventSource() {
  const globalWindow = /** @type {{ __CONTROL_CENTER_EVENT_SOURCE__?: ControlCenterEventSource } | undefined} */ (
    typeof window !== 'undefined' ? window : undefined
  )
  return globalWindow?.__CONTROL_CENTER_EVENT_SOURCE__ ?? null
}

/**
 * Resolve the browser-level employee-service seam (A2). Hosts that cannot
 * pass the service explicitly (plain browser entry, embedders) publish it on
 * `window.__BOSIMAO_EMPLOYEE_SERVICE__`; when absent the entry renders an
 * honest "service unavailable" state instead of fabricating employees.
 * @returns {import('./employee-manager.mjs').EmployeeService | null}
 */
/**
 * Resolve the browser-level kanban-service seam (PM-Board W1). Hosts that
 * cannot pass the service explicitly publish it on
 * `window.__BOSIMAO_KANBAN_SERVICE__`; when absent the entry renders an honest
 * "service unavailable" state instead of fabricating a board.
 * @returns {import('./kanban-service.mjs').KanbanService | null}
 */
/**
 * Standalone 只读回退：宿主若发布了 `window.__BOSIMAO_GATEWAY_REQUEST__`
 * （browser-host-bootstrap 在连接后发布），则构建只读 kanban 服务（list +
 * next_action，无写方法）——裁决：standalone 本版只读。
 * @returns {ReturnType<typeof createReadOnlyKanbanService> | null}
 */
export function resolveWindowReadOnlyKanbanService() {
  const globalWindow = /** @type {{ __BOSIMAO_GATEWAY_REQUEST__?: (method: string, params?: unknown) => Promise<unknown> } | undefined} */ (
    typeof window !== 'undefined' ? window : undefined
  )
  const request = globalWindow?.__BOSIMAO_GATEWAY_REQUEST__
  if (typeof request !== 'function') return null
  return createReadOnlyKanbanService(request)
}

export function resolveWindowKanbanService() {
  const globalWindow = /** @type {{ __BOSIMAO_KANBAN_SERVICE__?: import('./kanban-service.mjs').KanbanService } | undefined} */ (
    typeof window !== 'undefined' ? window : undefined
  )
  return globalWindow?.__BOSIMAO_KANBAN_SERVICE__ ?? null
}

export function resolveWindowEmployeeService() {
  const globalWindow = /** @type {{ __BOSIMAO_EMPLOYEE_SERVICE__?: import('./employee-manager.mjs').EmployeeService } | undefined} */ (
    typeof window !== 'undefined' ? window : undefined
  )
  return globalWindow?.__BOSIMAO_EMPLOYEE_SERVICE__ ?? null
}

/**
 * @param {{ document: Document, pathname: string, eventSource?: ControlCenterEventSource | null, employeeService?: import('./employee-manager.mjs').EmployeeService | null, commercialService?: import('./commercial-service.mjs').CommercialService | null, kanbanService?: import('./kanban-service.mjs').KanbanService | null, roomService?: import('./project-room-service.mjs').ProjectRoomService | null }} options
 */
export function mountControlCenterEntry({ document, pathname, eventSource, employeeService, commercialService, kanbanService, roomService }) {
  const resolvedEventSource = eventSource === undefined ? resolveControlCenterEventSource() : eventSource
  const route = resolveAdminRoute(pathname)
  const root = document.getElementById('control-center-root')
  if (!route) {
    if (root) {
      root.textContent = 'Control Center route unavailable.'
      root.dataset.surface = 'control-center'
      root.dataset.viewState = 'error'
    }
    return { dispose: () => {}, consumers: {} }
  }

  if (route.path === '/admin/artifacts') mountAdminArtifacts(document, null)
  else if (route.path === '/admin/browser') mountAdminBrowser(document, null)
  else if (route.path === '/admin/terminal') mountAdminTerminal(document, null)
  else if (route.path === '/admin/updates') mountAdminUpdates(document, null)
  else if (route.path === '/admin/billing') mountAdminBilling(document, null)
  else if (route.path === '/admin/mcp') mountAdminMcp(document, null)
  else if (route.path === '/admin/skills') mountAdminSkills(document, null)
  else if (route.path === '/admin/command-center') mountAdminCommandCenter(document, null)
  else if (route.path === '/admin/audit') mountAdminAudit(document, null)
  else if (route.path === '/admin/providers') mountAdminProviders(document, null)
  else if (route.path === '/admin/profiles') mountAdminProfiles(document, null)
  else if (route.path === '/admin/webhooks') {
    const webhooks = createWebhooksSnapshotConsumer(document)
    return { dispose: subscribeControlCenterSnapshotEvents(resolvedEventSource, { webhooks }), consumers: { webhooks } }
  } else if (route.path === '/admin/agents') mountAdminAgents(document, null)
  else if (route.path === '/admin/employees') {
    const service = employeeService === undefined ? resolveWindowEmployeeService() : employeeService
    if (!service) {
      if (root) {
        root.textContent = 'Employee service unavailable.'
        root.dataset.surface = 'control-center-employees'
        root.dataset.viewState = 'error'
      }
      return { dispose: () => {}, consumers: {} }
    }
    const controller = createEmployeeManagerController({ service })
    const mounted = mountEmployeeManager(document, controller)
    return { dispose: mounted.dispose, consumers: {} }
  } else if (route.path === '/admin/customers' || route.path === '/admin/instances' || route.path === '/admin/approvals' || route.path === '/admin/reports') {
    const service = commercialService
    if (!service) {
      if (root) {
        root.textContent = 'Commercial service unavailable.'
        root.dataset.surface = 'control-center-customers'
        root.dataset.viewState = 'error'
      }
      return { dispose: () => {}, consumers: {} }
    }
    const controller = createCommercialController({ service })
    const surface = route.path === '/admin/customers' ? 'customers' : route.path === '/admin/instances' ? 'instances' : route.path === '/admin/approvals' ? 'approvals' : 'reports'
    const mounted = mountCommercialSurface(document, surface, controller)
    return { dispose: mounted.dispose, consumers: {} }
  } else if (route.path === '/admin/kanban') {
    const service = kanbanService === undefined ? resolveWindowKanbanService() : kanbanService
    if (!service) {
      const readOnlyService = resolveWindowReadOnlyKanbanService()
      if (readOnlyService) {
        const readOnlyController = createKanbanController({ service: readOnlyService, readOnly: true })
        const readOnlyMounted = mountKanbanBoard(document, readOnlyController)
        return { dispose: readOnlyMounted.dispose, consumers: {} }
      }
      if (root) {
        root.textContent = 'Kanban service unavailable.'
        root.dataset.surface = 'control-center-kanban'
        root.dataset.viewState = 'error'
      }
      return { dispose: () => {}, consumers: {} }
    }
    const controller = createKanbanController({ service })
    const mounted = mountKanbanBoard(document, controller)
    return { dispose: mounted.dispose, consumers: {} }
  } else if (route.path === '/admin/rooms') {
    const service = roomService === undefined ? resolveWindowRoomService() : roomService
    if (!service) {
      if (root) {
        root.textContent = 'Project room service unavailable.'
        root.dataset.surface = 'control-center-rooms'
        root.dataset.viewState = 'error'
      }
      return { dispose: () => {}, consumers: {} }
    }
    const mounted = mountProjectRooms(document, { service })
    return { dispose: mounted.dispose, consumers: {} }
  } else if (route.path === '/admin/messaging') {
    const messaging = createMessagingSnapshotConsumer(document)
    return { dispose: subscribeControlCenterSnapshotEvents(resolvedEventSource, { messaging }), consumers: { messaging } }
  } else if (route.path === '/admin/crew') {
    const crew = createCrewSnapshotConsumer(document)
    return { dispose: subscribeControlCenterSnapshotEvents(resolvedEventSource, { crew }), consumers: { crew } }
  } else if (route.path === '/admin/cron') mountAdminCron(document, null)
  else if (route.path === '/admin/capabilities') mountAdminCapabilities(document, null)
  else if (route.entry === 'control-center') mountAdminProfileHealth(document, null)

  return { dispose: () => {}, consumers: {} }
}

/**
 * Resolve the standalone entry's mount path from the browser location.
 *
 * The backend serves the standalone entry under a host mount prefix
 * (web_server.mount_control_center_host -> /control-center-host/) and injects
 * ``window.__BOSIMAO_CONTROL_CENTER_BASE_PATH__`` so the entry can strip the
 * prefix before routing to its /admin/* views. The bare mount root maps to
 * the default /admin landing. Embedders that serve the entry at the origin
 * root (or pass ``pathname`` explicitly through host-bootstrap) are
 * unaffected: with no base path the raw pathname is used unchanged.
 *
 * @param {string} rawPath
 * @param {string | undefined} basePath
 * @returns {string}
 */
export function resolveStandaloneMountPath(rawPath, basePath) {
  const base = basePath && basePath.trim() ? basePath.trim().replace(/\/+$/, '') : ''
  const stripped = base && rawPath.startsWith(base) ? rawPath.slice(base.length) || '/' : rawPath
  return stripped === '/' ? ADMIN_ROUTE : stripped
}

if (typeof window !== 'undefined' && typeof document !== 'undefined') {
  const basePathGlobal = /** @type {{ __BOSIMAO_CONTROL_CENTER_BASE_PATH__?: unknown } | undefined} */ (window)
  const basePath =
    typeof basePathGlobal?.__BOSIMAO_CONTROL_CENTER_BASE_PATH__ === 'string'
      ? basePathGlobal.__BOSIMAO_CONTROL_CENTER_BASE_PATH__
      : undefined
  mountControlCenterEntry({
    document,
    pathname: resolveStandaloneMountPath(window.location.pathname, basePath)
  })
}
