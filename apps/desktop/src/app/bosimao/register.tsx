import { lazy } from 'react'

import { registry } from '@/contrib/registry'
import { ROUTES_AREA, SIDEBAR_NAV_AREA, type RouteContribution, type SidebarNavContribution } from '../routes'

// ---------------------------------------------------------------------------
// Bosimao customer settings surface registration.
//
// The 模型与集成设置 page (/bosimao/settings) is a contributed workspace
// route rendered by the existing contributed-routes machinery. It hosts the
// per-employee git-versioned knowledge base (员工知识库) plus model &
// platform integrations. Registration is idempotent and runs at module load;
// the sidebar's 模型与集成设置 row navigates to this route.
// ---------------------------------------------------------------------------

export const BOSIMAO_SETTINGS_ROUTE = '/bosimao/settings'
export const BOSIMAO_CONNECTORS_ROUTE = '/bosimao/connectors'
export const BOSIMAO_AUTOMATION_ROUTE = '/bosimao/automation'
export const BOSIMAO_BROWSER_SHOPS_ROUTE = '/bosimao/browser-shops'
export const BOSIMAO_EMPLOYEES_ROUTE = '/bosimao/employees'
export const BOSIMAO_KNOWLEDGE_ROUTE = '/bosimao/knowledge'
export const BOSIMAO_COMPONENTS_ROUTE = '/bosimao/components'

const BosimaoConnectorsView = lazy(async () => ({ default: (await import('./connectors')).BosimaoConnectorsPage }))
const BosimaoAutomationView = lazy(async () => ({ default: (await import('./automation')).BosimaoAutomationPage }))
const BosimaoBrowserShopsView = lazy(async () => ({ default: (await import('./browser-shops')).BosimaoBrowserShopsPage }))
const BosimaoEmployeesView = lazy(async () => ({ default: (await import('./employees')).BosimaoEmployeesPage }))
const BosimaoKnowledgeView = lazy(async () => ({ default: (await import('./knowledge')).BosimaoKnowledgePage }))
const BosimaoSettingsView = lazy(async () => ({ default: (await import('./settings')).BosimaoSettingsPage }))
const BosimaoComponentsView = lazy(async () => ({ default: (await import('./components-gallery')).BosimaoComponentsGalleryPage }))

let registered = false

/** Register the /bosimao/* contributed routes. Idempotent. */
export function registerBosimaoSettingsSurface(): void {
  if (registered) {
    return
  }

  registered = true

  registry.register({
    id: 'bosimao-components-nav',
    area: SIDEBAR_NAV_AREA,
    source: 'core',
    title: '组件库',
    data: { codicon: 'symbol-color', label: '组件库', path: BOSIMAO_COMPONENTS_ROUTE } satisfies SidebarNavContribution
  })

  registry.register({
    id: 'bosimao-components',
    area: ROUTES_AREA,
    source: 'core',
    title: '组件库',
    order: 100,
    data: { path: BOSIMAO_COMPONENTS_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoComponentsView />
  })

  registry.register({
    id: 'bosimao-settings',
    area: ROUTES_AREA,
    source: 'core',
    title: '模型与集成设置',
    order: 110,
    data: { path: BOSIMAO_SETTINGS_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoSettingsView />
  })

  registry.register({
    id: 'bosimao-connectors',
    area: ROUTES_AREA,
    source: 'core',
    title: '连接器',
    order: 111,
    data: { path: BOSIMAO_CONNECTORS_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoConnectorsView />
  })

  registry.register({
    id: 'bosimao-automation',
    area: ROUTES_AREA,
    source: 'core',
    title: '自动化',
    order: 112,
    data: { path: BOSIMAO_AUTOMATION_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoAutomationView />
  })

  registry.register({
    id: 'bosimao-browser-shops',
    area: ROUTES_AREA,
    source: 'core',
    title: '店铺浏览器',
    order: 113,
    data: { path: BOSIMAO_BROWSER_SHOPS_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoBrowserShopsView />
  })

  registry.register({
    id: 'bosimao-employees',
    area: ROUTES_AREA,
    source: 'core',
    title: '员工',
    order: 115,
    data: { path: BOSIMAO_EMPLOYEES_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoEmployeesView />
  })

  registry.register({
    id: 'bosimao-knowledge',
    area: ROUTES_AREA,
    source: 'core',
    title: '知识库',
    order: 116,
    data: { path: BOSIMAO_KNOWLEDGE_ROUTE } satisfies RouteContribution,
    render: () => <BosimaoKnowledgeView />
  })
}

registerBosimaoSettingsSurface()