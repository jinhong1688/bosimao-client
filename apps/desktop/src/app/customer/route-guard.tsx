import { type ReactNode } from 'react'
import { Navigate, useLocation } from 'react-router-dom'

import { NEW_CHAT_ROUTE } from '@/app/routes'
import { isAdminWindow, isCustomerForbiddenPath } from './access-policy'

/**
 * 客户不可见面 fail-closed (contract §8): in the customer window every
 * hermes-native management path (/admin/*, skills, messaging, webhooks,
 * cron, agents, profiles, starmap, shell settings, command center)
 * redirects to the customer home — direct links included. The standalone
 * admin window (admin token present, P2-2) is exempt so the control center
 * keeps rendering there.
 */
export function CustomerForbiddenPathGuard({ children }: { children: ReactNode }) {
  const { pathname } = useLocation()

  if (!isAdminWindow() && isCustomerForbiddenPath(pathname)) {
    return <Navigate replace to={NEW_CHAT_ROUTE} />
  }

  return <>{children}</>
}