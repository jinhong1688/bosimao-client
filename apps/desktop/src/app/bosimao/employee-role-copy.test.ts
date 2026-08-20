import { describe, expect, it } from 'vitest'

import { EMPLOYEE_ROLE_COPY } from './employee-role-copy'

const INTERNAL_IDS = [
  'qa',
  'director',
  'pm',
  'architect',
  'designer',
  'frontend',
  'backend',
  'devops',
  'fullstack-dev',
  'frameworker',
  'ecommerce-operations',
  'video-production'
]

const OLD_NICKNAMES = ['严过关', '大湾区靓仔', '许清楚', '高见远', '颜好看', '贾思敏', '贝洛奇', '卜宕机', '拓全栈', '框架师']

describe('employee role copy', () => {
  it('provides ten customer-readable formal job templates', () => {
    expect(Object.keys(EMPLOYEE_ROLE_COPY).sort()).toEqual([...INTERNAL_IDS].sort())

    for (const [id, role] of Object.entries(EMPLOYEE_ROLE_COPY)) {
      expect(role.title).not.toBe(id)
      expect(OLD_NICKNAMES).not.toContain(role.title)
      expect(role.title).toMatch(/[\u4e00-\u9fff]/)
      expect(role.summary.length).toBeGreaterThanOrEqual(18)
      expect(role.work.length).toBeGreaterThanOrEqual(3)
      expect(role.outputs.length).toBeGreaterThanOrEqual(3)
      expect(role.suitable.length).toBeGreaterThanOrEqual(12)
      expect(role.boundary.length).toBeGreaterThanOrEqual(12)
      expect(role.tags.length).toBeGreaterThanOrEqual(3)
    }
  })
})
