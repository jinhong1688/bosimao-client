/**
 * mcp-platform-assembly.ts（E2.3 新增，P0-1 生产装配层）
 *
 * 将 TokenExchanger 工厂 + Client/Executor + Adapter 工厂按 manifest 组装成
 * 单平台生产装配：`createPlatformAssembly(platform, deps)` → `{ callTool, connect, reconnect }`。
 *
 * 契约（T02-E2.3 任务卡 §3.1，红线）：
 * - onUnauthorized → runtime.handleEvent({ type: 'unauthorized' })
 * - onThrottled → 退避信号（v0.2 由 mcp-platform-adapter 公共调用点接入 withBackoff 承担）
 * - network 错误 → runtime.handleEvent({ type: 'disconnected' })
 * - **connectors.tsx 为唯一生产消费点**（QA 专项断言 grep 非零，防"零实例化"回归——E2-5 根因项）
 *
 * mock 边界（任务卡 §3.6）：未配置真实凭据/执行器的平台（国内 4 平台
 * pdd/taobao/dingtalk/wecom 无 client，或 8 平台凭据未配置）→ **演示模式**（demoMode），
 * mock 数据仅经本装配层演示路径流出，connectors.tsx 生产路径不再直调 mockAuthorizePlatform。
 *
 * 本文件不 import 平台 SDK（执行器/签名器依赖注入），vitest 可直测全链路。
 */

import { getConnectorManifest, mockShopName, scopesForPlatformTools } from './mcp-connector-registry'
import {
  type AlibabaCredentials,
  type ConnectorTokenSet,
  createAlibabaTokenExchanger,
  createAmazonTokenExchanger,
  createEbayTokenExchanger,
  createGoogleAdsTokenExchanger,
  createPaypalTokenExchanger,
  createShopifyTokenExchanger,
  createStripeTokenExchanger,
  createTiktokTokenExchanger,
  type EbayCredentials,
  type GoogleAdsCredentials,
  type LwaCredentials,
  type PaypalCredentials,
  type ShopifyCredentials,
  type StripeCredentials,
  type TiktokCredentials,
  type TokenExchanger
} from './mcp-dashboard-oauth'
import {
  type AdapterBackoffOptions,
  type AlibabaExecutor,
  type AmazonSigner,
  createAlibabaAdapter,
  createAmazonAdapter,
  createEbayAdapter,
  createGoogleAdsAdapter,
  createPaypalAdapter,
  createShopifyAdapter,
  createStripeAdapter,
  createTiktokShopAdapter,
  type EbayExecutor,
  type GoogleAdsExecutor,
  type PaypalExecutor,
  type PlatformCallResult,
  type PlatformClient,
  type ShopifyGraphqlExecutor,
  type StripeExecutor,
  type TiktokShopExecutor
} from './mcp-platform-adapter'
import type { RuntimeEvent } from './mcp-runtime-status'
import { filterToolsByAuthMode } from './mcp-tool-filter'

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** 装配层消费的运行时状态机面（connectors.tsx 每平台一个 createRuntimeStatusMachine 实例）。 */
export interface AssemblyRuntime {
  handleEvent(event: RuntimeEvent): unknown
}

/**
 * 平台应用凭据 + 执行器装配（生产配置未就绪时留空 → 演示模式；测试注入 mock 全链路）。
 * 结构按平台分设：凭据给 TokenExchanger（connect/reconnect），执行器给 Adapter（callTool）。
 */
export interface AssemblyPlatformConfig {
  amazon?: {
    credentials: LwaCredentials
    signer: AmazonSigner
    region?: 'na' | 'eu' | 'fe'
  }
  shopify?: {
    credentials: ShopifyCredentials
    executor: ShopifyGraphqlExecutor
  }
  'tiktok-shop'?: {
    credentials: TiktokCredentials
    executor: TiktokShopExecutor
    region?: 'global' | 'us'
  }
  ebay?: {
    credentials: EbayCredentials
    executor: EbayExecutor
    environment?: 'sandbox' | 'production'
  }
  alibaba?: {
    credentials: AlibabaCredentials
    executor: AlibabaExecutor
  }
  'google-ads'?: {
    credentials: GoogleAdsCredentials
    executor: GoogleAdsExecutor
  }
  stripe?: {
    credentials: StripeCredentials
    executor: StripeExecutor
  }
  paypal?: {
    credentials: PaypalCredentials
    executor: PaypalExecutor
    environment?: 'sandbox' | 'production'
  }
}

