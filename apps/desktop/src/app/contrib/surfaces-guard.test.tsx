import { render } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'
import { createMemoryRouter, RouterProvider } from 'react-router-dom'

import { CustomerForbiddenPathGuard } from '../customer/route-guard'

// 未授权路径重定向 (contract §8): in the customer window a direct link to a
// hermes-native management route must NOT render its surface — the guard
// replaces the location with the customer home ('/'). The admin window (token
// injected) keeps the management surface.
function renderAt(pathname: string) {
  const router = createMemoryRouter(
    [
      {
        path: '*',
        element: (
          <CustomerForbiddenPathGuard>
            <div data-testid="protected-content">protected</div>
          </CustomerForbiddenPathGuard>
        )
      }
    ],
    { initialEntries: [pathname] }
  )
  render(<RouterProvider router={router} />)
  return router
}

afterEach(() => {
  delete (window as { __BOSIMAO_ADMIN_TOKEN__?: unknown }).__BOSIMAO_ADMIN_TOKEN__
})

describe('CustomerForbiddenPathGuard (fail-closed route interception)', () => {
  it('redirects /skills to the customer home in the customer window', () => {
    const router = renderAt('/skills')
    expect(router.state.location.pathname).toBe('/')
  })

  it('redirects every management path to the customer home', () => {
    for (const path of ['/admin/employees', '/admin/customers', '/messaging', '/webhooks', '/cron', '/agents', '/profiles', '/starmap', '/settings', '/command-center']) {
      const router = renderAt(path)
      expect(router.state.location.pathname, path).toBe('/')
    }
  })

  it('keeps the customer surface paths in place', () => {
    for (const path of ['/', '/chat', '/bosimao-client', '/bosimao-client/settings', '/artifacts', '/browser', '/connect']) {
      const router = renderAt(path)
      expect(router.state.location.pathname, path).toBe(path)
    }
  })

  it('keeps /admin/* reachable in the standalone admin window', () => {
    ;(window as { __BOSIMAO_ADMIN_TOKEN__?: unknown }).__BOSIMAO_ADMIN_TOKEN__ = 'injected-admin-token'
    const router = renderAt('/admin/employees')
    expect(router.state.location.pathname).toBe('/admin/employees')
  })
})