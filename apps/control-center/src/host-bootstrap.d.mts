/**
 * Type declarations for apps/control-center/src/host-bootstrap.mjs.
 */
import type { ControlCenterEventSource } from './admin-entry.mjs'

export interface HostBootstrapMountOptions {
  document: Document
  pathname: string
}

export interface HostBootstrapMountHandle {
  dispose: () => void
  consumers?: Record<string, unknown>
}

export interface HostBootstrap {
  mount: (options: HostBootstrapMountOptions) => HostBootstrapMountHandle
  unmount: () => void
}

export function createHostBootstrap(options: {
  getEventSource?: () => ControlCenterEventSource | null | undefined
  mount: (options: HostBootstrapMountOptions & { eventSource: ControlCenterEventSource | null }) => HostBootstrapMountHandle
}): HostBootstrap