export interface PlatformAssemblyDeps {
  /** 运行时状态机（onUnauthorized → unauthorized / network → disconnected 接线目标） */
  runtime: AssemblyRuntime
  /** token 读取（secrets 桥解密；storeId namespace：connector.<platform>.<storeId>） */
  tokenReader: (storeId: string) => Promise<ConnectorTokenSet | null>
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
  /** 平台凭据/执行器装配（缺省 → 演示模式） */
  config?: AssemblyPlatformConfig
  /** 限频退避钩子（v0.1 观察位；v0.2 由 adapter 公共调用点接入 withBackoff） */
  onThrottled?: (storeId: string, tool: string) => void
  /** E2.3（P0-2）：限频退避参数透传（8 adapter 公共调用点；测试注入快速睡眠/关闭重试） */
  backoff?: AdapterBackoffOptions
}

export type AssemblyMode = 'real' | 'demo'

export type AssemblyConnectResult =
  | { ok: true; mode: 'demo'; token: ConnectorTokenSet }
  | { ok: true; mode: 'real'; url: string; flowId: string; token?: ConnectorTokenSet }
  | { ok: false; mode: AssemblyMode; error: string }

export interface PlatformAssembly {
  platform: string
  /** 真实装配（凭据+执行器已配置）还是演示模式（未配置/国内 4 平台无 client） */
  mode: AssemblyMode
  /** 工具调用：真实链路 client→错误映射→状态机回调；演示模式返回 demoMode 标记 */
  callTool(params: { storeId: string; tool: string; args: Record<string, unknown> }): Promise<PlatformCallResult>
  /** 接入：真实 = 构建授权 URL（TokenExchanger.buildAuthUrl）；演示 = 返回演示 token */
  connect(params: { storeId?: string }): Promise<AssemblyConnectResult>
  /** 重连：真实 = refresh 续期；演示 = 返回演示 token */
  reconnect(params: { storeId?: string }): Promise<AssemblyConnectResult>
  /**
   * P0-3 权限分级挂载：按 manifest.authMode 过滤后的工具白名单
   * （readonly 去写工具 / readwrite 全保留；connectors.tsx「能干什么」列表消费）。
   */
  listTools(): string[]
}

// ---------------------------------------------------------------------------
// 演示模式（mock 降级边界：mock 数据仅经本装配层流出）
// ---------------------------------------------------------------------------

/** 演示 token（替代 connectors.tsx 直调 mockAuthorizePlatform 的路径；mock 降级为演示模式）。 */
function demoToken(platform: string, storeId: string): ConnectorTokenSet {
  return {
    accessToken: `demo-at-${platform}-${Date.now()}`,
    refreshToken: '',
    expiresAt: Date.now() + 24 * 60 * 60 * 1000,
    shopName: mockShopName(platform) || `演示 ${platform}`,
    storeId
  }
}

const ADAPTER_PLATFORMS = new Set([
  'amazon',
  'shopify',
  'tiktok-shop',
  'ebay',
  'alibaba',
  'google-ads',
  'stripe',
  'paypal'
])

/** 平台是否有真实 adapter（8 平台；国内 4 平台 pdd/taobao/dingtalk/wecom 无 client，纯 manifest）。 */
export function hasRealAdapter(platform: string): boolean {
  return ADAPTER_PLATFORMS.has(platform)
}

// ---------------------------------------------------------------------------
// 工厂分发（E2-5 修复：8 个 TokenExchanger 工厂 + 8 个 adapter 工厂 + 6 个 client
// 工厂 + scope 收集函数的生产调用点从 0 → 非零——本装配层是唯一装配入口）
// ---------------------------------------------------------------------------

