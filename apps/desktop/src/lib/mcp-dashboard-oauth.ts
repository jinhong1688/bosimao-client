/**
 * mcp-dashboard-oauth.ts
 *
 * E2 连接器 OAuth 本地授权（方案 B：系统浏览器 + PKCE + 127.0.0.1 随机端口回环 +
 * token safeStorage 加密）。钉钉/拼多多/淘宝/企微走扫码/粘贴 code 兜底（loopback
 * 回调注册不可行的平台切换路径）。
 *
 * - `McpOAuthFlow` 状态机扩展：+reconnecting/disconnected/unauthorized（兼容旧枚举）
 * - `completeMcpDesktopOAuth` 轮询（复用现有签名，不破坏调用方）
 * - token 经 preload 桥 `secrets.set/get` → 主进程 encryptDesktopSecret 真实加密
 *   （AC-C 生产级断言：落盘密文、renderer 不持有明文）
 * - PKCE：S256 code_challenge/verifier（RFC 7636，复用 electron/native-oauth 模式）
 *
 * E2.1 扩展（v0.2 方案 §3.2）：
 * - `TokenExchanger` 统一接口（exchangeCode/refresh/buildAuthUrl）——Amazon(LWA)/Shopify 双实现
 * - `createAmazonTokenExchanger`：LWA 授权码兑换 + refresh；code 兜底为主路径（D2，LWA loopback 待验证）
 * - storeId namespace 辅助 `oauthNamespace`（R4：connector.<platform>.<storeId>）
 */

import { connectorNamespace, scopesForPlatformTools } from './mcp-connector-registry'

export { connectorNamespace }

export interface McpOAuthFlow {
  flow_id: string
  server_name: string
  status: 'starting' | 'authorization_required' | 'approved' | 'error' | 'reconnecting' | 'disconnected' | 'unauthorized'
  authorization_url: string | null
  error: string | null
  tools?: Array<{ name: string; description: string }>
}

/** PKCE 对（S256）。verifier 43 字符，challenge = SHA256(verifier) base64url。 */
export interface PkcePair {
  verifier: string
  challenge: string
  method: 'S256'
}

/** 连接器 token 集合（经 secrets 桥加密持久化）。 */
export interface ConnectorTokenSet {
  accessToken: string
  refreshToken: string
  expiresAt: number
  shopName: string
  // ── E2.1 新增（可选，向后兼容）──────────────────────────────
  /** R4：店铺维度标识，与 namespace connector.<platform>.<storeId> 对齐 */
  storeId?: string
  /** R5：已授予 scopes（Shopify 回显；Amazon 为角色名集合） */
  scope?: string[]
  /** Amazon 市场 ID（P1 多市场预留，P0 可空） */
  marketplaceId?: string
}

/** token 安全存储桥：生产实现 = hermesDesktop.secrets.set/get（主进程 safeStorage）。 */
export interface TokenCipher {
  set: (namespace: string, value: string) => Promise<{ ok: boolean }>
  get: (namespace: string) => Promise<string>
}

export type LoopbackResult = { code: string } | { error: string }

export interface CompleteOptions {
  serverName: string
  start: (name: string) => Promise<McpOAuthFlow>
  status: (flowId: string) => Promise<McpOAuthFlow>
  openExternal: (url: string) => Promise<void>
  /** token 加密存储桥（生产默认 = hermesDesktop.secrets；测试 = mock safeStorage）。 */
  cipher?: TokenCipher
  /** 授权回跳模式：'loopback'=127.0.0.1 回调；'code'=扫码+粘贴 code。 */
  redirectMode?: 'loopback' | 'code'
  /** PKCE 生成器（测试可注入）。 */
  pkce?: () => Promise<PkcePair>
  /** 生成授权 URL（首个参数为基础 URL，注入测试可控）。 */
  buildAuthorizeUrl?: (baseUrl: string, params: { challenge: string; redirectUri: string; state: string }) => string
  /** 解析 loopback 回调（state 校验；不匹配拒绝兑换）。 */
  parseLoopbackCallback?: (requestUrl: string, expectedState: string) => { code: string }
  sleep?: (milliseconds: number) => Promise<void>
  maxPollFailures?: number
}

const defaultSleep = (milliseconds: number) => new Promise<void>(resolve => window.setTimeout(resolve, milliseconds))

const b64url = (raw: string | Uint8Array | ArrayBuffer): string => {
  let bytes: Uint8Array

  if (typeof raw === 'string') {
    bytes = new TextEncoder().encode(raw)
  } else if (raw instanceof Uint8Array) {
    bytes = raw
  } else {
    bytes = new Uint8Array(raw)
  }

  let binary = ''

  for (const byte of bytes) {
    binary += String.fromCharCode(byte)
  }

  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}

/** RFC 7636 S256 PKCE 对（verifier 32 随机字节 → 43 字符 base64url；challenge = SHA256(verifier)）。 */
export async function generatePkcePair(
  randomImpl: (n: number) => Uint8Array = n => {
    const arr = new Uint8Array(n)

    if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
      crypto.getRandomValues(arr)
    } else {
      for (let i = 0; i < n; i += 1) {
        arr[i] = Math.floor(Math.random() * 256)
      }
    }

    return arr
  }
): Promise<PkcePair> {
  const raw = randomImpl(32)
  const verifier = b64url(raw)
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))
  const challenge = b64url(digest)

  return { verifier, challenge, method: 'S256' }
}

const defaultPkce = async (): Promise<PkcePair> => {
  const raw = new Uint8Array(32)

  if (typeof crypto !== 'undefined' && typeof crypto.getRandomValues === 'function') {
    crypto.getRandomValues(raw)
  } else {
    for (let i = 0; i < raw.length; i += 1) {
      raw[i] = Math.floor(Math.random() * 256)
    }
  }

  return generatePkcePair(() => raw)
}

