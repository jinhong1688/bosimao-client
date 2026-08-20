import type { ControlCenterSnapshotIdentity } from './control-center-snapshot'
import type { ConnectionState, GatewayEvent, GatewayEventName } from './json-rpc-gateway'

export interface ControlCenterEventSource {
  on: (type: string, handler: (event: unknown) => void) => (() => void) | void
  onLineageReset: (handler: (identity: ControlCenterSnapshotIdentity) => void) => () => void
  dispose: () => void
}

export interface GatewayEventSubscriptionClient {
  on: (type: GatewayEventName, handler: (event: GatewayEvent) => void) => (() => void) | void
  onState?: (handler: (state: ConnectionState) => void) => (() => void) | void
}

export interface ControlCenterSourceScope {
  profileId?: string
  connectionId?: string
  projectId?: string
  runtimeSessionId?: string
  storedSessionId?: string
  /**
   * Called once when the created source is disposed, so owners that cache
   * sources by scope (e.g. the desktop gateway store) can drop the cached
   * reference instead of re-returning a destroyed object whose onState
   * observer is gone.
   */
  onDispose?: (source: ControlCenterEventSource) => void
}

export interface ControlCenterHostMountOptions {
  document: unknown
  pathname: string
}

export interface ControlCenterHostIntegrationContract {
  requiredCaller: 'external_control_center_host'
  sourceScope: 'desktop_owned_active_profile_source_only'
  onLineageReset: 'required'
  dispose: 'required_on_remount_route_change_profile_switch_and_unmount'
  authBoundary: 'caller_must_use_desktop_owned_event_source_without_renderer_selected_scope_or_source_overrides'
  runtimeAcceptanceCommand: 'blocked_missing_host_entry_define_host_launch_and_live_snapshot_acceptance_before_pass'
}

export interface ControlCenterHostBootstrap {
  contract: ControlCenterHostIntegrationContract
  mount: (options: ControlCenterHostMountOptions) => { dispose: () => void }
  dispose: () => void
}

export const CONTROL_CENTER_HOST_INTEGRATION_CONTRACT: ControlCenterHostIntegrationContract = Object.freeze({
  requiredCaller: 'external_control_center_host',
  sourceScope: 'desktop_owned_active_profile_source_only',
  onLineageReset: 'required',
  dispose: 'required_on_remount_route_change_profile_switch_and_unmount',
  authBoundary: 'caller_must_use_desktop_owned_event_source_without_renderer_selected_scope_or_source_overrides',
  runtimeAcceptanceCommand: 'blocked_missing_host_entry_define_host_launch_and_live_snapshot_acceptance_before_pass'
})

/**
 * Bridges the existing JsonRpcGatewayClient event registry to the narrow
 * eventSource shape consumed by the Control Center snapshot adapter.
 *
 * The gateway client retains subscriptions across socket reconnects; this
 * adapter deliberately does not add a second reconnect loop or copy payloads.
 * Snapshot consumers are told to reset before a new connection identity is
 * delivered, so stale sequence cursors cannot reject the recovered lineage.
 */