/** 按平台构建 TokenExchanger（凭据经 deps.config 注入；scope 按 manifest.toolsInclude 收集）。 */
function buildExchanger(platform: string, deps: PlatformAssemblyDeps): TokenExchanger | null {
  const manifest = getConnectorManifest(platform)
  const tools = manifest?.toolsInclude ?? []
  const fetchImpl = deps.fetchImpl

  switch (platform) {
    case 'amazon': {
      const c = deps.config?.amazon

      if (!c) {
        return null
      }

      return createAmazonTokenExchanger({
        credentials: c.credentials,
        region: c.region,
        fetchImpl,
        scopes: scopesForPlatformTools('amazon', tools)
      })
    }

    case 'shopify': {
      const c = deps.config?.shopify

      if (!c) {
        return null
      }

      return createShopifyTokenExchanger({
        credentials: c.credentials,
        fetchImpl,
        scopes: scopesForPlatformTools('shopify', tools)
      })
    }

    case 'tiktok-shop': {
      const c = deps.config?.['tiktok-shop']

      if (!c) {
        return null
      }

      return createTiktokTokenExchanger({
        credentials: c.credentials,
        region: c.region,
        fetchImpl,
        scopes: scopesForPlatformTools('tiktok-shop', tools)
      })
    }

    case 'ebay': {
      const c = deps.config?.ebay

      if (!c) {
        return null
      }

      return createEbayTokenExchanger({
        credentials: c.credentials,
        environment: c.environment,
        fetchImpl,
        scopes: scopesForPlatformTools('ebay', tools)
      })
    }

    case 'alibaba': {
      const c = deps.config?.alibaba

      if (!c) {
        return null
      }

      return createAlibabaTokenExchanger({
        credentials: c.credentials,
        fetchImpl,
        scopes: scopesForPlatformTools('alibaba', tools)
      })
    }

    case 'google-ads': {
      const c = deps.config?.['google-ads']

      if (!c) {
        return null
      }

      return createGoogleAdsTokenExchanger({
        credentials: c.credentials,
        fetchImpl,
        scopes: scopesForPlatformTools('google-ads', tools)
      })
    }

    case 'stripe': {
      const c = deps.config?.stripe

      if (!c) {
        return null
      }

      return createStripeTokenExchanger({ credentials: c.credentials, fetchImpl })
    }

    case 'paypal': {
      const c = deps.config?.paypal

      if (!c) {
        return null
      }

      return createPaypalTokenExchanger({ credentials: c.credentials, environment: c.environment, fetchImpl })
    }

    default:
      return null
  }
}

/** 按平台构建 Adapter（执行器经 deps.config 注入；错误→状态机回调接线：unauthorized/throttled/network）。 */
function buildAdapter(platform: string, deps: PlatformAssemblyDeps): PlatformClient | null {
  const wire = {
    tokenReader: deps.tokenReader,
    onUnauthorized: (storeId: string, tool: string) => {
      // 契约（任务卡 §3.1）：onUnauthorized → 状态机 unauthorized（UI「需要重新授权」）
      deps.runtime.handleEvent({ type: 'unauthorized' })
      void storeId
      void tool
    },
    onThrottled: (storeId: string, tool: string) => {
      // 观察位：退避由 v0.2 withBackoff（adapter 公共调用点）承担，此处保留信号出口
      deps.onThrottled?.(storeId, tool)
    },
    // E2.3（P0-2）：退避参数透传（生产缺省 3 次/10s；测试注入快速睡眠/关闭重试）
    backoff: deps.backoff
  }

  switch (platform) {
    case 'amazon': {
      const c = deps.config?.amazon

      if (!c) {
        return null
      }

      return createAmazonAdapter({ signer: c.signer, region: c.region, ...wire, fetchImpl: deps.fetchImpl })
    }

    case 'shopify': {
      const c = deps.config?.shopify

      if (!c) {
        return null
      }

      return createShopifyAdapter({ executor: c.executor, ...wire })
    }

    case 'tiktok-shop': {
      const c = deps.config?.['tiktok-shop']

      if (!c) {
        return null
      }

      return createTiktokShopAdapter({ executor: c.executor, ...wire })
    }

    case 'ebay': {
      const c = deps.config?.ebay

      if (!c) {
        return null
      }

      return createEbayAdapter({ executor: c.executor, ...wire })
    }

    case 'alibaba': {
      const c = deps.config?.alibaba

      if (!c) {
        return null
      }

      return createAlibabaAdapter({ executor: c.executor, credentials: c.credentials, ...wire })
    }

    case 'google-ads': {
      const c = deps.config?.['google-ads']

      if (!c) {
        return null
      }

      return createGoogleAdsAdapter({
        executor: c.executor,
        developerToken: c.credentials.developerToken,
        customerId: c.credentials.customerId,
        loginCustomerId: c.credentials.loginCustomerId,
        ...wire
      })
    }

    case 'stripe': {
      const c = deps.config?.stripe

      if (!c) {
        return null
      }

      return createStripeAdapter({ executor: c.executor, ...wire })
    }

    case 'paypal': {
      const c = deps.config?.paypal

      if (!c) {
        return null
      }

      return createPaypalAdapter({ executor: c.executor, ...wire })
    }

    default:
      return null
  }
}