/** 默认授权 URL 构造（RFC 8252 模式：code_challenge+S256+redirect_uri+state）。 */
export function buildAuthorizeUrl(
  baseUrl: string,
  params: { challenge: string; redirectUri: string; state: string }
): string {
  const q = new URLSearchParams({
    response_type: 'code',
    code_challenge: params.challenge,
    code_challenge_method: 'S256',
    redirect_uri: params.redirectUri,
    state: params.state
  })

  return `${baseUrl}?${q.toString()}`
}

/** 解析 loopback 回调（state 不匹配抛错拒绝兑换 code —— RFC 6749 §10.12 CSRF）。 */
export function parseLoopbackCallback(requestUrl: string, expectedState: string): { code: string } {
  const parsed = new URL(requestUrl, 'http://127.0.0.1')
  const error = parsed.searchParams.get('error')

  if (error) {
    throw new Error(`授权失败：${error}`)
  }

  const code = parsed.searchParams.get('code') || ''
  const state = parsed.searchParams.get('state') || ''

  if (!code) {
    throw new Error('授权回调缺少授权码')
  }

  if (!expectedState || state !== expectedState) {
    throw new Error('授权回调状态不匹配，已拒绝兑换（防 CSRF）')
  }

  return { code }
}

/** 存储 token：经 cipher 桥加密（生产=主进程 safeStorage；明文=打回）。 */
export async function persistConnectorToken(cipher: TokenCipher, namespace: string, token: ConnectorTokenSet): Promise<boolean> {
  const result = await cipher.set(namespace, JSON.stringify(token))

  return result.ok === true
}

/** 读取 token：经 cipher 桥解密（仅内存，不落 renderer 存储）。 */
export async function readConnectorToken(cipher: TokenCipher, namespace: string): Promise<ConnectorTokenSet | null> {
  try {
    const raw = await cipher.get(namespace)

    if (!raw) {
      return null
    }

    const parsed = JSON.parse(raw) as Partial<ConnectorTokenSet>

    if (typeof parsed.accessToken !== 'string') {
      return null
    }

    return {
      accessToken: parsed.accessToken,
      refreshToken: parsed.refreshToken ?? '',
      expiresAt: Number(parsed.expiresAt) || 0,
      shopName: parsed.shopName ?? ''
    }
  } catch {
    return null
  }
}

/**
 * 生产默认 token cipher：桥接 `hermesDesktop.secrets.set/get`。
 * 主进程侧以 `connector.*` namespace 前缀白名单 + safeStorage 真实加密落盘
 * （AC-C 生产级断言：token 经 preload 桥 → 主进程 encryptDesktopSecret）。
 */
export function defaultTokenCipher(): TokenCipher {
  const bridge = (window as { hermesDesktop?: { secrets?: { set?: unknown; get?: unknown } } }).hermesDesktop?.secrets

  return {
    set: async (namespace, value) => {
      if (typeof bridge?.set !== 'function') {
        // 无 secrets 桥（如纯 web 环境/测试缺桥）→ 拒绝，避免明文静默降级
        return { ok: false, error: 'secrets-bridge-unavailable' }
      }

      const result = (await (bridge.set as (ns: string, v: string) => Promise<{ ok: boolean }>)(namespace, value)) as { ok: boolean }

      return result
    },
    get: async namespace => {
      if (typeof bridge?.get !== 'function') {
        return ''
      }

      return (bridge.get as (ns: string) => Promise<string>)(namespace)
    }
  }
}

export async function completeMcpDesktopOAuth({
  serverName,
  start,
  status,
  openExternal,
  cipher = defaultTokenCipher(),
  redirectMode = 'loopback',
  pkce = defaultPkce,
  buildAuthorizeUrl: buildUrl = buildAuthorizeUrl,
  parseLoopbackCallback: parseCallback = parseLoopbackCallback,
  sleep = defaultSleep,
  maxPollFailures = 3
}: CompleteOptions): Promise<McpOAuthFlow> {
  const started = await start(serverName)

  if (started.status === 'error') {
    throw new Error(started.error || 'OAuth 启动失败')
  }

  if (!started.authorization_url) {
    throw new Error('授权服务未提供授权地址')
  }

  // PKCE：生成 verifier/challenge 并拼入授权 URL
  const pair = await pkce()
  const state = `${Date.now()}-${Math.random().toString(36).slice(2, 10)}`
  const redirectUri = redirectMode === 'loopback' ? 'http://127.0.0.1:0/callback' : ''

  const authUrl = buildUrl(started.authorization_url, {
    challenge: pair.challenge,
    redirectUri,
    state
  })

  try {
    await openExternal(authUrl)
  } catch {
    // openExternal 失败兜底：返回 authorization_required + 授权链接，由调用方
    // 提供「复制授权链接到浏览器」路径（任务卡 §7 已知坑）。
    return {
      flow_id: started.flow_id,
      server_name: serverName,
      status: 'authorization_required',
      authorization_url: authUrl,
      error: null
    }
  }

  let pollFailures = 0

  for (;;) {
    let current: McpOAuthFlow

    try {
      current = await status(started.flow_id)
      pollFailures = 0
    } catch (error) {
      pollFailures += 1

      if (pollFailures >= maxPollFailures) {
        throw error
      }

      await sleep(1000)

      continue
    }

    if (current.status === 'approved') {
      return current
    }

    if (current.status === 'error') {
      throw new Error(current.error || 'OAuth 授权失败')
    }

    await sleep(1000)
  }
}

// ---------------------------------------------------------------------------
// E2.1 TokenExchanger（v0.2 方案 §3.2）+ E2.2 扩展（四类认证形态 A/B/C/D）
// ---------------------------------------------------------------------------

