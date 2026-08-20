/**
 * mcp-platform-assembly.test.ts（E2.3 v0.1，P0-1 生产装配层）
 *
 * 验收 AC-B（MUST）：12 平台 callTool 链路断言——mock 下真实走
 * client→错误映射→状态机回调（防"声明没实现"回归，E2-5 根因项）。
 * 8 真实平台（配置注入）断言真实链路；4 国内平台断言演示模式降级边界。
 */

import { describe, expect, it, vi } from 'vitest'

import type { ConnectorTokenSet } from './mcp-dashboard-oauth'
import {
  type AssemblyPlatformConfig,
  createMarketAssembly,
  createPlatformAssembly,
  type PlatformAssemblyDeps
} from './mcp-platform-assembly'
import type { RuntimeEvent } from './mcp-runtime-status'

/** 运行时状态机 mock（断言 handleEvent 接线）。 */
function runtimeMock() {
  const handleEvent = vi.fn((_event: RuntimeEvent) => ({}))

  return { handleEvent }
}

function tokenFor(platform: string, refreshToken = 'rt-1'): ConnectorTokenSet {
  return {
    accessToken: `at-${platform}`,
    refreshToken,
    expiresAt: Date.now() + 3600_000,
    shopName: `店铺-${platform}`,
    storeId: 'default'
  }
}

const okResponse = (body = '{}', status = 200) => new Response(body, { status })

/** 各平台 mock 执行器 + 凭据（真实链路注入）。 */
function realConfigFor(platform: string, fetchImpl: typeof fetch): AssemblyPlatformConfig {
  const executor = {
    callTool: vi.fn(async () => ({ ok: true, data: { result: `${platform}-ok` }, status: 200 }))
  }

  const graphqlExecutor = {
    request: vi.fn(async () => ({ data: { orders: [] } }))
  }

  switch (platform) {
    case 'amazon':
      return {
        amazon: {
          credentials: { clientId: 'amzn-client', clientSecret: 'amzn-secret', redirectUri: 'https://app.example/cb' },
          signer: { signRequest: vi.fn(async input => input.headers) },
          region: 'na'
        }
      }

    case 'shopify':
      return {
        shopify: {
          credentials: {
            clientId: 'shopify-client',
            clientSecret: 'shopify-secret',
            redirectUri: 'https://app.example/cb',
            shopDomain: 'demo.myshopify.com'
          },
          executor: graphqlExecutor
        }
      }

    case 'tiktok-shop':
      return { 'tiktok-shop': { credentials: { appKey: 'k', appSecret: 's', redirectUri: 'https://app.example/cb' }, executor } }

    case 'ebay':
      return { ebay: { credentials: { clientId: 'c', clientSecret: 's', ruName: 'rn' }, executor } }

    case 'alibaba':
      return { alibaba: { credentials: { appKey: 'k', appSecret: 's', redirectUri: 'https://app.example/cb' }, executor } }

    case 'google-ads':
      return {
        'google-ads': {
          credentials: {
            clientId: 'c',
            clientSecret: 's',
            redirectUri: 'https://app.example/cb',
            developerToken: 'dev-token',
            customerId: '123-456-7890'
          },
          executor
        }
      }

    case 'stripe':
      return { stripe: { credentials: { apiKey: 'rk_test_123' }, executor } }

    case 'paypal':
      return { paypal: { credentials: { clientId: 'c', clientSecret: 's' }, executor } }

    default:
      return {}
  }
}

/** 真实平台清单（8 平台有 client/adapter）。 */
const REAL_PLATFORMS = ['amazon', 'shopify', 'tiktok-shop', 'ebay', 'alibaba', 'google-ads', 'stripe', 'paypal']

/** 演示平台清单（国内 4 平台无 client，纯 manifest）。 */
const DEMO_PLATFORMS = ['pdd', 'taobao', 'dingtalk', 'wecom']

