import { atom } from 'nanostores'

import { readCustomerSession, type CustomerSession } from '@/app/customer/customer-session'

/**
 * Customer identity atom (第1层): the server-issued customer session from
 * `apps/bosimao-client`'s sessionStorage. Read once at startup and refreshed
 * by the login view's poller while the /client/login iframe is mounted.
 * The shell never invents this identity — it only appears after the client
 * login page completes a real CloudBase + server-session flow.
 */
export const $customerSession = atom<CustomerSession | null>(readCustomerSession())

export function refreshCustomerSession(): CustomerSession | null {
  const next = readCustomerSession()
  if (next !== $customerSession.get()) {
    $customerSession.set(next)
  }
  return next
}

export function clearCustomerSession(): void {
  $customerSession.set(null)
}