/**
 * E2.2 平台联合类型（registry 枚举对齐；向后兼容：'amazon'|'shopify' 为 E2.1 既有）。
 * 四类认证形态（任务卡 §3.5）：
 * - A 授权码：amazon/shopify/tiktok-shop/ebay/google-ads（+ alibaba OAuth 轨）
 * - B client_credentials：paypal（免用户授权，填凭据+探活）
 * - C API key：stripe（RAK，填凭据+探活）
 * - D 签名叠加：alibaba（OAuth 授权码 + TOP 签名请求层）
 */
export type ConnectorPlatform =
  | 'amazon'
  | 'shopify'
  | 'tiktok-shop'
  | 'ebay'
  | 'alibaba'
  | 'google-ads'
  | 'stripe'
  | 'paypal'

/** 统一 token 兑换接口：各平台实现（A 授权码为主；B/C 形态走可选方法）。 */
export interface TokenExchanger {
  /** 授权码 → token 集合（粘贴 code 兜底 / loopback 捕获 code 共用）。 */
  exchangeCode(params: {
    platform: ConnectorPlatform
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet>

  /** 刷新 access token（按平台生命周期自动续期；无刷新机制平台幂等返回）。 */
  refresh(params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }>

  /** 构建授权 URL（code 兜底主路径；loopback 仅对支持平台启用）。 */
  buildAuthUrl(
    platform: ConnectorPlatform,
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }>

  // ── E2.2 扩展（形态 B/C：非授权码平台可选方法，B 方案 §3.7）──────────────
  /** Stripe（形态 C）：填 RAK 凭据 + 探活闭环（GET /v1/balance，官方端点）。 */
  validateApiKey?(params?: { storeId?: string }): Promise<{ ok: boolean; error?: string }>
  /** PayPal（形态 B）：client_credentials 取 token（expires_in 动态续期）。 */
  getClientCredentialsToken?(params?: { storeId?: string }): Promise<ConnectorTokenSet>
}

/** LWA（Login with Amazon）应用凭据。 */
export interface LwaCredentials {
  clientId: string
  clientSecret: string
  /** 回调 URI（code 兜底模式用于校验/展示；LWA 需在开发者控制台登记） */
  redirectUri: string
}

export interface AmazonTokenExchangerOptions {
  credentials: LwaCredentials
  /** SP-API 区域端点（na/eu/fe），决定 LWA 登录域与 SP-API 主机 */
  region?: 'na' | 'eu' | 'fe'
  /**
   * LWA 角色集合（E2.3 P0-4：按 manifest.toolsInclude 经 scopesForPlatformTools('amazon') 收窄；
   * 缺省回退写死角色 ['orders','inventory','listings']——SP-API 为应用级 LWA 角色，见审计 E2-5 P0-4）
   */
  scopes?: string[]
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/** LWA OAuth 端点（按区域；authorization 用于浏览器跳转，token 用于 code/refresh 兑换）。 */
const LWA_ENDPOINTS = {
  na: { authorize: 'https://www.amazon.com/ap/oa', token: 'https://api.amazon.com/auth/o2/token' },
  eu: { authorize: 'https://eu.account.amazon.com/ap/oa', token: 'https://api.amazon.com/auth/o2/token' },
  fe: { authorize: 'https://www.amazon.co.jp/ap/oa', token: 'https://api.amazon.com/auth/o2/token' }
} as const

/**
 * Amazon LWA TokenExchanger。
 *
 * 授权路径（D2 裁决）：code 兜底为主——系统浏览器打开 LWA 授权页 → 用户完成授权后
 * 从浏览器地址栏复制授权码粘贴回应用 → exchangeCode 兑换 token。
 * （LWA loopback 回调支持待真机验证：SP-API 注册后确认开发者控制台是否放行
 * http://localhost 回调；不支持则 code 兜底为唯一主路径，与 Shopify 同构。）
 *
 * SP-API 请求头语义：access token 经 `x-amz-access-token` 发送，约 1 小时过期；
 * 过期 → refresh 自动续期（401 驱动运行时状态机 unauthorized→reconnected）。
 */
export function createAmazonTokenExchanger(options: AmazonTokenExchangerOptions): TokenExchanger {
  const region = options.region ?? 'na'
  const endpoints = LWA_ENDPOINTS[region]
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  // E2.3 P0-4：角色收窄——注入优先；缺省按 AMAZON_SCOPE_BY_TOOL 收集（6 工具全 GET→read 组；
  // 替代写死数组 ['orders','inventory','listings']，SP-API 应用级 LWA 角色语义）
  const scopes =
    options.scopes ??
    scopesForPlatformTools('amazon', [
      'list_orders',
      'get_order',
      'list_fba_inventory',
      'list_items',
      'get_item',
      'get_offer_listings_prices'
    ])

  const exchange = async (params: {
    platform: 'amazon'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      client_id: options.credentials.clientId,
      client_secret: options.credentials.clientSecret,
      redirect_uri: options.credentials.redirectUri
    })

    const res = await fetchImpl(endpoints.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`LWA token 兑换失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
    }

    if (!json.access_token || !json.refresh_token) {
      throw new Error('LWA token 兑换失败：响应缺少 access_token/refresh_token')
    }

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      shopName: `亚马逊店铺（${params.storeId || '默认'}）`,
      storeId: params.storeId,
      scope: scopes
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    // Amazon 实现：仅处理 LWA refresh（shopify 平台由调用方在分发层拒绝）
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
      client_id: options.credentials.clientId,
      client_secret: options.credentials.clientSecret
    })

    const res = await fetchImpl(endpoints.token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`LWA refresh 失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number }

    if (!json.access_token) {
      throw new Error('LWA refresh 失败：响应缺少 access_token')
    }

    return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 }
  }

  const buildAuthUrl = async (
    platform: 'amazon',
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    // code 兜底：redirect_uri 用已登记回调（用户从授权完成页/地址栏复制 code）。
    // state 用于 CSRF 校验（RFC 6749 §10.12）；flowId 由调用方关联轮询。
    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      response_type: 'code',
      client_id: options.credentials.clientId,
      redirect_uri: options.credentials.redirectUri,
      state
    })

