import { describe, expect, it } from 'vitest'

import { EMPLOYEE_ROLE_CAPABILITIES, getEmployeeRoleCapability } from './employee-role-capabilities'

const CUSTOMER_ROLES = ['fullstack-dev', 'frontend', 'backend', 'ecommerce-operations', 'video-production']

describe('employee role capability registry', () => {
  it('declares business objects, permissions, protections, and evidence for customer roles', () => {
    for (const roleId of CUSTOMER_ROLES) {
      const role = getEmployeeRoleCapability(roleId)
      expect(role, roleId).not.toBeNull()
      expect(role?.workObjectKinds.length).toBeGreaterThan(0)
      expect(role?.requiredConnections.length).toBeGreaterThan(0)
      expect(role?.defaultPermissions.length).toBeGreaterThan(0)
      expect(role?.deliverables.length).toBeGreaterThan(0)
      expect(role?.evidence.length).toBeGreaterThan(0)
      expect(role?.harnessProtections.length).toBeGreaterThan(0)
    }
  })

  it('keeps high-risk customer effects out of default permissions', () => {
    for (const role of Object.values(EMPLOYEE_ROLE_CAPABILITIES)) {
      expect(role.defaultPermissions).not.toContain('publish')
      expect(role.defaultPermissions).not.toContain('financial')
      expect(role.defaultPermissions).not.toContain('delete')
    }
  })

  it('requires confirmation for externally visible or destructive effects', () => {
    expect(EMPLOYEE_ROLE_CAPABILITIES['fullstack-dev'].approvalRequiredFor).toEqual(expect.arrayContaining(['publish', 'delete']))
    expect(EMPLOYEE_ROLE_CAPABILITIES['ecommerce-operations'].approvalRequiredFor).toEqual(
      expect.arrayContaining(['external-send', 'publish', 'financial'])
    )
    expect(EMPLOYEE_ROLE_CAPABILITIES['video-production'].approvalRequiredFor).toEqual(
      expect.arrayContaining(['external-send', 'publish', 'delete'])
    )
  })

  it('returns null for an unknown role instead of inventing capability', () => {
    expect(getEmployeeRoleCapability('unknown-role')).toBeNull()
  })
})