function depsFor(platform: string, fetchImpl: typeof fetch, runtime = runtimeMock()): PlatformAssemblyDeps {
  return {
    runtime,
    tokenReader: vi.fn(async () => tokenFor(platform)),
    fetchImpl,
    // 默认关闭重试（分类断言聚焦错误映射；退避行为由专门集成用例注入快速睡眠覆盖）
    backoff: { maxRetries: 0 },
    config: realConfigFor(platform, fetchImpl)
  }
}

describe('createPlatformAssembly（E2.3 P0-1 生产装配层）', () => {
  describe('模式判定', () => {
    it('8 真实平台：配置注入 → mode=real（生产装配走真实链路）', () => {
      const fetchImpl = vi.fn(async () => okResponse()) as unknown as typeof fetch

      for (const platform of REAL_PLATFORMS) {
        const assembly = createPlatformAssembly(platform, depsFor(platform, fetchImpl))
        expect(assembly.mode, `${platform} 应进入真实装配`).toBe('real')
      }
    })

    it('国内 4 平台：无 client → mode=demo（演示模式降级边界，mock 仅经装配层流出）', () => {
      for (const platform of DEMO_PLATFORMS) {
        const assembly = createPlatformAssembly(platform, depsFor(platform, vi.fn() as unknown as typeof fetch))
        expect(assembly.mode, `${platform} 应进入演示模式`).toBe('demo')
      }
    })

    it('8 真实平台未配置凭据 → mode=demo（生产未配置时降级，不抛错）', () => {
      for (const platform of REAL_PLATFORMS) {
        const assembly = createPlatformAssembly(platform, {
          runtime: runtimeMock(),
          tokenReader: vi.fn(async () => tokenFor(platform))
        })

        expect(assembly.mode, `${platform} 无配置应降级演示`).toBe('demo')
      }
    })
  })

  describe('12 平台 callTool 链路断言（AC-B MUST：真实走 client→错误映射→状态机回调）', () => {
    it('8 真实平台：callTool 真实走执行器，返回映射结果', async () => {
      const fetchImpl = vi.fn(async () => okResponse()) as unknown as typeof fetch

      // 每平台取一个真实白名单工具（google-ads 工具集与电商平台不同）
      const toolByPlatform: Record<string, string> = {
        amazon: 'list_orders',
        shopify: 'list_orders',
        'tiktok-shop': 'list_orders',
        ebay: 'list_orders',
        alibaba: 'list_orders',
        'google-ads': 'search_reports',
        stripe: 'get_balance',
        paypal: 'list_orders'
      }

      for (const platform of REAL_PLATFORMS) {
        const deps = depsFor(platform, fetchImpl)
        const assembly = createPlatformAssembly(platform, deps)
        const result = await assembly.callTool({ storeId: 'default', tool: toolByPlatform[platform], args: {} })

        expect(result.ok, `${platform} 真实调用应成功`).toBe(true)
        // 成功路径不触发状态机事件（仅错误接线）
        expect(deps.runtime.handleEvent).not.toHaveBeenCalled()
      }
    })

    it('amazon：真实走 SigV4 签名 + fetch（x-amz-access-token 头）→ client→错误映射链路', async () => {
      const fetchImpl = vi.fn(async () => okResponse(JSON.stringify({ orders: [] }))) as unknown as typeof fetch
      const deps = depsFor('amazon', fetchImpl)
      const assembly = createPlatformAssembly('amazon', deps)
      const config = deps.config?.amazon

      const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

      expect(result.ok).toBe(true)
      expect(fetchImpl).toHaveBeenCalledTimes(1)
      const [url, init] = vi.mocked(fetchImpl).mock.calls[0] as [string, RequestInit]
      expect(url).toContain('sellingpartnerapi-na.amazon.com/orders/v0/orders')
      const headers = init.headers as Record<string, string>
      expect(headers['x-amz-access-token']).toBe('at-amazon')
      // 签名器被调用（真实 SigV4 链路）
      expect(config?.signer?.signRequest).toHaveBeenCalled()
    })

    it('401 → 错误映射 unauthorized → 状态机 handleEvent({type:"unauthorized"})', async () => {
      const fetchImpl = vi.fn(async () => okResponse('{}', 401)) as unknown as typeof fetch
      const deps = depsFor('amazon', fetchImpl)
      const assembly = createPlatformAssembly('amazon', deps)

      const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

      expect(result.ok).toBe(false)
      expect(result.error?.kind).toBe('unauthorized')
      expect(deps.runtime.handleEvent).toHaveBeenCalledWith({ type: 'unauthorized' })
    })

    it('429 → 错误映射 throttled → onThrottled 信号（v0.2 withBackoff 接入位）', async () => {
      const executor = {
        callTool: vi.fn(async () => ({ ok: false, status: 429 }))
      }

      const deps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => tokenFor('tiktok-shop')),
        onThrottled: vi.fn(),
        // E2.3（P0-2）：分类断言关闭重试（退避行为由装配层退避集成用例覆盖）
        backoff: { maxRetries: 0 },
        config: { 'tiktok-shop': { credentials: { appKey: 'k', appSecret: 's', redirectUri: 'https://app.example/cb' }, executor } }
      }

      const assembly = createPlatformAssembly('tiktok-shop', deps)

      const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

      expect(result.ok).toBe(false)
      expect(result.error?.kind).toBe('throttled')
      expect(deps.onThrottled).toHaveBeenCalledWith('default', 'list_orders')
      // 429 不是网络错误 → 不驱动 disconnected
      expect(deps.runtime.handleEvent).not.toHaveBeenCalled()
    })

    it('装配层退避集成：持续 429 → 经 adapter 公共调用点自动重试（1+3 封顶），onThrottled 每轮触发', async () => {
      const executor = {
        callTool: vi.fn(async () => ({ ok: false, status: 429 }))
      }

      const deps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => tokenFor('tiktok-shop')),
        onThrottled: vi.fn(),
        // 注入快速睡眠（生产为真实 10s 指数退避）
        backoff: { maxRetries: 3, sleep: async () => {} },
        config: { 'tiktok-shop': { credentials: { appKey: 'k', appSecret: 's', redirectUri: 'https://app.example/cb' }, executor } }
      }

      const assembly = createPlatformAssembly('tiktok-shop', deps)

      const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

      // 1 次调用 + 3 次重试
      expect(executor.callTool).toHaveBeenCalledTimes(4)
      expect(result.ok).toBe(false)
      expect(result.error?.kind).toBe('throttled')
      // 每轮 429 都触发 onThrottled 信号（4 次）
      expect(deps.onThrottled).toHaveBeenCalledTimes(4)
    })

    it('网络错误 → 错误映射 network → 状态机 handleEvent({type:"disconnected"})（P1-3 API 级断线）', async () => {
      const fetchImpl = vi.fn(async () => {
        throw new TypeError('fetch failed')
      }) as unknown as typeof fetch

      const deps = depsFor('amazon', fetchImpl)
      const assembly = createPlatformAssembly('amazon', deps)

      const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

      expect(result.ok).toBe(false)
      expect(result.error?.kind).toBe('network')
      expect(deps.runtime.handleEvent).toHaveBeenCalledWith({ type: 'disconnected' })
    })

    it('executor 平台：status=0（网络）→ disconnected；401 → unauthorized', async () => {
      const networkExecutor = { callTool: vi.fn(async () => ({ ok: false, status: 0 })) }
      const unauthorizedExecutor = { callTool: vi.fn(async () => ({ ok: false, status: 401 })) }

      const netDeps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => tokenFor('stripe')),
        // 分类断言关闭重试（stripe get_balance 为 GET，网络错误默认会退避重试）
        backoff: { maxRetries: 0 },
        config: { stripe: { credentials: { apiKey: 'rk_test_1' }, executor: networkExecutor } }
      }

      const netAssembly = createPlatformAssembly('stripe', netDeps)
      const netResult = await netAssembly.callTool({ storeId: 'default', tool: 'get_balance', args: {} })
      expect(netResult.error?.kind).toBe('network')
      expect(netDeps.runtime.handleEvent).toHaveBeenCalledWith({ type: 'disconnected' })

      const authDeps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => tokenFor('stripe')),
        backoff: { maxRetries: 0 },
        config: { stripe: { credentials: { apiKey: 'rk_test_1' }, executor: unauthorizedExecutor } }
      }

      const authAssembly = createPlatformAssembly('stripe', authDeps)
      const authResult = await authAssembly.callTool({ storeId: 'default', tool: 'get_balance', args: {} })
      expect(authResult.error?.kind).toBe('unauthorized')
      expect(authDeps.runtime.handleEvent).toHaveBeenCalledWith({ type: 'unauthorized' })
    })

    it('无 token → adapter 返回 unauthorized → 状态机 unauthorized（secrets 桥缺位语义）', async () => {
      const deps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => null),
        config: { stripe: { credentials: { apiKey: 'rk_test_1' }, executor: { callTool: vi.fn(async () => ({ ok: true, data: {} })) } } }
      }

      const assembly = createPlatformAssembly('stripe', deps)

      const result = await assembly.callTool({ storeId: 'default', tool: 'get_balance', args: {} })

      expect(result.ok).toBe(false)
      expect(result.error?.kind).toBe('unauthorized')
      expect(deps.runtime.handleEvent).toHaveBeenCalledWith({ type: 'unauthorized' })
    })

    it('国内 4 平台：callTool 返回 demoMode 标记（演示边界，不冒充真实调用）', async () => {
      for (const platform of DEMO_PLATFORMS) {
        const deps = depsFor(platform, vi.fn() as unknown as typeof fetch)
        const assembly = createPlatformAssembly(platform, deps)

        const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })

        expect(result.ok, `${platform} 演示模式不可宣称成功`).toBe(false)
        expect(result.error?.kind).toBe('platform_rejected')
        expect(result.demoMode, `${platform} 应带 demoMode 标记`).toBe(true)
        // 演示模式不驱动状态机事件
        expect(deps.runtime.handleEvent).not.toHaveBeenCalled()
      }
    })

    it('12 平台 callTool 全量链路不断链（8 真实 + 4 演示，无异常）', async () => {
      const fetchImpl = vi.fn(async () => okResponse()) as unknown as typeof fetch

      for (const platform of [...REAL_PLATFORMS, ...DEMO_PLATFORMS]) {
        const assembly = createPlatformAssembly(platform, depsFor(platform, fetchImpl))
        const result = await assembly.callTool({ storeId: 'default', tool: 'list_orders', args: {} })
        expect(typeof result.ok, `${platform} 返回结构完整`).toBe('boolean')
      }
    })
  })

  describe('connect / reconnect', () => {
    it('演示模式 connect：返回演示 token（mockShopName 降级，经装配层流出）', async () => {
      const assembly = createPlatformAssembly('pdd', depsFor('pdd', vi.fn() as unknown as typeof fetch))

      const result = await assembly.connect({ storeId: 'default' })

      expect(result.ok).toBe(true)

      if (!result.ok || result.mode !== 'demo') {
        throw new Error('应返回演示 token')
      }

      expect(result.token.shopName).toBe('我的拼多多店铺')
      expect(result.token.accessToken).toMatch(/^demo-at-pdd-/)
    })

    it('真实模式 connect（amazon）：buildAuthUrl 返回 LWA 授权 URL（code 兜底主路径）', async () => {
      const fetchImpl = vi.fn(async () => okResponse()) as unknown as typeof fetch
      const deps = depsFor('amazon', fetchImpl)
      const assembly = createPlatformAssembly('amazon', deps)

      const result = await assembly.connect({ storeId: 'shop-1' })

      expect(result.ok).toBe(true)

      if (!result.ok || result.mode !== 'real') {
        throw new Error('应返回真实授权 URL')
      }

      expect(result.url).toContain('https://www.amazon.com/ap/oa')
      expect(result.url).toContain('client_id=amzn-client')
      expect(result.flowId).toMatch(/^lwa-/)
    })

    it('真实模式 reconnect（amazon）：refresh 续期返回新 token（走 LWA token 端点）', async () => {
      const fetchImpl = vi.fn(
        async () => okResponse(JSON.stringify({ access_token: 'Atza|refreshed', expires_in: 3600 }))
      ) as unknown as typeof fetch

      const deps = depsFor('amazon', fetchImpl)
      const assembly = createPlatformAssembly('amazon', deps)

      const result = await assembly.reconnect({ storeId: 'default' })

      expect(result.ok).toBe(true)

      if (!result.ok || result.mode !== 'real' || !result.token) {
        throw new Error('应返回续期后的 token')
      }

      expect(result.token.accessToken).toBe('Atza|refreshed')
      const [url] = vi.mocked(fetchImpl).mock.calls[0] as [string]
      expect(url).toBe('https://api.amazon.com/auth/o2/token')
    })

    it('真实模式 reconnect：无 refreshToken → 返回错误（不静默降级）', async () => {
      const fetchImpl = vi.fn(async () => okResponse()) as unknown as typeof fetch

      const deps: PlatformAssemblyDeps = {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => tokenFor('amazon', '')),
        fetchImpl,
        config: realConfigFor('amazon', fetchImpl)
      }

      const assembly = createPlatformAssembly('amazon', deps)

      const result = await assembly.reconnect({ storeId: 'default' })

      expect(result.ok).toBe(false)

      if (result.ok) {
        throw new Error('无 refreshToken 应失败')
      }

      expect(result.error).toBe('no-refresh-token')
    })

    it('演示模式 reconnect：返回演示 token（替代原 mockAuthorizePlatform 重连路径）', async () => {
      const assembly = createPlatformAssembly('taobao', depsFor('taobao', vi.fn() as unknown as typeof fetch))

      const result = await assembly.reconnect({ storeId: 'default' })

      expect(result.ok).toBe(true)

      if (!result.ok || result.mode !== 'demo') {
        throw new Error('应返回演示 token')
      }

      expect(result.token.shopName).toBe('我的淘宝店铺')
    })
  })

  describe('P0-3 权限分级挂载（filterToolsByAuthMode：readonly 过滤写工具）', () => {
    it('readwrite 平台（pdd）：listTools 返回全量白名单（含写工具）', () => {
      const assembly = createPlatformAssembly('pdd', depsFor('pdd', vi.fn() as unknown as typeof fetch))

      expect(assembly.listTools()).toContain('get_reviews')
      expect(assembly.listTools()).toContain('reply_review')
    })

    it('read 平台（google-ads）：listTools 过滤写工具（全部为只读工具，白名单完整保留）', () => {
      const assembly = createPlatformAssembly('google-ads', depsFor('google-ads', vi.fn() as unknown as typeof fetch))

      const tools = assembly.listTools()

      expect(tools).toEqual(['search_reports', 'list_campaigns', 'get_campaign_performance'])
    })

    it('manifest 修正后（P0-3）：dingtalk/wecom 为 readwrite → 写工具 send_* 保留在 listTools', () => {
      const dingtalk = createPlatformAssembly('dingtalk', depsFor('dingtalk', vi.fn() as unknown as typeof fetch))
      const wecom = createPlatformAssembly('wecom', depsFor('wecom', vi.fn() as unknown as typeof fetch))

      // 修正方向锁定（审计 E2-5 P0-3 方案一：authMode=readwrite，与 send_* 写工具一致）
      expect(dingtalk.listTools()).toContain('send_message')
      expect(wecom.listTools()).toContain('send_customer_message')
    })

    it('未知平台：listTools 返回空数组（不抛错）', () => {
      const assembly = createPlatformAssembly('unknown-x', {
        runtime: runtimeMock(),
        tokenReader: vi.fn(async () => null)
      })

      expect(assembly.listTools()).toEqual([])
      expect(assembly.mode).toBe('demo')
    })
  })

  describe('createMarketAssembly（E2.4 v0.3，MCP 市场目录项装配 mock 闭环）', () => {
    it('demo 模式 + listTools 返回目录项 toolsInclude 白名单', () => {
      const assembly = createMarketAssembly({
        id: 'stripe',
        toolsInclude: ['get_balance', 'list_charges', 'create_refund'],
        securityTier: 'L0',
        scopeGroup: 'readwrite'
      })

      expect(assembly.id).toBe('stripe')
      expect(assembly.mode).toBe('demo')
      expect(assembly.listTools()).toEqual(['get_balance', 'list_charges', 'create_refund'])
    })

    it('callTool 返回 demoMode 标记（不实际连接外部 server；mock 夹具模拟工具下发）', async () => {
      const assembly = createMarketAssembly({
        id: 'etsy',
        toolsInclude: ['list_products', 'get_product'],
        securityTier: 'L2',
        scopeGroup: 'readwrite'
      })

      const result = await assembly.callTool({ tool: 'list_products', args: {} })

      expect(result.ok).toBe(false)
      expect(result.demoMode).toBe(true)
    })

    it('listTools 返回独立副本（调用方修改不影响装配层白名单）', () => {
      const assembly = createMarketAssembly({
        id: 'shopify',
        toolsInclude: ['get_products', 'get_cart'],
        securityTier: 'L0',
        scopeGroup: 'read'
      })

      const first = assembly.listTools()
      first.push('evil_tool')

      expect(assembly.listTools()).toEqual(['get_products', 'get_cart'])
    })
  })

  describe('createMarketAssembly 安全分级（E2.4 v0.4：L2 社区项只读默认 + toolsInclude 白名单生效）', () => {
    it('L2 社区项：写工具被装配层白名单过滤（只读默认——listTools 不含 create_listing 等写工具）', () => {
      // etsy 目录项：toolsInclude 含写工具 update_listing/create_listing（社区 37 tools 口径）
      const assembly = createMarketAssembly({
        id: 'etsy',
        toolsInclude: ['list_products', 'get_product', 'update_listing', 'create_listing'],
        securityTier: 'L2',
        scopeGroup: 'readwrite'
      })

      const tools = assembly.listTools()

      expect(tools).toContain('list_products')
      expect(tools).toContain('get_product')
      expect(tools).not.toContain('update_listing')
      expect(tools).not.toContain('create_listing')
      expect(assembly.securityTier).toBe('L2')
    })

    it('L0/L1 官方项：按声明 scopeGroup 放行（readwrite 全量保留含写工具）', () => {
      const assembly = createMarketAssembly({
        id: 'woocommerce',
        toolsInclude: ['list_orders', 'update_product', 'create_coupon'],
        securityTier: 'L1',
        scopeGroup: 'readwrite'
      })

      expect(assembly.listTools()).toEqual(['list_orders', 'update_product', 'create_coupon'])
    })

    it('L0 官方 read 组：scopeGroup=read 时写工具被过滤（readonly 平台语义对齐自研层）', () => {
      const assembly = createMarketAssembly({
        id: 'intercom',
        toolsInclude: ['list_conversations', 'search_conversations'],
        securityTier: 'L0',
        scopeGroup: 'read'
      })

      expect(assembly.listTools()).toEqual(['list_conversations', 'search_conversations'])
    })
  })
})
