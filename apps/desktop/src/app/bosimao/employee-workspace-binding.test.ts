import { describe, expect, it } from 'vitest'

import { bindingKindLabel, bindingStatusLabel, buildBindingCreateParams } from './employee-workspace-binding'

describe('employee workspace binding contract', () => {
  it('builds the narrow read-only RPC payload without authority fields', () => {
    expect(buildBindingCreateParams('emp-1', 'project', ' 官网项目 ', 'D:\\work\\site\nrepo-a，media-1')).toEqual({
      employee_id: 'emp-1',
      kind: 'project',
      display_name: '官网项目',
      access: 'read',
      scope: {
        allow_roots: ['D:\\work\\site', 'repo-a', 'media-1'],
        resource_ids: [],
      },
    })
  })

  it('provides Chinese labels for supported kinds and states', () => {
    expect(['project', 'store', 'media'].map(kind => bindingKindLabel(kind as 'project' | 'store' | 'media'))).toEqual([
      '开发项目',
      '运营店铺',
      '视频素材库',
    ])
    expect(['not_connected', 'connected', 'revoked'].map(bindingStatusLabel)).toEqual(['未连接', '已连接', '已撤销'])
  })
})
