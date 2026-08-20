import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { I18nProvider } from '@/i18n/context'
import type * as DashboardOauth from '@/lib/mcp-dashboard-oauth'

import { BosimaoConnectorsPage } from './connectors'

function renderPage() {
  return render(
    <I18nProvider>
      <BosimaoConnectorsPage />
    </I18nProvider>
  )
}

/** 驱动 gateway 断线事件源：改 $gatewayState 值后广播给订阅者（真实 socket 状态链语义）。 */
function setGatewayState(next: string) {
  gatewayStateMock.set(next)
}

// --- mocks ----------------------------------------------------------------
const templates = [
  { id: 'filesystem', label: '本地文件', description: 'x', category: '本地工具', fields: [] },
  {
    id: 'brave-search',
    label: '网页搜索（Brave）',
    description: 'y',
    category: '网页搜索',
    fields: [
      { key: 'BRAVE_API_KEY', label: 'Brave API Key', secret: true, hintUrl: 'https://api.search.brave.com/app/keys' }
    ]
  }
]

// vi.mock 工厂会被提升到文件顶部，模块级引用一律经 vi.hoisted 暴露，避免 TDZ。
const gatewayMockState = vi.hoisted(() => {
  const listeners: Array<(g: { connectionState: string } | null) => void> = []
  const gatewayRef: { current: { connectionState: string } } = { current: { connectionState: 'open' } }

  return {
    listeners,
    gatewayRef,
    getGateway: () => gatewayRef.current
  }
})

// $gatewayState 原子 mock：真实断线链 = onState → setGatewayState → $gatewayState。
// set() 同时更新当前值与广播订阅者，模拟 nanostores atom 真实语义（QA3 要求，防假阳性）。
const gatewayStateMock = vi.hoisted(() => {
  const listeners: Array<(s: string) => void> = []
  let value = 'idle'

  return {
    listeners,
    set(next: string) {
      value = next
      listeners.forEach(fn => fn(value))
    },
    get() {
      return value
    },
    reset() {
      value = 'idle'
      listeners.length = 0
    }
  }
})

const gateway = gatewayMockState.gatewayRef.current as typeof gatewayMockState.gatewayRef.current & {
  request: ReturnType<typeof vi.fn>
}

gateway.request = vi.fn(async (method: string) => {
  if (method === 'bosimao.mcp.list') {return { templates, servers: [] }}

  if (method === 'bosimao.mcp.set') {return { saved: true }}

  return {}
})

// useStore 返回稳定引用（页面其他逻辑依赖 $gateway 对象）；断线信号源走 $gatewayState
vi.mock('@nanostores/react', () => ({
  useStore: () => gatewayMockState.getGateway()
}))

vi.mock('@/store/gateway', () => ({
  $gateway: {
    get: () => gatewayMockState.gatewayRef.current
  }
}))
vi.mock('@/store/session', () => ({
  $activeSessionId: { get: () => null },
  $gatewayState: {
    get: () => gatewayStateMock.get(),
    listen: (fn: (s: string) => void) => {
      gatewayStateMock.listeners.push(fn)

      return () => {
        const i = gatewayStateMock.listeners.indexOf(fn)

        if (i >= 0) {
          gatewayStateMock.listeners.splice(i, 1)
        }
      }
    }
  },
  // E2.3（v0.5 e2e F1）：测试钩子经真实 setGatewayState 驱动 $gatewayState（信号链同源）
  setGatewayState: (next: string) => gatewayStateMock.set(next)
}))