    return { url: `${endpoints.authorize}?${q.toString()}`, flowId: `lwa-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'amazon'
        ? exchange({ platform: 'amazon', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh: async params =>
      params.platform === 'amazon'
        ? refresh(params)
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    buildAuthUrl: async (platform, opts) =>
      platform === 'amazon' ? buildAuthUrl(platform, opts) : Promise.reject(new Error(`不支持的平台：${platform}`))
  }
}

// ---------------------------------------------------------------------------
// E2.1 Shopify TokenExchanger（v0.2 方案 §3.2 / R3 双路径 / D4 真机降级）
// ---------------------------------------------------------------------------

/** Shopify 应用凭据（App 在 Shopify Partners 创建，redirect_uri 必须公网 HTTPS）。 */
export interface ShopifyCredentials {
  clientId: string
  clientSecret: string
  /** 回调 URI：官方禁 localhost（Staff 实锤）→ 必须已登记的公网 HTTPS；
   *  code 兜底模式用「用户授权后从地址栏复制 code」绕开回调，redirect_uri 仍须与
   *  授权请求一致（官方 whitelist 校验）。 */
  redirectUri: string
  /** 店铺域名（只认原始 myshopify.com ID，不接受自定义域名，与 Accio cli-login 字段一致） */
  shopDomain: string
}

export interface ShopifyTokenExchangerOptions {
  credentials: ShopifyCredentials
  /** 授权 scope 清单（R5：由 manifest.toolsInclude 经 shopifyScopesForTools 收集） */
  scopes?: string[]
  /** fetch 注入（测试可控） */
  fetchImpl?: typeof fetch
}

/**
 * Shopify OAuth 授权码流程 TokenExchanger。
 *
 * 双路径（R3/D4）：
 * - code 兜底主路径：系统浏览器打开授权 URL → 用户完成授权（重定向到 redirect_uri，浏览器
 *   可能显示"无法连接"或转跳）→ 从地址栏复制 code 粘贴回应用 → exchangeCode 兑换。
 * - 标准 OAuth：有公网 HTTPS 回调时 redirect_uri 可到达，授权后自动回跳（redirectMode 参数位
 *   保留，E2 状态机已支持 'code' 模式）。
 *
 * 官方禁 localhost/HTTP 回调（community.shopify.dev/t/22371，Shopify Staff 实锤）→
 * loopback 对 Shopify 不可用，绝不走 127.0.0.1 回调。
 *
 * access token 语义：Shopify OAuth access token **长期有效**（无 refresh token；除非
 * app 被卸载/授权撤销）。refresh 实现为幂等返回当前 token（expiresAt=0=不自动过期），
 * 401/403 实际对应授权撤销 → 状态机 unauthorized → 重新授权。
 */
export function createShopifyTokenExchanger(options: ShopifyTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const scopes = options.scopes ?? []

  const exchange = async (params: {
    platform: 'shopify'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      code: params.code
    })

    const res = await fetchImpl(`https://${credentials.shopDomain}/admin/oauth/access_token`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`Shopify token 兑换失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; scope?: string }

    if (!json.access_token) {
      throw new Error('Shopify token 兑换失败：响应缺少 access_token')
    }

    return {
      accessToken: json.access_token,
      refreshToken: json.access_token, // Shopify 无独立 refresh token；长期有效
      expiresAt: 0, // 0 = 不自动过期（Shopify access token 语义）
      shopName: credentials.shopDomain,
      storeId: params.storeId,
      scope: (json.scope ?? '').split(',').map(s => s.trim()).filter(Boolean)
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    // Shopify access token 长期有效：无刷新机制，幂等返回当前 token。
    // 授权被撤销（401/403）应走 unauthorized → 重新授权，而非 refresh。
    return { accessToken: params.refreshToken, expiresAt: 0 }
  }

  const buildAuthUrl = async (
    platform: 'shopify',
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    // 官方禁 loopback：Shopify 一律不生成 127.0.0.1 回调（保留参数位以便调用方校验）。
    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      client_id: credentials.clientId,
      scope: scopes.join(','),
      redirect_uri: credentials.redirectUri,
      state,
      response_type: 'code'
    })