// ---------------------------------------------------------------------------
// 装配层主体
// ---------------------------------------------------------------------------

/**
 * 创建单平台生产装配（P0-1）。
 *
 * 真实装配（config 提供凭据+执行器）：callTool 真实走 client→错误映射→状态机回调；
 * 演示装配（未配置/无 client 平台）：callTool 返回 demoMode 标记，connect/reconnect 返回演示 token。
 */
export function createPlatformAssembly(platform: string, deps: PlatformAssemblyDeps): PlatformAssembly {
  const adapter = buildAdapter(platform, deps)
  const exchanger = buildExchanger(platform, deps)
  const mode: AssemblyMode = adapter && exchanger ? 'real' : 'demo'

  const realConnect = async (storeId: string): Promise<AssemblyConnectResult> => {
    if (!exchanger) {
      return { ok: false, mode: 'demo', error: 'exchanger-unavailable' }
    }

    try {
      const built = await exchanger.buildAuthUrl(platform as never, { redirectMode: 'code', storeId })

      return { ok: true, mode: 'real', url: built.url, flowId: built.flowId }
    } catch (error) {
      return { ok: false, mode: 'real', error: String(error) }
    }
  }

  const demoConnect = async (storeId: string): Promise<AssemblyConnectResult> => ({
    ok: true,
    mode: 'demo',
    token: demoToken(platform, storeId)
  })

  return {
    platform,
    mode,

    callTool: async ({ storeId, tool, args }): Promise<PlatformCallResult> => {
      // 演示模式：mock 降级边界（国内 4 平台无 client / 凭据未配置）——真实工具调用面归 E2.4
      if (!adapter) {
        return { ok: false, error: { kind: 'platform_rejected' }, demoMode: true }
      }

      const result = await adapter.callTool({ storeId, tool, args })

      // 契约（任务卡 §3.1 + 审计 P1-3）：网络错误 → 状态机 disconnected（API 级断线信号源）
      if (!result.ok && result.error?.kind === 'network') {
        deps.runtime.handleEvent({ type: 'disconnected' })
      }

      return result
    },

    connect: async ({ storeId = 'default' } = {}) =>
      mode === 'real' ? realConnect(storeId) : demoConnect(storeId),

    reconnect: async ({ storeId = 'default' } = {}) => {
      if (mode !== 'real' || !exchanger) {
        return demoConnect(storeId)
      }

      const token = await deps.tokenReader(storeId)

      if (!token?.refreshToken) {
        return { ok: false, mode: 'real', error: 'no-refresh-token' }
      }

      try {
        const refreshed = await exchanger.refresh({
          platform: platform as never,
          storeId,
          refreshToken: token.refreshToken
        })

        return {
          ok: true,
          mode: 'real',
          url: '',
          flowId: '',
          token: { ...token, accessToken: refreshed.accessToken, expiresAt: refreshed.expiresAt }
        }
      } catch (error) {
        return { ok: false, mode: 'real', error: String(error) }
      }
    },

    // P0-3 权限分级挂载（filterToolsByAuthMode：readonly 过滤写工具 / readwrite 全保留）
    listTools: () => assemblyToolsFor(platform)
  }
}