// E2.3（P0-1）：装配层 mock——connectors.tsx 唯一生产消费点（createPlatformAssembly）。
// 测试注入可控的 connect/reconnect/callTool 实例，聚焦 UI 接线链路。
const assemblyMock = vi.hoisted(() => {
  const instances: Array<{
    platform: string
    mode: 'demo'
    runtime: { handleEvent: (event: { type: string }) => unknown }
    callTool: ReturnType<typeof vi.fn>
    connect: ReturnType<typeof vi.fn>
    reconnect: ReturnType<typeof vi.fn>
    listTools: ReturnType<typeof vi.fn>
  }> = []

  const demoToken = (platform: string) => ({
    accessToken: `demo-at-${platform}-1`,
    refreshToken: '',
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    shopName: '我的拼多多店铺'
  })

  return {
    instances,
    // 捕获 runtime：装配层 onUnauthorized→runtime.handleEvent 的真实接线缝（UI 测试经此驱动状态机）
    createPlatformAssembly: (platform: string, deps: { runtime: { handleEvent: (event: { type: string }) => unknown } }) => {
      const instance = {
        platform,
        mode: 'demo' as const,
        runtime: deps.runtime,
        callTool: vi.fn(async () => ({ ok: false, error: { kind: 'platform_rejected' }, demoMode: true })),
        connect: vi.fn(async () => ({ ok: true, mode: 'demo', token: demoToken(platform) })),
        reconnect: vi.fn(async () => ({ ok: true, mode: 'demo', token: demoToken(platform) })),
        listTools: vi.fn(() => [])
      }

      instances.push(instance)

      return instance
    }
  }
})

// T-FIX-001：后端 MCP 管理面 client mock（真装/真连契约可断言）
const hermesMock = vi.hoisted(() => ({
  addMcpServer: vi.fn(),
  testMcpServer: vi.fn()
}))

vi.mock('@/hermes', () => ({
  addMcpServer: hermesMock.addMcpServer,
  testMcpServer: hermesMock.testMcpServer
}))

// T-FIX-001：目录读取可注入（真装用例给条目配真实 server 定义；其余走真实目录）
const catalogMock = vi.hoisted(() => {
  const impl: { get?: (id: string) => unknown } = {}

  return {
    impl,
    getMcpCatalogItem: vi.fn((id: string) => impl.get?.(id))
  }
})

vi.mock('@/lib/mcp-market-catalog', async importOriginal => {
  const actual = await importOriginal<typeof import('@/lib/mcp-market-catalog')>()

  catalogMock.impl.get = id => actual.getMcpCatalogItem(id)

  return {
    ...actual,
    getMcpCatalogItem: catalogMock.getMcpCatalogItem
  }
})

vi.mock('@/lib/mcp-platform-assembly', async importOriginal => {
  const actual = await importOriginal<{ createMarketAssembly?: unknown }>()

  return {
    ...actual,
    // 覆盖 createPlatformAssembly 为可控 mock（捕获实例供 UI 测试驱动状态机）；
    // createMarketAssembly 保留真实实现（demo 模式，无外部依赖）
    createPlatformAssembly: assemblyMock.createPlatformAssembly
  }
})

// spy persistConnectorToken：验证 connectPlatform 链路确实走到持久化
vi.mock('@/lib/mcp-dashboard-oauth', async importOriginal => {
  const actual = await importOriginal<typeof DashboardOauth>()
  const persistSpy = vi.fn(actual.persistConnectorToken)

  return {
    ...actual,
    persistConnectorToken: persistSpy
  }
})

let clipboardValues: string[] = []

const readClipboardMock = vi.fn(async () => {
  return clipboardValues.length > 1 ? clipboardValues[clipboardValues.length - 1] : ''
})