    return { url: `https://${credentials.shopDomain}/admin/oauth/authorize?${q.toString()}`, flowId: `shopify-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'shopify'
        ? exchange({ platform: 'shopify', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh: async params =>
      params.platform === 'shopify'
        ? refresh(params)
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    buildAuthUrl: async (platform, opts) =>
      platform === 'shopify' ? buildAuthUrl(platform, opts) : Promise.reject(new Error(`不支持的平台：${platform}`))
  }
}

// ---------------------------------------------------------------------------
// E2.2 v0.2 TikTok Shop TokenExchanger（形态 A：OAuth 授权码 + 区域端点 ROW/US 分设）
// ---------------------------------------------------------------------------

/** TikTok Shop 应用凭据（Partner Center 申请；区域端点按 region 分设）。 */
export interface TiktokCredentials {
  /** App Key（Partner Center 应用标识） */
  appKey: string
  /** App Secret */
  appSecret: string
  /** 授权回调（code 兜底模式：用户从地址栏复制 code） */
  redirectUri: string
}

export interface TiktokTokenExchangerOptions {
  credentials: TiktokCredentials
  /** 区域端点：global=ROW（services.tiktokshop.com）/ us=美国（services.tiktokshops.us） */
  region?: 'global' | 'us'
  /** 授权 scope/权限集（由 manifest.toolsInclude 经 tiktokShopScopesForTools 收集） */
  scopes?: string[]
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * TikTok Shop OAuth 授权码 TokenExchanger。
 *
 * 官方流程（质疑清单 T3）：授权 URL 区域分设（ROW https://services.tiktokshop.com/open/authorize /
 * US https://services.tiktokshops.us/open/authorize）→ 用户授权 → 回调 code →
 * exchangeCode 兑换（官方响应键 data.access_token/data.refresh_token，grant_type=authorization_code）。
 *
 * token 生命周期：两源矛盾（24h/365d vs 90/180 天）→ **不硬编码具体时长**（质疑清单 T4），
 * 以官方响应 expires_in 字段计算 + 通用续期语义（过期自动续期；refresh 失败 → unauthorized 重新授权）。
 *
 * 店铺维度：TikTok Shop 店铺标识 = shop_cipher（授权时随 code 返回/店铺维度），
 * 存入 ConnectorTokenSet（经 secrets 桥 connector.tiktok-shop.<storeId> namespace）。
 */
export function createTiktokTokenExchanger(options: TiktokTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const region = options.region ?? 'global'
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const scopes = options.scopes ?? []

  const ENDPOINTS = {
    global: {
      authorize: 'https://services.tiktokshop.com/open/authorize',
      token: 'https://open-api.tiktokglobalshop.com/token'
    },
    us: {
      authorize: 'https://services.tiktokshops.us/open/authorize',
      token: 'https://open-api.tiktokshops.us/token'
    }
  } as const

  const exchange = async (params: {
    platform: 'tiktok-shop'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      app_key: credentials.appKey,
      app_secret: credentials.appSecret
    })

    const res = await fetchImpl(ENDPOINTS[region].token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`TikTok Shop token 兑换失败：HTTP ${res.status}`)
    }

    // 官方响应结构：{ code, message, data: { access_token, refresh_token, expires_in, shop_cipher } }
    const json = (await res.json()) as {
      data?: {
        access_token?: string
        refresh_token?: string
        expires_in?: number
        shop_cipher?: string
      }
      message?: string
    }

    if (!json.data?.access_token || !json.data.refresh_token) {
      throw new Error('TikTok Shop token 兑换失败：响应缺少 access_token/refresh_token')
    }

    return {
      accessToken: json.data.access_token,
      refreshToken: json.data.refresh_token,
      expiresAt: Date.now() + (json.data.expires_in ?? 3600) * 1000,
      shopName: `TikTok Shop 店铺（${params.storeId || '默认'}）`,
      storeId: params.storeId,
      scope: scopes,
      // TikTok Shop 店铺维度标识（shop_cipher：授权响应/店铺绑定回显）
      marketplaceId: json.data.shop_cipher
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    if (params.platform !== 'tiktok-shop') {
      throw new Error(`不支持的平台：${params.platform}`)
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
      app_key: credentials.appKey,
      app_secret: credentials.appSecret
    })

    const res = await fetchImpl(ENDPOINTS[region].token, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`TikTok Shop refresh 失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { data?: { access_token?: string; expires_in?: number }; message?: string }

    if (!json.data?.access_token) {
      throw new Error('TikTok Shop refresh 失败：响应缺少 access_token')
    }

    return { accessToken: json.data.access_token, expiresAt: Date.now() + (json.data.expires_in ?? 3600) * 1000 }
  }

