import { lazy } from 'react'

import { registry } from '@/contrib/registry'
import { ROUTES_AREA, type RouteContribution } from '../routes'

// ---------------------------------------------------------------------------
// Agent Browser surface registration.
//
// The browser page is a contributed workspace route (/browser) rendered by the
// existing contributed-routes machinery (ChatRoutesSurface), so no changes to
// the core route table or surfaces are needed. Registration is idempotent and
// runs at module load; the sidebar's built-in Browser row (see
// chat/sidebar/index.tsx) navigates to this route.
// ---------------------------------------------------------------------------

const BrowserView = lazy(async () => ({ default: (await import('./index')).BrowserView }))

let registered = false

/** Register the /browser contributed route. Idempotent; safe to call from any
 *  module that loads first (the sidebar already does). */
export function registerBrowserSurface(): void {
  if (registered) {
    return
  }

  registered = true

  registry.register({
    id: 'browser',
    area: ROUTES_AREA,
    source: 'core',
    title: 'Agent Browser',
    order: 100,
    data: { path: '/browser' } satisfies RouteContribution,
    render: () => <BrowserView />
  })
}

registerBrowserSurface()