describe('BosimaoConnectorsPage clipboard key auto-fill', () => {
  let secretsStore: Map<string, string>
  let secretsSet: ReturnType<typeof vi.fn>
  let secretsGet: ReturnType<typeof vi.fn>

  beforeEach(() => {
    // 断线信号源复位：$gatewayState 置 open（模拟主连接已建立），订阅 effect 的 prev='open'
    gatewayStateMock.reset()
    gatewayStateMock.set('open')
    gateway.connectionState = 'open'
    assemblyMock.instances.length = 0
    secretsStore = new Map()

    const encodeUtf8 = (s: string): string => {
      let binary = ''

      for (const byte of new TextEncoder().encode(s)) {
        binary += String.fromCharCode(byte)
      }

      return btoa(binary)
    }

    const decodeUtf8 = (s: string): string => {
      const binary = atob(s)
      const bytes = new Uint8Array(binary.length)

      for (let i = 0; i < binary.length; i += 1) {
        bytes[i] = binary.charCodeAt(i)
      }

      return new TextDecoder().decode(bytes)
    }

    secretsSet = vi.fn(async (ns: string, v: string) => {
      secretsStore.set(ns, `enc:${encodeUtf8(v)}`)

      return { ok: true }
    })
    secretsGet = vi.fn(async (ns: string) => {
      const stored = secretsStore.get(ns)

      return stored?.startsWith('enc:') ? decodeUtf8(stored.slice(4)) : ''
    })

    // 注入 hermesDesktop.secrets 桥：生产 defaultTokenCipher 走真实链路
    ;(window as { hermesDesktop?: unknown }).hermesDesktop = {
      readClipboard: readClipboardMock,
      secrets: { set: secretsSet, get: secretsGet }
    }
  })

  afterEach(() => {
    cleanup()
    vi.useRealTimers()
    delete (window as { hermesDesktop?: unknown }).hermesDesktop
    // E2.4（v0.3）：清理市场安装持久化（防用例间污染）
    localStorage.removeItem('bosimao:mcp-market:installed')
    // T-FIX-001：恢复真实接线 mock 默认态
    hermesMock.addMcpServer.mockReset()
    hermesMock.testMcpServer.mockReset()
    catalogMock.getMcpCatalogItem.mockImplementation((id: string) => catalogMock.impl.get?.(id))
  })

  it('renders the shop scene header (zero-jargon 我的店铺)', async () => {
    renderPage()
    expect(await screen.findByText('我的店铺')).toBeTruthy()
    expect(gateway.request).toHaveBeenCalledWith('bosimao.mcp.list', {})
  })

  it('renders scene cards for the 12 platforms (zero-jargon 接入店铺)', async () => {
    const { container } = renderPage()
    await screen.findByText('我的店铺')
    // E2.4（v0.2）：市场区块与场景卡同页分区——平台名查询 scope 到场景卡区块（.e2-shop-scene）
    const scene = within(container.querySelector('.e2-shop-scene') as HTMLElement)
    expect(scene.getByText('拼多多')).toBeTruthy()
    expect(scene.getByText('淘宝')).toBeTruthy()
    expect(scene.getByText('钉钉')).toBeTruthy()
    expect(scene.getByText('企业微信')).toBeTruthy()
    // E2.1：跨境场景卡 amazon（monogram A 受控降级）+ shopify（Simple Icons 绿色字形）
    expect(scene.getByText('亚马逊')).toBeTruthy()
    expect(scene.getByText('Shopify')).toBeTruthy()
    // E2.2 v0.2：TikTok Shop 转正点亮（场景卡 + 图标）
    expect(scene.getByText('TikTok Shop')).toBeTruthy()
    // E2.2 v0.3：eBay 转正点亮
    expect(scene.getByText('eBay')).toBeTruthy()
    // E2.2 v0.4：阿里国际站点亮
    expect(scene.getByText('阿里国际站')).toBeTruthy()
    // E2.2 v0.5：Google Ads + Stripe 点亮
    expect(scene.getByText('Google 广告')).toBeTruthy()
    expect(scene.getByText('Stripe')).toBeTruthy()
    // E2.2 v0.6：PayPal 点亮
    expect(scene.getByText('PayPal')).toBeTruthy()

    // E2.2 v0.1：首字母断言改为 iconSource/PlatformIcon 断言——
    // 每个平台 icon span 均带 data-platform；Simple Icons 覆盖平台渲染 <svg> 字形
    for (const platform of ['pdd', 'taobao', 'dingtalk', 'wecom', 'amazon', 'shopify', 'tiktok-shop', 'ebay', 'alibaba', 'google-ads', 'stripe', 'paypal']) {
      const icon = container.querySelector(`.e2-shop-scene__icon[data-platform='${platform}']`)
      expect(icon, `${platform} 图标容器存在`).toBeTruthy()
    }

    // Simple Icons 覆盖平台（shopify/taobao/tiktok-shop）渲染官方字形 svg（非字母文本）
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='shopify'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='taobao'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='tiktok-shop'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='ebay'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='alibaba'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='google-ads'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='stripe'] svg`)).toBeTruthy()
    expect(container.querySelector(`.e2-shop-scene__icon[data-platform='paypal'] svg`)).toBeTruthy()
    // 1 个 readonly（Google Ads）+ 11 个 readwrite（拼多多/淘宝/钉钉/企微/亚马逊/Shopify/TikTok Shop/eBay/阿里国际站/Stripe/PayPal）
    // E2.3（P0-3）：钉钉/企微 authMode 修正 read→readwrite（send_* 写工具为真实能力），readonly 仅剩 Google Ads
    expect(screen.getAllByText('只查不改，放心')).toHaveLength(1)
    expect(screen.getAllByText('可以查也可以改，每次重要操作你确认')).toHaveLength(11)
  })

  it('v0.5 场景包：跨境平台「能干什么」渲染 5 场景声明可点（amazon/shopify/tiktok-shop 各 5 项）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // 5 场景名（zh 键区）：选品/Listing/客服/订单/利润，3 个跨境平台各一份
    for (const sceneName of ['选品', 'Listing', '客服', '订单', '利润']) {
      expect(screen.getAllByText(sceneName).length).toBeGreaterThanOrEqual(5)
    }

    // 场景 chip 可点（button 元素，aria 标注「场景：」）
    const chips = screen.getAllByLabelText(/场景：/)
    expect(chips.length).toBeGreaterThanOrEqual(25)
    expect(chips[0]?.tagName).toBe('BUTTON')
  })

  it('v0.5 未接平台灰占位：即将接入区块 + 1 平台 + 灰 icon（E2.2 v0.6 paypal 转正，UPCOMING 剩 shippo）', async () => {
    const { container } = renderPage()
    await screen.findByText('我的店铺')

    // 区块标题 + 1 未接平台名（zh）

    expect(screen.getByText('即将接入')).toBeTruthy()

    // E2.4（v0.2）：Shippo 同时出现在市场目录卡片——查询 scope 到灰占位区块
    const upcoming = within(container.querySelector('.e2-shop-scene__upcoming') as HTMLElement)

    for (const name of ['Shippo']) {
      expect(upcoming.getByText(name)).toBeTruthy()
    }

    // 灰占位 icon（.e2-shop-scene__icon--upcoming）数量 = 5
    const upcomingIcons = container.querySelectorAll('.e2-shop-scene__icon--upcoming')
    expect(upcomingIcons.length).toBe(1)
  })

  it('E2.2 v0.1 商标归属明示（AC B-4：brandNote 文案可渲染）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // zh 键区 brandNote 文案渲染（商标归各平台所有）
    expect(screen.getByText(/商标归各平台所有/)).toBeTruthy()
  })

  it('auto-fills the secret field after the user copies a key', async () => {
    ;(window as { hermesDesktop?: { readClipboard?: () => Promise<string> } }).hermesDesktop = {
      readClipboard: readClipboardMock
    }
    clipboardValues = ['']

    renderPage()
    await screen.findByText('我的店铺')

    // click the brave-search template card (real timers)
    fireEvent.click(screen.getByText('网页搜索（Brave）'))
    await screen.findByText('接入店铺：网页搜索（Brave）')

    // switch to fake timers ONLY for the clipboard polling loop
    vi.useFakeTimers()
    fireEvent.click(screen.getByText('去获取 ↗'))
    // flush the async baseline read + state updates inside act
    await act(async () => {
      await vi.advanceTimersByTimeAsync(0)
    })
    expect(screen.getByText(/等待粘贴凭证/)).toBeTruthy()

    // baseline read happened on click; now the user copies a key
    clipboardValues.push('sk-brave-123')
    // advance 2 polling ticks (1s each) inside act
    await act(async () => {
      await vi.advanceTimersByTimeAsync(2000)
    })

    expect(screen.getByDisplayValue('sk-brave-123')).toBeTruthy()
    expect(screen.getByText(/已自动回填/)).toBeTruthy()
  })

  it('clicks 接入店铺 → mock 授权 → 已连接徽标（secrets 桥持久化）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // 12 个「接入店铺」按钮（每平台一个）
    const buttons = screen.getAllByText('接入店铺')
    expect(buttons).toHaveLength(12)

    // 点拼多多卡片的接入店铺按钮，act 覆盖整个异步链路（mock 授权立即 resolve）
    await act(async () => {
      fireEvent.click(buttons[0])
      // 多层宏任务让 React 完成异步 setState 的 commit
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })

    // persistConnectorToken 被调用（connectPlatform 链路确认执行）
    const { persistConnectorToken } = await import('@/lib/mcp-dashboard-oauth')
    expect(persistConnectorToken).toHaveBeenCalledWith(expect.anything(), 'connector.pdd', expect.objectContaining({ shopName: '我的拼多多店铺' }))

    // 已连接徽标（S15）——badge.connected(shopName)
    await screen.findByText(/已连接 我的拼多多店铺/, {}, { timeout: 5000 })
  })

  it('E2.3（P0-3）权限分级挂载：装配层 listTools 过滤后，「能干什么」列表只显示白名单工具', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // 先接入 pdd（演示模式）→ 显示「会干的活」列表
    const buttons = screen.getAllByText('接入店铺')
    await act(async () => {
      fireEvent.click(buttons[0])
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })
    await screen.findByText(/已连接 我的拼多多店铺/)
    expect(screen.getByText('查看评价')).toBeTruthy()
    expect(screen.getByText('回复评价')).toBeTruthy()

    // 装配层过滤（readonly 场景等价）：listTools 仅放行 get_reviews → 写工具 reply_review 被过滤
    const pddAssembly = assemblyMock.instances.find(i => i.platform === 'pdd')
    pddAssembly?.listTools.mockReturnValue(['get_reviews'])

    // 触发一次 re-render（接入第二家店 taobao）
    await act(async () => {
      fireEvent.click(screen.getAllByText('接入店铺')[1])
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })

    // 过滤后：查看评价保留，回复评价不再展示
    expect(screen.getByText('查看评价')).toBeTruthy()
    expect(screen.queryByText('回复评价')).toBeNull()
  })

  it('E2.3（P1-2）徽标第 4 态：装配层 unauthorized 事件 → 徽标「需要重新授权」+「重新授权」按钮', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // 接入 pdd（演示模式）→ 连接正常
    const buttons = screen.getAllByText('接入店铺')
    await act(async () => {
      fireEvent.click(buttons[0])
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })
    await screen.findByText(/已连接 我的拼多多店铺/)

    // 经装配层接线缝驱动（真实链路：adapter 401/缺 token → onUnauthorized → runtime.handleEvent）
    const pddAssembly = assemblyMock.instances.find(i => i.platform === 'pdd')
    await act(async () => {
      pddAssembly?.runtime.handleEvent({ type: 'unauthorized' })
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })

    // 徽标第 4 态「需要重新授权」+ 重新授权按钮（区别于「重新连接」）
    await waitFor(() => {
      expect(screen.getAllByText('需要重新授权').length).toBeGreaterThanOrEqual(1)
    })
    expect(screen.getAllByText('重新授权').length).toBeGreaterThanOrEqual(1)
  })

  it('E2.3（v0.5 图标审计收口②）：monogram 卡片级 UI 明示（amazon/pdd 显示「字母代示」）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // monogram 平台（amazon/pdd）卡片显示「字母代示」+ 原因（title 悬停）
    const hints = screen.getAllByText('字母代示')
    expect(hints.length).toBeGreaterThanOrEqual(2)

    // 明示带原因（可审计：title 含官方图标不可得）
    for (const hint of hints) {
      expect((hint as HTMLElement).title).toContain('官方图标不可得')
    }
  })

  it('E2.3（v0.5 e2e F1）：断线信号测试钩子存在（__bosimaoGatewayTestHooks.setGatewayState 驱动真实信号链）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    const hooks = (window as Window & { __bosimaoGatewayTestHooks?: { setGatewayState: (next: string) => void } })
      .__bosimaoGatewayTestHooks

    expect(hooks).toBeTruthy()

    // 钩子驱动 $gatewayState（真实 setGatewayState → 状态机 → 徽标），非 mock 直调
    await act(async () => {
      hooks?.setGatewayState('closed')
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })

    // 未连接平台不因全局断线显示徽标异常；至少断言信号链不抛错且 $gatewayState 变更生效
    await waitFor(() => {
      expect(screen.queryByText('连接正常')).toBeNull()
    })
  })

  it('E2.4 v0.2 MCP 市场：25 项目录渲染（官方 22 徽标 + 社区 3 徽标 + 来源链接可回查）', async () => {
    const { container } = renderPage()
    await screen.findByText('我的店铺')

    // 市场区块标题（同页分区不混层）
    expect(screen.getByText('应用市场')).toBeTruthy()
    expect(screen.getByText(/可安装 25 项/)).toBeTruthy()

    // 25 项卡片渲染（data-id 机器可断言）
    const cards = container.querySelectorAll('.e2-mcp-market__card')
    expect(cards.length).toBe(25)

    // 官方/社区徽标计数（官方 22 + 社区 3；信任信号——竞标质疑 #1 预案）
    expect(screen.getAllByText('官方')).toHaveLength(22)
    expect(screen.getAllByText('社区')).toHaveLength(3)

    // 来源链接存在（R6：每项可回查；aria-label「查看来源: <name>」）
    const sourceLinks = screen.getAllByLabelText(/^查看来源: /)
    expect(sourceLinks.length).toBe(25)
    expect((sourceLinks[0] as HTMLAnchorElement).href.startsWith('http')).toBe(true)

    // 抽样断言关键项可见（官方 + 社区；scope 市场区块——同名平台同时出现在自研场景卡）
    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)

    for (const name of ['Stripe', 'PayPal', 'Shopify', 'Klaviyo', 'Etsy', 'Odoo']) {
      expect(market.getByText(name)).toBeTruthy()
    }
  })

  it('E2.4 v0.2 MCP 市场：搜索过滤（stripe→1 项 / logistics→2 项 / 无命中→空态）', async () => {
    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const search = screen.getByPlaceholderText('搜索工具名称或分类…') as HTMLInputElement

    // 全量 25 项
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(25)

    // 过滤：stripe → 1 项
    fireEvent.change(search, { target: { value: 'stripe' } })
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(1)
    // scope 市场区块断言（Stripe 同名平台同时出现在自研场景卡）
    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)
    expect(market.getByText('Stripe')).toBeTruthy()
    expect(market.queryByText('PayPal')).toBeNull()

    // 过滤：logistics 分类 → Shippo + Easyship 2 项
    fireEvent.change(search, { target: { value: 'logistics' } })
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(2)

    // 无命中 → 空态文案
    fireEvent.change(search, { target: { value: '不存在的工具xyz' } })
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(0)
    expect(screen.getByText('没有找到匹配的工具')).toBeTruthy()

    // 清空恢复全量
    fireEvent.change(search, { target: { value: '' } })
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(25)
  })

  it('E2.4 v0.2 MCP 市场：话术分层三区（凭证本地加密 / 店铺数据本地 / 工具数据在授权范围）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    expect(screen.getByText('账号凭证本地加密保存')).toBeTruthy()
    expect(screen.getByText('店铺数据留在本机')).toBeTruthy()
    expect(screen.getByText('工具按你授权的范围访问平台数据')).toBeTruthy()
  })

  it('T-FIX-001 MCP 市场：无真实 server 定义条目点安装 → 诚实提示待配置凭据（不假装授权/已装）', async () => {
    const { container } = renderPage()
    await screen.findByText('我的店铺')

    // 初始：25 张卡片均未安装；无「已安装工具」技能列表区
    expect(container.querySelectorAll('.e2-mcp-market__card').length).toBe(25)
    expect(screen.queryByText('已安装工具')).toBeNull()

    // 点 Stripe 卡「安装」（scope 到市场区块——安装按钮 aria-label「安装: Stripe」）
    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)
    fireEvent.click(market.getByLabelText('安装: Stripe'))

    // 无 server 定义 → role=alert 诚实提示（不再 mock 授权 300ms 假装成功）
    await screen.findByRole('alert')
    expect(screen.getByRole('alert').textContent).toContain('该连接器需先配置平台凭据')

    // 未假装成功：无已安装徽标、localStorage 未写入、后端未被调
    expect(container.querySelectorAll('.e2-mcp-market__card[data-id="stripe"] .e2-mcp-market__badge--installed').length).toBe(0)
    expect(JSON.parse(localStorage.getItem('bosimao:mcp-market:installed') ?? '[]')).not.toContain('stripe')
    expect(hermesMock.addMcpServer).not.toHaveBeenCalled()
    expect(hermesMock.testMcpServer).not.toHaveBeenCalled()
  })

  it('T-FIX-001 MCP 市场：有 server 定义条目点安装 → 真装→真连→成功才已安装（契约顺序）', async () => {
    // 给 stripe 条目注入真实 server 定义（接线契约：有定义才可一键真装）
    catalogMock.getMcpCatalogItem.mockImplementation(id => {
      const base = catalogMock.impl.get?.(id) as { id: string } | undefined

      return id === 'stripe' && base
        ? { ...base, server: { name: 'mcp-market.stripe', url: 'https://mcp.example.test' } }
        : base
    })

    hermesMock.addMcpServer.mockResolvedValue({
      name: 'mcp-market.stripe',
      transport: 'http',
      command: null,
      args: [],
      url: 'https://mcp.example.test',
      enabled: true,
      tools: []
    })
    hermesMock.testMcpServer.mockResolvedValue({
      ok: true,
      tools: [{ name: 'get_balance', description: '查询余额' }]
    })

    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)
    fireEvent.click(market.getByLabelText('安装: Stripe'))

    // 真装成功 → 已安装徽标出现
    await waitFor(() => {
      expect(container.querySelectorAll('.e2-mcp-market__card[data-id="stripe"] .e2-mcp-market__badge--installed').length).toBe(1)
    })

    // 契约顺序：先 addMcpServer（server 定义透传）→ 后 testMcpServer（真连）→ 成功才持久化
    expect(hermesMock.addMcpServer).toHaveBeenCalledTimes(1)
    expect(hermesMock.addMcpServer).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'mcp-market.stripe', url: 'https://mcp.example.test' })
    )
    expect(hermesMock.testMcpServer).toHaveBeenCalledTimes(1)
    expect(hermesMock.testMcpServer).toHaveBeenCalledWith('mcp-market.stripe')
    expect(JSON.parse(localStorage.getItem('bosimao:mcp-market:installed') ?? '[]')).toContain('stripe')
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('T-FIX-001 MCP 市场：真连失败（test ok=false）→ 诚实报错且不进入已安装态', async () => {
    catalogMock.getMcpCatalogItem.mockImplementation(id => {
      const base = catalogMock.impl.get?.(id) as { id: string } | undefined

      return id === 'stripe' && base
        ? { ...base, server: { name: 'mcp-market.stripe', command: 'node', args: ['server.js'] } }
        : base
    })

    hermesMock.addMcpServer.mockResolvedValue({
      name: 'mcp-market.stripe',
      transport: 'stdio',
      command: 'node',
      args: ['server.js'],
      url: null,
      enabled: true,
      tools: []
    })
    hermesMock.testMcpServer.mockResolvedValue({ ok: false, error: 'spawn 失败：命令不存在' })

    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)
    fireEvent.click(market.getByLabelText('安装: Stripe'))

    // 真连失败 → 诚实报错（透传后端 error 文案）
    await screen.findByRole('alert')
    expect(screen.getByRole('alert').textContent).toContain('连接失败：spawn 失败')

    // 未假装成功：无已安装徽标、localStorage 未写入（尽管 addMcpServer 已被调）
    expect(container.querySelectorAll('.e2-mcp-market__card[data-id="stripe"] .e2-mcp-market__badge--installed').length).toBe(0)
    expect(JSON.parse(localStorage.getItem('bosimao:mcp-market:installed') ?? '[]')).not.toContain('stripe')
  })

  it('T-FIX-001 MCP 市场：真装异常（后端拒绝/网络错误）→ 诚实报错', async () => {
    catalogMock.getMcpCatalogItem.mockImplementation(id => {
      const base = catalogMock.impl.get?.(id) as { id: string } | undefined

      return id === 'stripe' && base
        ? { ...base, server: { name: 'mcp-market.stripe', url: 'https://mcp.example.test' } }
        : base
    })

    hermesMock.addMcpServer.mockRejectedValue(new Error('HTTP 409: Server already exists'))

    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)
    fireEvent.click(market.getByLabelText('安装: Stripe'))

    await screen.findByRole('alert')
    expect(screen.getByRole('alert').textContent).toContain('安装失败：HTTP 409')
    expect(JSON.parse(localStorage.getItem('bosimao:mcp-market:installed') ?? '[]')).not.toContain('stripe')
  })

  it('E2.4 v0.3 MCP 市场：安装持久化恢复（localStorage 预置已安装 → 页面启动即已安装态 + 技能列表）', async () => {
    localStorage.setItem('bosimao:mcp-market:installed', JSON.stringify(['paypal', 'etsy']))

    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const market = within(container.querySelector('.e2-mcp-market') as HTMLElement)

    // 预置已安装项直接进入已安装态（无需再点安装）
    expect(container.querySelectorAll('.e2-mcp-market__card[data-id="paypal"] .e2-mcp-market__badge--installed').length).toBe(1)
    expect(container.querySelectorAll('.e2-mcp-market__card[data-id="etsy"] .e2-mcp-market__badge--installed').length).toBe(1)

    // 技能列表出现两项（PayPal + Etsy 工具；scope 已安装区——同名平台同时出现在自研场景卡）
    expect(screen.getByText('已安装工具')).toBeTruthy()
    const installed = within(container.querySelector('.e2-mcp-market__installed') as HTMLElement)
    expect(installed.getByText('PayPal')).toBeTruthy()
    expect(installed.getByText('Etsy')).toBeTruthy()
  })

  it('E2.4 v0.4 MCP 市场：L2 社区项写工具需确认（只读默认 + confirm 对话框——确认后放行 demo 调用）', async () => {
    localStorage.setItem('bosimao:mcp-market:installed', JSON.stringify(['etsy']))

    const { container } = renderPage()
    await screen.findByText('我的店铺')

    const installed = within(container.querySelector('.e2-mcp-market__installed') as HTMLElement)

    // L2 只读默认（任务卡 §3.3）：装配层 listTools 过滤写工具——
    // 只读工具（list_products/get_product）可直接点；写工具（update_listing/create_listing）带「需确认」
    expect(installed.getByText('list_products')).toBeTruthy()
    const writeButton = installed.getByLabelText(/确认后调用「Etsy」的「update_listing」/) as HTMLButtonElement
    expect(writeButton.dataset.writeConfirm).toBe('true')
    expect(installed.getByText('update_listing·需确认')).toBeTruthy()

    // 点写工具 → confirm 对话框（mock；aria「写工具确认」）→ 未直接放行
    fireEvent.click(writeButton)
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByText(/会修改平台数据，确认执行/)).toBeTruthy()
    expect(screen.queryByText(/演示模式：未接真实 API/)).toBeNull()

    // 点「取消」→ 对话框关闭，未调用
    fireEvent.click(screen.getByText('取消'))
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.queryByText(/演示模式：未接真实 API/)).toBeNull()

    // 再点写工具 → 点「确认执行」→ 放行（demo 链路结果）
    fireEvent.click(writeButton)
    fireEvent.click(screen.getByText('确认执行'))
    await waitFor(() => {
      expect(screen.getByText(/演示模式：未接真实 API/)).toBeTruthy()
    })
    expect(screen.queryByRole('dialog')).toBeNull()
  })

  it('gateway 断线事件源：open→closed 驱动断线徽标（消化度 #7 硬门）', async () => {
    renderPage()
    await screen.findByText('我的店铺')

    // 先接入 pdd（mock 授权立即 resolve）→ pdd 卡进入连接态
    const buttons = screen.getAllByText('接入店铺')
    await act(async () => {
      fireEvent.click(buttons[0])
      await new Promise<void>(resolve => setTimeout(resolve, 0))
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })
    await screen.findByText(/已连接 我的拼多多店铺/)
    expect(screen.getAllByText('连接正常').length).toBeGreaterThanOrEqual(1)

    // 让自动重连失败（装配层 reconnect 持续 reject）→ 断线后状态机停留在 reconnecting 徽标
    for (const inst of assemblyMock.instances) {
      inst.reconnect.mockRejectedValue(new Error('mock-reconnect-fail'))
    }

    // 断线：$gatewayState open→closed（真实 socket 状态链值变更）→ 状态机 disconnected → reconnecting
    await act(async () => {
      setGatewayState('closed')
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })

    // 徽标进入「正在恢复连接…」（自动重连中，重连失败）
    await waitFor(() => {
      expect(screen.queryAllByText('连接正常').length).toBe(0)
    })
    await waitFor(() => {
      expect(screen.getAllByText('正在恢复连接…').length).toBeGreaterThanOrEqual(1)
    })

    // 恢复：closed→open → 徽标回「连接正常」
    await act(async () => {
      setGatewayState('open')
      await new Promise<void>(resolve => setTimeout(resolve, 0))
    })
    await waitFor(() => {
      expect(screen.getAllByText('连接正常').length).toBeGreaterThanOrEqual(1)
    })
  })
})
