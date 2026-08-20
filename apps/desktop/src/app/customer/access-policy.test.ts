import { describe, expect, it } from 'vitest'

import { CUSTOMER_FORBIDDEN_PANES, CUSTOMER_FORBIDDEN_PREFIXES, isAdminWindow, isCustomerForbiddenPane, isCustomerForbiddenPath } from './access-policy'

// 客户不可见面 fail-closed (contract §8): every hermes-native management path
// must be classified as forbidden for the customer surface.
describe('isCustomerForbiddenPath (customer surface, contract §8)', () => {
  it('forbids every hermes-native management prefix', () => {
    for (const prefix of CUSTOMER_FORBIDDEN_PREFIXES) {
      expect(isCustomerForbiddenPath(prefix, true), prefix).toBe(true)
      expect(isCustomerForbiddenPath(`${prefix}/details`, true), `${prefix}/details`).toBe(true)
    }
  })

  it('strips query/hash before classifying (deep links)', () => {
    expect(isCustomerForbiddenPath('/skills?tab=mcp', true)).toBe(true)
    expect(isCustomerForbiddenPath('/settings?tab=providers', true)).toBe(true)
    expect(isCustomerForbiddenPath('/command-center#x', true)).toBe(true)
    expect(isCustomerForbiddenPath('/admin/employees?x=1', true)).toBe(true)
  })

  it('allows the customer surface routes', () => {
    expect(isCustomerForbiddenPath('/', true)).toBe(false)
    expect(isCustomerForbiddenPath('/chat', true)).toBe(false)
    expect(isCustomerForbiddenPath('/bosimao-client', true)).toBe(false)
    expect(isCustomerForbiddenPath('/bosimao-client/settings', true)).toBe(false)
    expect(isCustomerForbiddenPath('/artifacts', true)).toBe(false)
    expect(isCustomerForbiddenPath('/browser', true)).toBe(false)
    expect(isCustomerForbiddenPath('/connect', true)).toBe(false)
    // A session route is a chat, never a management path.
    expect(isCustomerForbiddenPath('/a-session-id', true)).toBe(false)
  })

  it('does not false-positive on prefixes that merely start with a forbidden word', () => {
    expect(isCustomerForbiddenPath('/settings-page-is-not-the-overlay', true)).toBe(false)
    expect(isCustomerForbiddenPath('/agents2', true)).toBe(false)
  })
})

// The admin window is the ONLY place management surfaces may render.
describe('isAdminWindow (P2-2 discriminator)', () => {
  it('is false when no admin token is injected (customer window)', () => {
    expect(isAdminWindow(undefined)).toBe(false)
    expect(isAdminWindow({} as never)).toBe(false)
    expect(isAdminWindow({ __BOSIMAO_ADMIN_TOKEN__: '' } as never)).toBe(false)
  })

  it('is true when the admin token is present (standalone admin window)', () => {
    expect(isAdminWindow({ __BOSIMAO_ADMIN_TOKEN__: 'injected' } as never)).toBe(true)
  })
})
// The customer layout tree must never host hermes-native management panes
// (contract 8 residual): files/terminal are classified fail-closed regardless
// of window mode, so the tree store can strip them on every entry path.
describe('isCustomerForbiddenPane (customer layout, contract 8 residual)', () => {
  it('classifies the hermes-native management panes', () => {
    expect(isCustomerForbiddenPane('files')).toBe(true)
    expect(isCustomerForbiddenPane('terminal')).toBe(true)
  })

  it('allows the customer content panes', () => {
    expect(isCustomerForbiddenPane('workspace')).toBe(false)
    expect(isCustomerForbiddenPane('sessions')).toBe(false)
    expect(isCustomerForbiddenPane('preview')).toBe(false)
    expect(isCustomerForbiddenPane('review')).toBe(false)
    expect(isCustomerForbiddenPane('logs')).toBe(false)
    expect(isCustomerForbiddenPane('session-tile:x')).toBe(false)
  })

  it('keeps the pane list explicit so a new management pane must opt in', () => {
    expect([...CUSTOMER_FORBIDDEN_PANES]).toEqual(['files', 'terminal'])
  })
})

describe('isCustomerForbiddenPath (internal Operator Edition, default)', () => {
  it('allows the full settings and management surfaces (restore 2026-08-09)', () => {
    expect(isCustomerForbiddenPath('/settings')).toBe(false)
    expect(isCustomerForbiddenPath('/settings?tab=providers')).toBe(false)
    expect(isCustomerForbiddenPath('/agents')).toBe(false)
    expect(isCustomerForbiddenPath('/admin')).toBe(false)
  })
})