export function createControlCenterEventSource(
  client: GatewayEventSubscriptionClient,
  scope: ControlCenterSourceScope = {}
): ControlCenterEventSource {
  const disposers = new Set<() => void>()
  const lineageResetHandlers = new Set<(identity: ControlCenterSnapshotIdentity) => void>()
  let currentIdentity: ControlCenterSnapshotIdentity | null = null
  let lastIdentity: ControlCenterSnapshotIdentity | null = null

  const isSnapshotType = (
    type: string
  ): type is
    | 'control-center.messaging.snapshot.v1'
    | 'control-center.webhooks.snapshot.v1'
    | 'control-center.crew.snapshot.v1' =>
    type === 'control-center.messaging.snapshot.v1' ||
    type === 'control-center.webhooks.snapshot.v1' ||
    type === 'control-center.crew.snapshot.v1'

  const identityFromEvent = (event: GatewayEvent): ControlCenterSnapshotIdentity | null => {
    if (
      typeof event.profile_id !== 'string' ||
      typeof event.connection_id !== 'string' ||
      event.profile_id.trim().length === 0 ||
      event.connection_id.trim().length === 0
    ) {
      return null
    }

    return {
      connectionId: event.connection_id,
      profileId: event.profile_id,
      ...(typeof event.project_id === 'string' ? { projectId: event.project_id } : {}),
      ...(typeof event.runtime_session_id === 'string' ? { runtimeSessionId: event.runtime_session_id } : {}),
      ...(typeof event.stored_session_id === 'string' ? { storedSessionId: event.stored_session_id } : {})
    }
  }

  const sameIdentity = (left: ControlCenterSnapshotIdentity, right: ControlCenterSnapshotIdentity): boolean =>
    left.connectionId === right.connectionId &&
    left.profileId === right.profileId &&
    left.projectId === right.projectId &&
    left.runtimeSessionId === right.runtimeSessionId &&
    left.storedSessionId === right.storedSessionId

  const matchesScope = (identity: ControlCenterSnapshotIdentity): boolean =>
    (scope.profileId === undefined || scope.profileId === identity.profileId) &&
    (scope.connectionId === undefined || scope.connectionId === identity.connectionId) &&
    (scope.projectId === undefined || scope.projectId === identity.projectId) &&
    (scope.runtimeSessionId === undefined || scope.runtimeSessionId === identity.runtimeSessionId) &&
    (scope.storedSessionId === undefined || scope.storedSessionId === identity.storedSessionId)
  const scopeHasConstraints =
    scope.profileId !== undefined ||
    scope.connectionId !== undefined ||
    scope.projectId !== undefined ||
    scope.runtimeSessionId !== undefined ||
    scope.storedSessionId !== undefined

  const source: ControlCenterEventSource = {
    on(type, handler) {
      const dispose = client.on(type as GatewayEventName, event => {
        if (isSnapshotType(type)) {
          const nextIdentity = identityFromEvent(event)

          if (scopeHasConstraints && (!nextIdentity || !matchesScope(nextIdentity))) return
          if (nextIdentity) {
            const prior = currentIdentity ?? lastIdentity
            if (prior && !sameIdentity(prior, nextIdentity)) {
              for (const reset of lineageResetHandlers) reset(nextIdentity)
            }
            currentIdentity = nextIdentity
            lastIdentity = nextIdentity
          }
        }

        handler(event)
      })
      if (typeof dispose !== 'function') return dispose
      disposers.add(dispose)
      return () => {
        disposers.delete(dispose)
        dispose()
      }
    },
    onLineageReset(handler) {
      lineageResetHandlers.add(handler)
      return () => lineageResetHandlers.delete(handler)
    },
    dispose() {
      for (const dispose of disposers) dispose()
      disposers.clear()
      lineageResetHandlers.clear()
      currentIdentity = null
      lastIdentity = null
      // Notify the owner (desktop store) so a disposed source is never handed
      // out again from a scope cache; the next acquisition rebuilds the source
      // and re-registers the onState observer.
      scope.onDispose?.(source)
    }
  }

  const stateDispose = client.onState?.(state => {
    if (state === 'closed' || state === 'error') currentIdentity = null
  })
  if (typeof stateDispose === 'function') disposers.add(stateDispose)

  return source
}

export function createControlCenterHostBootstrap(options: {
  getEventSource: () => ControlCenterEventSource | null
  mount: (options: ControlCenterHostMountOptions & { eventSource: ControlCenterEventSource | null }) => {
    dispose: () => void
  }
}): ControlCenterHostBootstrap {
  let activeMountDispose: (() => void) | null = null

  return {
    contract: CONTROL_CENTER_HOST_INTEGRATION_CONTRACT,
    mount(route) {
      activeMountDispose?.()
      const mounted = options.mount({ ...route, eventSource: options.getEventSource() })
      let disposed = false

      const disposeMount = () => {
        if (disposed) return
        disposed = true
        if (activeMountDispose === disposeMount) activeMountDispose = null
        mounted.dispose()
      }

      activeMountDispose = disposeMount

      return {
        dispose: disposeMount
      }
    },
    dispose() {
      activeMountDispose?.()
      activeMountDispose = null
    }
  }
}
