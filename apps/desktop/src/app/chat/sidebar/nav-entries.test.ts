import { describe, expect, it } from 'vitest'

import { BOSIMAO_SETTINGS_ROUTE } from '@/app/bosimao/register'
import { BOSIMAO_AUTOMATION_ROUTE, BOSIMAO_CONNECTORS_ROUTE } from '@/app/bosimao/register'
import { SIDEBAR_NAV } from './index'

// 客户侧栏收敛 (contract §8): the Bosimao customer sidebar exposes ONLY:
// 新建会话 / 连接器(MCP) / 自动化(cron) / 模型与集成设置.
// Hermes-native admin surfaces (skills/messaging/artifacts/browser/工作台)
// are not customer rows.
describe('sidebar nav entries (Bosimao customer surface)', () => {
  it('does not include control-center / commercial / agents / admin rows', () => {
    const ids = SIDEBAR_NAV.map(item => item.id)
    expect(ids).not.toContain('control-center')
    expect(ids).not.toContain('commercial')
    expect(ids).not.toContain('agents')
    expect(ids).not.toContain('admin')
    expect(ids).not.toContain('cron') // automation row id is 'automation'
  })

  it('hides hermes-native rows: skills / messaging / artifacts / browser / workbench', () => {
    const ids = SIDEBAR_NAV.map(item => item.id)
    expect(ids).not.toContain('skills')
    expect(ids).not.toContain('messaging')
    expect(ids).not.toContain('artifacts')
    expect(ids).not.toContain('browser')
    expect(ids).not.toContain('bosimao-client')
    expect(ids).not.toContain('connection-settings')
  })

  it('keeps the customer rows in Bosimao order', () => {
    const ids = SIDEBAR_NAV.map(item => item.id)
    expect(ids).toEqual(['new-session', 'employees', 'connectors', 'automation', 'model-integrations', 'knowledge'])
  })

  it('新建会话 row is the new-session action', () => {
    const ns = SIDEBAR_NAV.find(item => item.id === 'new-session')
    expect(ns?.label).toBe('新建会话')
    expect(ns?.action).toBe('new-session')
  })

  it('连接器 row points at the MCP / skills surface', () => {
    const connectors = SIDEBAR_NAV.find(item => item.id === 'connectors')
    expect(connectors?.label).toBe('连接器')
    expect(connectors?.route).toBe(BOSIMAO_CONNECTORS_ROUTE)
  })

  it('自动化 row points at the cron route', () => {
    const automation = SIDEBAR_NAV.find(item => item.id === 'automation')
    expect(automation?.label).toBe('自动化')
    expect(automation?.route).toBe(BOSIMAO_AUTOMATION_ROUTE)
  })

  it('模型与集成设置 row points at the settings route', () => {
    const settings = SIDEBAR_NAV.find(item => item.id === 'model-integrations')
    expect(settings?.label).toBe('模型与集成设置')
    expect(settings?.route).toBe(BOSIMAO_SETTINGS_ROUTE)
  })
})
