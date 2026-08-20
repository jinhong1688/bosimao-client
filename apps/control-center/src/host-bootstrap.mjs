// @ts-check

import { resolveControlCenterEventSource } from './admin-entry.mjs'

/** @typedef {import('./admin-entry.mjs').ControlCenterEventSource} ControlCenterEventSource */

/**
 * Host wiring seam for the Control Center entry (contract side).
 *
 * The host owns the transport (for example the desktop/shared snapshot bridge
 * or gateway event line) and supplies:
 *   - getEventSource(): resolves the current snapshot event source, or null
 *     when no producer is connected yet;
 *   - mount(options): mounts the Control Center entry, receiving
 *     { document, pathname, eventSource }.
 *
 * This module owns the mount lifecycle only: it resolves the source at mount
 * time, disposes the previous mount (and, when the source exposes one, the
 * previous source) on route change or unmount, and is idempotent so repeated
 * mounts of the same route never double-subscribe. It introduces no wire
 * protocol of its own and depends on no new apps/shared exports.
 *
 * @param {{ getEventSource?: () => ControlCenterEventSource | null | undefined, mount: (options: { document: Document, pathname: string, eventSource: ControlCenterEventSource | null }) => { dispose: () => void, consumers?: Record<string, unknown> } }} host
 */
export function createHostBootstrap({ getEventSource, mount }) {
  /** @type {{ pathname: string, source: ControlCenterEventSource | null, handle: { dispose: () => void, consumers?: Record<string, unknown> } } | null} */
  let mounted = null

  /** @returns {ControlCenterEventSource | null} */
  function resolveEventSource() {
    const source = typeof getEventSource === 'function' ? getEventSource() : undefined
    return source ?? resolveControlCenterEventSource()
  }

  /**
   * Mount, or re-mount after a route change. Idempotent for the same pathname.
   * @param {{ document: Document, pathname: string }} options
   */
  function mountEntry(options) {
    if (mounted && mounted.pathname === options.pathname) return mounted.handle
    unmount()
    const source = resolveEventSource()
    const handle = mount({ document: options.document, pathname: options.pathname, eventSource: source })
    mounted = { pathname: options.pathname, source, handle }
    return handle
  }

  /** Dispose the active mount and its source. Idempotent no-op when unmounted. */
  function unmount() {
    if (!mounted) return undefined
    const { source, handle } = mounted
    mounted = null
    if (typeof handle.dispose === 'function') handle.dispose()
    if (source && typeof source.dispose === 'function') source.dispose()
    return undefined
  }

  return { mount: mountEntry, unmount }
}