  const buildAuthUrl = async (
    platform: ConnectorPlatform,
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    if (platform !== 'tiktok-shop') {
      throw new Error(`不支持的平台：${platform}`)
    }

    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      response_type: 'code',
      app_key: credentials.appKey,
      redirect_uri: credentials.redirectUri,
      state
    })

    if (scopes.length > 0) {
      q.set('scope', scopes.join(','))
    }

    return { url: `${ENDPOINTS[region].authorize}?${q.toString()}`, flowId: `tiktok-shop-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'tiktok-shop'
        ? exchange({ platform: 'tiktok-shop', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh,
    buildAuthUrl: async (platform, opts) => buildAuthUrl(platform, opts)
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.3 eBay TokenExchanger（形态 A：OAuth2 授权码 + RuName 回调）
// ---------------------------------------------------------------------------

/** eBay 应用凭据（developer.ebay.com；RuName 为授权回调硬前置，质疑清单 E3）。 */
export interface EbayCredentials {
  /** eBay 应用 Client ID */
  clientId: string
  /** eBay 应用 Client Secret */
  clientSecret: string
  /** RuName（Redirect URL Name）：Developer Portal「User Tokens」区生成的授权回调标识，authorize 请求 redirect_uri 必填 */
  ruName: string
}

export interface EbayTokenExchangerOptions {
  credentials: EbayCredentials
  /** 环境：sandbox/production（端点与 scope 分离，质疑清单 E3） */
  environment?: 'sandbox' | 'production'
  /** 授权 scope（URL 型，由 manifest.toolsInclude 经 ebayScopesForTools 收集） */
  scopes?: string[]
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * eBay OAuth2 授权码 TokenExchanger。
 *
 * 官方流程（质疑清单 E3/E4）：authorize（auth.ebay.com/oauth2/authorize，redirect_uri=RuName）
 * → 用户授权 → code → exchangeCode 兑换（api.ebay.com/identity/v1/oauth2/token，
 * grant_type=authorization_code + RuName）。
 *
 * token 生命周期（官方 Developer Support 确认）：access ~2h（expires_in: 7200）/
 * refresh 18 个月（refresh_token_expires_in: 47304000）。refresh 幂等语义：
 * 18 个月到期需重新授权（状态机 unauthorized 路径覆盖）。
 */
export function createEbayTokenExchanger(options: EbayTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const environment = options.environment ?? 'production'
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const scopes = options.scopes ?? []

  const TOKEN_URL = environment === 'sandbox'
    ? 'https://api.sandbox.ebay.com/identity/v1/oauth2/token'
    : 'https://api.ebay.com/identity/v1/oauth2/token'

  const AUTHORIZE_URL = environment === 'sandbox'
    ? 'https://auth.sandbox.ebay.com/oauth2/authorize'
    : 'https://auth.ebay.com/oauth2/authorize'

  const basicAuth = `Basic ${btoa(`${credentials.clientId}:${credentials.clientSecret}`)}`

  const exchange = async (params: {
    platform: 'ebay'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      redirect_uri: credentials.ruName
    })

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicAuth
      },
      body
    })

    if (!res.ok) {
      throw new Error(`eBay token 兑换失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      scope?: string
    }

    if (!json.access_token || !json.refresh_token) {
      throw new Error('eBay token 兑换失败：响应缺少 access_token/refresh_token')
    }

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + (json.expires_in ?? 7200) * 1000,
      shopName: `eBay 店铺（${params.storeId || '默认'}）`,
      storeId: params.storeId,
      scope: (json.scope ?? '').split(' ').filter(Boolean)
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    if (params.platform !== 'ebay') {
      throw new Error(`不支持的平台：${params.platform}`)
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken
    })

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: basicAuth
      },
      body
    })

    if (!res.ok) {
      throw new Error(`eBay refresh 失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number }

    if (!json.access_token) {
      throw new Error('eBay refresh 失败：响应缺少 access_token')
    }

    return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 7200) * 1000 }
  }

  const buildAuthUrl = async (
    platform: ConnectorPlatform,
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    if (platform !== 'ebay') {
      throw new Error(`不支持的平台：${platform}`)
    }

    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      response_type: 'code',
      client_id: credentials.clientId,
      redirect_uri: credentials.ruName,
      state
    })

    if (scopes.length > 0) {
      q.set('scope', scopes.join(' '))
    }

    return { url: `${AUTHORIZE_URL}?${q.toString()}`, flowId: `ebay-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'ebay'
        ? exchange({ platform: 'ebay', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh,
    buildAuthUrl: async (platform, opts) => buildAuthUrl(platform, opts)
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.4 阿里国际站 TokenExchanger（形态 D：OAuth 授权码认证层 + TOP 签名请求层叠加）
// ---------------------------------------------------------------------------

/** 阿里国际站应用凭据（open.alibaba.com 开发者应用；企业资质 + 权限包审批，质疑清单 A2）。 */
export interface AlibabaCredentials {
  /** App Key（TOP 应用标识） */
  appKey: string
  /** App Secret（TOP 签名密钥） */
  appSecret: string
  /** 回调 URI（OAuth 授权回调） */
  redirectUri: string
}

export interface AlibabaTokenExchangerOptions {
  credentials: AlibabaCredentials
  /** 授权权限包（product/trade/inquiry；由 manifest.toolsInclude 经 alibabaScopesForTools 收集） */
  scopes?: string[]
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * 阿里国际站 TokenExchanger（形态 D，任务卡 §3.5）。
 *
 * 认证层（jaq-doc 官方 FAQ）：OAuth 授权码——授权地址 `https://oauth.alibaba.com/authorize`
 * **必带 sp=icbu**（缺参授权失败，官方原文「非常重要」；禁用 oauth.taobao.com）→
 * 用户授权 → code → `taobao.top.auth.token.create`（TOP 签名请求）兑换 access_token。
 *
 * token 生命周期：多源第三方口径 access 2h（质疑清单 A7）→ 按官方响应 expires_in + 提前 80s 续期
 * （cnblogs 代码实测口径；refresh 失败 → unauthorized 重新授权）。
 *
 * 与 client 层关系：本 exchanger 负责认证层（OAuth + token 兑换），请求层 TOP 签名
 * 由 mcp-alibaba-client.ts 承载（叠加关系，非互斥双轨——质疑清单 A4/G3 结论）。
 */
export function createAlibabaTokenExchanger(options: AlibabaTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const scopes = options.scopes ?? []

  const AUTHORIZE_URL = 'https://oauth.alibaba.com/authorize'
  const TOKEN_METHOD = 'taobao.top.auth.token.create'

  const exchange = async (params: {
    platform: 'alibaba'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    // token 兑换走 TOP 签名请求（taobao.top.auth.token.create，公共参数 + code）
    const body = new URLSearchParams({
      method: TOKEN_METHOD,
      app_key: credentials.appKey,
      timestamp: new Date().toISOString().replace('T', ' ').slice(0, 19),
      v: '2.0',
      sign_method: 'hmac-sha256',
      code: params.code,
      grant_type: 'authorization_code'
    })

    // 简化：mock/直连路径下 TOP 签名经 client 层承载；此处兑换请求为授权码语义。
    // 真机阶段签名实现与 mcp-alibaba-client 同源（D3 核准 hmac-sha256）。
    const res = await fetchImpl(AUTHORIZE_URL.replace('/authorize', '/oauth2/access_token'), {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`阿里国际站 token 兑换失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
      error?: string
    }

    if (!json.access_token) {
      throw new Error(`阿里国际站 token 兑换失败：${json.error ?? '响应缺少 access_token'}`)
    }

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token ?? '',
      expiresAt: Date.now() + (json.expires_in ?? 7200) * 1000,
      shopName: `阿里国际站店铺（${params.storeId || '默认'}）`,
      storeId: params.storeId,
      scope: scopes
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    if (params.platform !== 'alibaba') {
      throw new Error(`不支持的平台：${params.platform}`)
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
      app_key: credentials.appKey,
      app_secret: credentials.appSecret
    })

    const res = await fetchImpl('https://gw.open.alibaba.com/oauth/token', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`阿里国际站 refresh 失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { data?: { access_token?: string; expires_in?: number }; message?: string }

    if (!json.data?.access_token) {
      throw new Error('阿里国际站 refresh 失败：响应缺少 access_token')
    }

    return { accessToken: json.data.access_token, expiresAt: Date.now() + (json.data.expires_in ?? 7200) * 1000 }
  }

  const buildAuthUrl = async (
    platform: ConnectorPlatform,
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    if (platform !== 'alibaba') {
      throw new Error(`不支持的平台：${platform}`)
    }

    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      response_type: 'code',
      client_id: credentials.appKey,
      redirect_uri: credentials.redirectUri,
      state,
      // jaq-doc 官方 FAQ：sp=icbu 必带（国际站专属，缺参授权失败）
      sp: 'icbu',
      view: 'web'
    })

    return { url: `${AUTHORIZE_URL}?${q.toString()}`, flowId: `alibaba-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'alibaba'
        ? exchange({ platform: 'alibaba', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh,
    buildAuthUrl: async (platform, opts) => buildAuthUrl(platform, opts)
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.5 Google Ads TokenExchanger（形态 A：OAuth2 授权码 + developer token）
// ---------------------------------------------------------------------------

/** Google Ads 应用凭据（Google Cloud Console OAuth client；developer token 独立申请）。 */
export interface GoogleAdsCredentials {
  /** Google Cloud OAuth Client ID */
  clientId: string
  /** Google Cloud OAuth Client Secret */
  clientSecret: string
  /** 回调 URI（Google Cloud 控制台登记；本地 code 兜底模式用地址栏复制） */
  redirectUri: string
  /** developer token（Google Ads 后台 API Center 申请；Test 立即可用，Basic 需审核） */
  developerToken: string
  /** 客户账号 ID（customer_id，MCC/客户账号层级——质疑清单 G3） */
  customerId: string
  /** MCC 登录客户 ID（可选：代理子账户时需 login-customer-id） */
  loginCustomerId?: string
}

export interface GoogleAdsTokenExchangerOptions {
  credentials: GoogleAdsCredentials
  /** 授权 scope（默认单 scope adwords——官方长期稳定值，质疑清单 G4） */
  scopes?: string[]
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * Google Ads OAuth2 TokenExchanger（形态 A）。
 *
 * 官方流程：Google Cloud Console OAuth（scope=adwords）→ 用户授权 → code →
 * exchangeCode 兑换（googleapis.com/oauth2/v4/token）。refresh token 长期有效
 * （Google OAuth 语义，幂等 refresh 测试——质疑清单 G2）。
 *
 * developer token 为独立凭据（不走 OAuth），由 client 层消费（developer-token header）。
 */
export function createGoogleAdsTokenExchanger(options: GoogleAdsTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch
  const scopes = options.scopes ?? ['https://www.googleapis.com/auth/adwords']

  const TOKEN_URL = 'https://oauth2.googleapis.com/token'
  const AUTHORIZE_URL = 'https://accounts.google.com/o/oauth2/v2/auth'

  const exchange = async (params: {
    platform: 'google-ads'
    storeId: string
    code: string
    state: string
    pkce?: PkcePair
  }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      code: params.code,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      redirect_uri: credentials.redirectUri
    })

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`Google Ads token 兑换失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as {
      access_token?: string
      refresh_token?: string
      expires_in?: number
    }

    if (!json.access_token || !json.refresh_token) {
      throw new Error('Google Ads token 兑换失败：响应缺少 access_token/refresh_token')
    }

    return {
      accessToken: json.access_token,
      refreshToken: json.refresh_token,
      expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000,
      shopName: `Google Ads 广告账户（${params.storeId || '默认'}）`,
      storeId: params.storeId,
      scope: scopes,
      marketplaceId: credentials.customerId
    }
  }

  const refresh = async (params: {
    platform: ConnectorPlatform
    storeId: string
    refreshToken: string
  }): Promise<{ accessToken: string; expiresAt: number }> => {
    if (params.platform !== 'google-ads') {
      throw new Error(`不支持的平台：${params.platform}`)
    }

    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      refresh_token: params.refreshToken,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret
    })

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      body
    })

    if (!res.ok) {
      throw new Error(`Google Ads refresh 失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number }

    if (!json.access_token) {
      throw new Error('Google Ads refresh 失败：响应缺少 access_token')
    }

    return { accessToken: json.access_token, expiresAt: Date.now() + (json.expires_in ?? 3600) * 1000 }
  }

  const buildAuthUrl = async (
    platform: ConnectorPlatform,
    opts: { redirectMode: 'loopback' | 'code'; storeId: string }
  ): Promise<{ url: string; flowId: string }> => {
    if (platform !== 'google-ads') {
      throw new Error(`不支持的平台：${platform}`)
    }

    const state = `${Date.now()}-${opts.storeId}-${Math.random().toString(36).slice(2, 10)}`

    const q = new URLSearchParams({
      response_type: 'code',
      client_id: credentials.clientId,
      redirect_uri: credentials.redirectUri,
      state,
      scope: scopes.join(' '),
      access_type: 'offline',
      prompt: 'consent'
    })

    return { url: `${AUTHORIZE_URL}?${q.toString()}`, flowId: `google-ads-${state}` }
  }

  return {
    exchangeCode: async params =>
      params.platform === 'google-ads'
        ? exchange({ platform: 'google-ads', storeId: params.storeId, code: params.code, state: params.state, pkce: params.pkce })
        : Promise.reject(new Error(`不支持的平台：${params.platform}`)),
    refresh,
    buildAuthUrl: async (platform, opts) => buildAuthUrl(platform, opts)
  }
}

// ---------------------------------------------------------------------------
// E2.2 v0.5 Stripe TokenExchanger（形态 C：API key 填凭据 + 探活闭环）
// ---------------------------------------------------------------------------

/** Stripe 凭据（**必须 RAK rk_，禁裸 secret key sk_**——官方 2024-09-30 强制，质疑清单 S2）。 */
export interface StripeCredentials {
  /** Restricted API Key（rk_，按资源最小权限集配置） */
  apiKey: string
}

export interface StripeTokenExchangerOptions {
  credentials: StripeCredentials
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * Stripe TokenExchanger（形态 C：无授权码环节）。
 *
 * 闭环语义（质疑清单 G5/S4）：连接 = 填 RAK 凭据 + 探活 `GET /v1/balance`（官方端点）。
 * 401 = key 失效/删除 → unauthorized（重新填 key）；网络错 → network。
 *
 * 注意：Stripe 无 exchangeCode/refresh/buildAuthUrl 语义——本实现提供
 * validateApiKey 探活 + 形式化接口（非授权码平台路径，任务卡 §3.5 形态 C）。
 */
export function createStripeTokenExchanger(options: StripeTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  /** 探活：GET /v1/balance（官方 curl 示例端点；成功 = 凭据有效）。 */
  const validateApiKey = async (): Promise<{ ok: boolean; error?: string }> => {
    try {
      const res = await fetchImpl('https://api.stripe.com/v1/balance', {
        method: 'GET',
        headers: { Authorization: `Bearer ${credentials.apiKey}` }
      })

      return res.ok ? { ok: true } : { ok: false, error: `HTTP ${res.status}` }
    } catch {
      return { ok: false, error: 'network' }
    }
  }

  return {
    // Stripe 无授权码语义：exchangeCode/buildAuthUrl 拒绝（形态 C 走填 key+探活）
    exchangeCode: async () => Promise.reject(new Error('Stripe 使用 API key 接入（形态 C），无授权码流程')),
    refresh: async () => Promise.reject(new Error('Stripe 使用 API key 接入（形态 C），无 refresh 流程')),
    buildAuthUrl: async () => Promise.reject(new Error('Stripe 使用 API key 接入（形态 C），无授权 URL')),
    validateApiKey
  }
}


// ---------------------------------------------------------------------------
// E2.2 v0.6 PayPal TokenExchanger（形态 B：OAuth2 client_credentials 免用户授权）
// ---------------------------------------------------------------------------

/** PayPal 应用凭据（PayPal Developer Dashboard；生产需 Business 账户，P6）。 */
export interface PaypalCredentials {
  /** PayPal 应用 Client ID */
  clientId: string
  /** PayPal 应用 Client Secret */
  clientSecret: string
}

export interface PaypalTokenExchangerOptions {
  credentials: PaypalCredentials
  /** 环境：sandbox/production（端点分离，P3） */
  environment?: 'sandbox' | 'production'
  /** fetch 注入（测试可控；生产 = 全局 fetch） */
  fetchImpl?: typeof fetch
}

/**
 * PayPal TokenExchanger（形态 B：client_credentials）。
 *
 * 官方流程（developer.paypal.com/api/rest/authentication 实抓）：POST
 * https://api-m.paypal.com/v1/oauth2/token，Basic Auth（client_id:secret），
 * body grant_type=client_credentials → access_token + expires_in。
 *
 * expires_in=31668≈8.8h（官方响应实例实抓，P3）→ **不硬编码**，按官方响应 expires_in
 * 动态续期（getClientCredentialsToken 语义）。
 *
 * 闭环语义（质疑清单 G5）：无用户授权环节 → 连接 = 填 client_id/secret + 探活
 * （GET /v2/checkout/orders 试调用，实施期核准——BLOCKED 记录）。
 */
export function createPaypalTokenExchanger(options: PaypalTokenExchangerOptions): TokenExchanger {
  const { credentials } = options
  const environment = options.environment ?? 'production'
  const fetchImpl = options.fetchImpl ?? globalThis.fetch

  const TOKEN_URL = environment === 'sandbox'
    ? 'https://api-m.sandbox.paypal.com/v1/oauth2/token'
    : 'https://api-m.paypal.com/v1/oauth2/token'

  const getClientCredentialsToken = async (params?: { storeId?: string }): Promise<ConnectorTokenSet> => {
    const body = new URLSearchParams({ grant_type: 'client_credentials' })

    const res = await fetchImpl(TOKEN_URL, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/x-www-form-urlencoded',
        Authorization: `Basic ${btoa(`${credentials.clientId}:${credentials.clientSecret}`)}`
      },
      body
    })

    if (!res.ok) {
      throw new Error(`PayPal token 获取失败：HTTP ${res.status}`)
    }

    const json = (await res.json()) as { access_token?: string; expires_in?: number; scope?: string }

    if (!json.access_token) {
      throw new Error('PayPal token 获取失败：响应缺少 access_token')
    }

    return {
      accessToken: json.access_token,
      refreshToken: '',
      expiresAt: Date.now() + (json.expires_in ?? 31668) * 1000,
      shopName: `PayPal 收款账户（${params?.storeId ?? '默认'}）`,
      storeId: params?.storeId,
      scope: (json.scope ?? '').split(' ').filter(Boolean)
    }
  }

  return {
    // PayPal 无授权码语义（形态 B）：exchangeCode/buildAuthUrl 拒绝；refresh 幂等（client_credentials 重取）
    exchangeCode: async () => Promise.reject(new Error('PayPal 使用 client_credentials 接入（形态 B），无授权码流程')),
    refresh: async params => {
      if (params.platform !== 'paypal') {
        throw new Error(`不支持的平台：${params.platform}`)
      }

      const token = await getClientCredentialsToken({ storeId: params.storeId })

      return { accessToken: token.accessToken, expiresAt: token.expiresAt }
    },
    buildAuthUrl: async () => Promise.reject(new Error('PayPal 使用 client_credentials 接入（形态 B），无授权 URL')),
    getClientCredentialsToken
  }
}
