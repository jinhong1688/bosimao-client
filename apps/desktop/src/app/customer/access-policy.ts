/**
 * Customer-surface access policy (contract 8: hermes native management
 * surface isolation for the commercial window).
 *
 * Every hermes-native management route is fail-closed for the customer
 * surface: /admin/*, skills, messaging, webhooks, cron, agents, profiles,
 * starmap, shell settings and command center are unreachable - direct links
 * redirect to the customer home (the guard lives in ChatRoutesSurface). The
 * standalone admin window is the ONLY place these surfaces may render; it is
 * detected by the admin token the trusted main process injects there and
 * nowhere else (P2-2: electron/main.ts + preload gate on
 * --bosimao-admin-window).
 */

/**
 * Internal vs customer surface switch. Default = INTERNAL (Operator Edition):
 * the full settings (main/aux/compression) and hermes-native management pages
 * are reachable. The future customer build sets VITE_BOSIMAO_CUSTOMER_SURFACE=1
 * to re-enable contract 8 isolation (restore, 2026-08-09, Owner: not commercialized yet).
 */
export const IS_CUSTOMER_SURFACE = import.meta.env.VITE_BOSIMAO_CUSTOMER_SURFACE === '1'

/** Customer-visible workspace surface. */
export const CUSTOMER_HOME_ROUTE = '/'

/** Routes the customer surface must never render (contract 8). */
export const CUSTOMER_FORBIDDEN_PREFIXES = [
  '/admin',
  '/skills',
  '/messaging',
  '/webhooks',
  '/cron',
  '/agents',
  '/profiles',
  '/starmap',
  '/settings',
  '/command-center'
] as const

/** Strip query/hash so `/skills?tab=mcp` classifies as `/skills`. */
function routePathname(to: string): string {
  const cut = to.search(/[?#]/)
  return cut === -1 ? to : to.slice(0, cut)
}

/** True when a pathname targets a hermes-native management surface. */
export function isCustomerForbiddenPath(
  to: string,
  surface: boolean = IS_CUSTOMER_SURFACE,
): boolean {
  if (!surface) return false
  const path = routePathname(to)
  return CUSTOMER_FORBIDDEN_PREFIXES.some(prefix => path === prefix || path.startsWith(`${prefix}/`))
}

/**
 * Panes the customer surface must never host in its layout tree (contract 8
 * residual): the file tree and terminal are hermes-native management panes.
 * The tree store strips them from every tree that enters the customer
 * window (default, persisted load, preset apply, adoption, reveals), so
 * layout editing cannot reopen them. The standalone admin window keeps them.
 */
export const CUSTOMER_FORBIDDEN_PANES = ['files', 'terminal'] as const

/** True when `paneId` is a hermes-native management pane the customer layout
 *  must never host (files/terminal). Pure id check; mode is decided by the
 *  caller via `isAdminWindow`. */
export function isCustomerForbiddenPane(paneId: string): boolean {
  return (CUSTOMER_FORBIDDEN_PANES as readonly string[]).includes(paneId)
}

/**
 * True inside the standalone admin window. The preload installs
 * `window.__BOSIMAO_ADMIN_TOKEN__` ONLY for the window created with
 * `--bosimao-admin-window` (P2-2), so its presence is the admin-surface
 * discriminator; every other window (main/session/instance) never holds it.
 */
export function isAdminWindow(
  globalWindow: Pick<Window, never> & { __BOSIMAO_ADMIN_TOKEN__?: unknown } | undefined = typeof window !== 'undefined'
    ? (window as { __BOSIMAO_ADMIN_TOKEN__?: unknown })
    : undefined,
): boolean {
  const value = globalWindow?.__BOSIMAO_ADMIN_TOKEN__
  return typeof value === 'string' && value.length > 0
}