// ---------------------------------------------------------------------------
// 工具过滤（P0-3 挂载点：readonly 过滤写工具；v0.3 接入后由 connectors.tsx 消费）
// ---------------------------------------------------------------------------

/** 按 manifest.authMode 过滤后的工具白名单（readonly 去写工具；readwrite 全保留）。 */
export function assemblyToolsFor(platform: string): string[] {
  const manifest = getConnectorManifest(platform)

  if (!manifest) {
    return []
  }

  return filterToolsByAuthMode(null, manifest.toolsInclude, manifest.authMode)
}

// ---------------------------------------------------------------------------
// E2.4 v0.3：MCP 市场目录项装配（mock 闭环——不实际连接外部 server）
// 安装 = 目录项 → 授权（演示 token）→ 本装配注册 → 技能列表出现。
// 复用本文件装配语义：demo 模式（mock 数据仅经装配层演示路径流出）。
// ---------------------------------------------------------------------------

export interface MarketAssembly {
  /** 目录项 id（mcp-market.<id> namespace 基础） */
  id: string
  mode: 'demo'
  /** 安全分级（L0-L3；UI 据此渲染写工具 confirm 对话框） */
  securityTier: string
  /** 工具调用（demo 模式：返回 demoMode 标记，不实际连接外部 server） */
  callTool(params: { tool: string; args: Record<string, unknown> }): Promise<PlatformCallResult>
  /** 工具白名单（catalog.toolsInclude；v0.4 安全分级挂接过滤） */
  listTools(): string[]
}

/**
 * 创建市场目录项装配（E2.4 v0.3，mock 闭环；v0.4 安全分级挂接）。
 *
 * 契约（任务卡 §3.4）：安装 = 目录项 → 授权 → 装配层 callTool 链路注册 →
 * 员工技能列表出现；本卡**不实际连接外部 server**（mock 夹具模拟工具下发）。
 *
 * - mode 恒为 'demo'：未配置真实执行器（真实 MCP client 接入留 08-15 集成终验）
 * - callTool 返回 demoMode 标记（UI 据此明示「演示模式」）
 * - listTools 返回 catalog.toolsInclude 白名单；**L2 社区项只读默认**（任务卡 §3.3：
 *   filterToolsByAuthMode 过滤写工具——写工具由 UI confirm 对话框兜底，见 connectors.tsx）
 *
 * 限频合并点记录（任务卡 §7.3 / §5）：MCP 调用路径限频缺位——与 E2-5 P0-2
 * （withBackoff 已实现，见 callWithAdapterBackoff）的合并点 = 本装配层 callTool
 * 公共调用点补限频，**留 P2 不阻塞**（本卡不实现）。
 */
export function createMarketAssembly(item: {
  id: string
  toolsInclude: string[]
  securityTier: string
  scopeGroup: 'read' | 'readwrite'
}): MarketAssembly {
  return {
    id: item.id,
    mode: 'demo',
    securityTier: item.securityTier,

    callTool: async ({ tool }) => ({
      ok: false,
      error: { kind: 'platform_rejected' },
      demoMode: true,
      data: { tool }
    }),

    listTools: () => {
      // v0.4 安全分级（任务卡 §3.3 + 竞标报告 §5）：L2 社区项只读默认——
      // 写工具不进入装配层白名单（防「社区工具悄悄改数据」）；L0/L1/L3 按声明 scope 放行。
      const authMode: 'read' | 'readwrite' = item.securityTier === 'L2' ? 'read' : item.scopeGroup

      return filterToolsByAuthMode(null, item.toolsInclude, authMode)
    }
  }
}
