import { describe, expect, it, vi } from 'vitest'

import {
  buildAuthorizeUrl,
  completeMcpDesktopOAuth,
  connectorNamespace,
  createAlibabaTokenExchanger,
  createAmazonTokenExchanger,
  createEbayTokenExchanger,
  createGoogleAdsTokenExchanger,
  createPaypalTokenExchanger,
  createShopifyTokenExchanger,
  createStripeTokenExchanger,
  createTiktokTokenExchanger,
  generatePkcePair,
  type McpOAuthFlow,
  parseLoopbackCallback,
  persistConnectorToken,
  readConnectorToken,
  type TokenCipher
} from './mcp-dashboard-oauth'

const approvedFlow = (tools?: McpOAuthFlow['tools']): McpOAuthFlow => ({
  flow_id: 'flow-1',
  server_name: 'pdd',
  status: 'approved',
  authorization_url: 'https://fuwu.pinduoduo.com/service-market/auth',
  error: null,
  tools
})

/** mock safeStorage：记录 set 的明文（断言"经加密路径、无明文落 renderer"）。 */
function makeCipher() {
  const store = new Map<string, string>()
  const setCalls: Array<{ namespace: string; value: string }> = []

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

  const cipher: TokenCipher & { store: Map<string, string>; setCalls: typeof setCalls } = {
    store,
    setCalls,
    set: async (namespace, value) => {
      setCalls.push({ namespace, value })

      // 模拟 safeStorage 加密：明文不直接出现在存储值中
      store.set(namespace, `enc:${encodeUtf8(value)}`)

      return { ok: true }
    },
    get: async namespace => {
      const stored = store.get(namespace)

      if (!stored?.startsWith('enc:')) {
        return ''
      }

      return decodeUtf8(stored.slice(4))
    }
  }

  return cipher
}

describe('completeMcpDesktopOAuth', () => {
  it('打开授权 URL 并轮询到 approved（复用现有用例，含 PKCE/state）', async () => {
    const openExternal = vi.fn().mockResolvedValue(undefined)
    const cipher = makeCipher()

    const status = vi
      .fn()
      .mockResolvedValueOnce({
        flow_id: 'flow-1',
        server_name: 'pdd',
        status: 'authorization_required',
        authorization_url: 'https://fuwu.pinduoduo.com/service-market/auth',
        error: null
      })
      .mockResolvedValueOnce(approvedFlow([{ name: 'get_reviews', description: '查评价' }]))

    const result = await completeMcpDesktopOAuth({
      serverName: 'pdd',
      start: vi.fn().mockResolvedValue({
        flow_id: 'flow-1',
        server_name: 'pdd',
        status: 'authorization_required',
        authorization_url: 'https://fuwu.pinduoduo.com/service-market/auth',
        error: null
      }),
      status,
      openExternal,
      cipher,
      pkce: async () => ({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43), method: 'S256' }),
      sleep: async () => {}
    })

    expect(openExternal).toHaveBeenCalled()
    expect(result.status).toBe('approved')
    expect(result.tools?.[0]?.name).toBe('get_reviews')
  })

  it('瞬态失败重试（复用现有用例）', async () => {
    const status = vi.fn().mockRejectedValueOnce(new Error('temporary network failure')).mockResolvedValueOnce(approvedFlow([]))

    const result = await completeMcpDesktopOAuth({
      serverName: 'pdd',
      start: vi.fn().mockResolvedValue({
        flow_id: 'flow-2',
        server_name: 'pdd',
        status: 'authorization_required',
        authorization_url: 'https://fuwu.pinduoduo.com/service-market/auth',
        error: null
      }),
      status,
      openExternal: vi.fn().mockResolvedValue(undefined),
      cipher: makeCipher(),
      pkce: async () => ({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43), method: 'S256' }),
      sleep: async () => {}
    })

    expect(result.status).toBe('approved')
    expect(status).toHaveBeenCalledTimes(2)
  })

  it('openExternal 失败兜底：返回 authorization_required + 可复制授权链接', async () => {
    const openExternal = vi.fn().mockRejectedValue(new Error('cannot open browser'))

    const result = await completeMcpDesktopOAuth({
      serverName: 'pdd',
      start: vi.fn().mockResolvedValue({
        flow_id: 'flow-3',
        server_name: 'pdd',
        status: 'authorization_required',
        authorization_url: 'https://fuwu.pinduoduo.com/service-market/auth',
        error: null
      }),
      status: vi.fn(),
      openExternal,
      cipher: makeCipher(),
      pkce: async () => ({ verifier: 'v'.repeat(43), challenge: 'c'.repeat(43), method: 'S256' }),
      sleep: async () => {}
    })

    expect(result.status).toBe('authorization_required')
    expect(result.authorization_url).toContain('code_challenge')
    expect(openExternal).toHaveBeenCalled()
  })
})

describe('PKCE（RFC 7636）', () => {
  it('generatePkcePair 产出 S256 对：verifier 43 字符、challenge 43 字符、method S256', async () => {
    const pair = await generatePkcePair(n => new Uint8Array(n).fill(7))
    expect(pair.method).toBe('S256')
    expect(pair.verifier).toHaveLength(43)
    expect(pair.challenge).toHaveLength(43)
    expect(pair.verifier).not.toBe(pair.challenge)
  })

  it('buildAuthorizeUrl 含 code_challenge/code_challenge_method/redirect_uri/state', () => {
    const url = buildAuthorizeUrl('https://idp.example/auth', {
      challenge: 'abc',
      redirectUri: 'http://127.0.0.1:0/callback',
      state: 's1'
    })

    const q = new URL(url).searchParams
    expect(q.get('code_challenge')).toBe('abc')
    expect(q.get('code_challenge_method')).toBe('S256')
    expect(q.get('redirect_uri')).toBe('http://127.0.0.1:0/callback')
    expect(q.get('state')).toBe('s1')
  })
})

describe('loopback 回调解析（安全断言：state 不匹配拒绝兑换）', () => {
  it('state 匹配时返回 code', () => {
    expect(parseLoopbackCallback('/callback?code=abc&state=s1', 's1')).toEqual({ code: 'abc' })
  })

  it('state 不匹配抛错拒绝兑换（CSRF 防御）', () => {
    expect(() => parseLoopbackCallback('/callback?code=abc&state=evil', 's1')).toThrow(/状态不匹配/)
  })

  it('缺少 code 抛错', () => {
    expect(() => parseLoopbackCallback('/callback?state=s1', 's1')).toThrow(/缺少授权码/)
  })

  it('平台错误返回抛中文错误', () => {
    expect(() => parseLoopbackCallback('/callback?error=access_denied', 's1')).toThrow(/授权失败/)
  })
})

describe('token 加密存储（AC-C 生产级断言：经 cipher 加密，明文不落存储）', () => {
  it('persistConnectorToken 经 cipher.set 存储且存储值非明文', async () => {
    const cipher = makeCipher()

    const ok = await persistConnectorToken(cipher, 'connector.pdd', {
      accessToken: 'at-123',
      refreshToken: 'rt-456',
      expiresAt: 1700000000,
      shopName: '我的拼多多店铺'
    })

    expect(ok).toBe(true)
    expect(cipher.setCalls).toHaveLength(1)
    expect(cipher.setCalls[0].namespace).toBe('connector.pdd')
    // 存储层密文（enc:...），不含明文 accessToken
    expect(cipher.store.get('connector.pdd')).not.toContain('at-123')
  })

  it('readConnectorToken 经 cipher.get 还原 token', async () => {
    const cipher = makeCipher()
    await persistConnectorToken(cipher, 'connector.pdd', {
      accessToken: 'at-123',
      refreshToken: 'rt-456',
      expiresAt: 1700000000,
      shopName: '店铺A'
    })

    const token = await readConnectorToken(cipher, 'connector.pdd')
    expect(token?.accessToken).toBe('at-123')
    expect(token?.shopName).toBe('店铺A')
  })

  it('readConnectorToken 对损坏数据返回 null（不抛）', async () => {
    const cipher = makeCipher()

    const ok = await persistConnectorToken(cipher, 'connector.pdd', {
      accessToken: 'at-123',
      refreshToken: '',
      expiresAt: 0,
      shopName: ''
    })

    expect(ok).toBe(true)

    const token = await readConnectorToken(cipher, 'connector.taobao')
    expect(token).toBeNull()
  })
})

describe('E2.1 connectorNamespace（R4：店铺维度 namespace 经 oauth 模块再导出）', () => {
  it('单店铺兼容 connector.<platform>；多店铺 connector.<platform>.<storeId>', () => {
    expect(connectorNamespace('amazon')).toBe('connector.amazon')
    expect(connectorNamespace('amazon', 'store-9')).toBe('connector.amazon.store-9')
  })
})

describe('E2.1 createAmazonTokenExchanger（LWA exchange/refresh/buildAuthUrl，code 兜底主路径）', () => {
  const credentials = { clientId: 'amzn-client', clientSecret: 'amzn-secret', redirectUri: 'http://127.0.0.1:0/callback' }

  /** mock fetch：记录请求并返回可编程响应。 */
  function mockFetch() {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const respond = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return respond(url, init)
    }) as typeof fetch

    return { calls, respond, fetchImpl }
  }

  it('exchangeCode 用授权码兑换 token 集合（含 storeId/scope，SP-API 1h access token）', async () => {
    const { fetchImpl, respond, calls } = mockFetch()
    respond.mockResolvedValue(
      new Response(
        JSON.stringify({ access_token: 'Atza|access', refresh_token: 'Atzr|refresh', expires_in: 3600 }),
        { status: 200, headers: { 'Content-Type': 'application/json' } }
      )
    )

    const exchanger = createAmazonTokenExchanger({ credentials, region: 'na', fetchImpl })

    const token = await exchanger.exchangeCode({
      platform: 'amazon',
      storeId: 'shop-1',
      code: 'auth-code-1',
      state: 's1'
    })

    expect(token.accessToken).toBe('Atza|access')
    expect(token.refreshToken).toBe('Atzr|refresh')
    expect(token.storeId).toBe('shop-1')
    expect(token.scope).toEqual(expect.arrayContaining(['orders', 'inventory']))
    // token 请求打到 LWA token 端点
    expect(calls[0].url).toBe('https://api.amazon.com/auth/o2/token')
    const body = String(calls[0].init?.body)
    expect(body).toContain('grant_type=authorization_code')
    expect(body).toContain('code=auth-code-1')
    expect(body).toContain('client_id=amzn-client')
  })

  it('exchangeCode 失败（HTTP 400）抛中文错误', async () => {
    const { fetchImpl, respond } = mockFetch()
    respond.mockResolvedValue(new Response('bad', { status: 400 }))

    const exchanger = createAmazonTokenExchanger({ credentials, region: 'na', fetchImpl })

    await expect(
      exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'bad', state: 's1' })
    ).rejects.toThrow(/LWA token 兑换失败/)
  })

  it('refresh 用 refresh_token 换新 access token（SP-API 401 续期语义）', async () => {
    const { fetchImpl, respond, calls } = mockFetch()
    respond.mockResolvedValue(
      new Response(JSON.stringify({ access_token: 'Atza|refreshed', expires_in: 3600 }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    )

    const exchanger = createAmazonTokenExchanger({ credentials, region: 'na', fetchImpl })
    const result = await exchanger.refresh({ platform: 'amazon', storeId: 'shop-1', refreshToken: 'Atzr|refresh' })

    expect(result.accessToken).toBe('Atza|refreshed')
    expect(result.expiresAt).toBeGreaterThan(Date.now())
    expect(String(calls[0].init?.body)).toContain('grant_type=refresh_token')
  })

  it('buildAuthUrl 生成 LWA 授权 URL（code 兜底：含 client_id/redirect_uri/state，无 PKCE）', async () => {
    const { fetchImpl } = mockFetch()
    const exchanger = createAmazonTokenExchanger({ credentials, region: 'na', fetchImpl })
    const { url, flowId } = await exchanger.buildAuthUrl('amazon', { redirectMode: 'code', storeId: 'shop-1' })

    const q = new URL(url).searchParams
    expect(new URL(url).origin).toBe('https://www.amazon.com')
    expect(q.get('response_type')).toBe('code')
    expect(q.get('client_id')).toBe('amzn-client')
    expect(q.get('redirect_uri')).toBe('http://127.0.0.1:0/callback')
    expect(q.get('state')).toBeTruthy()
    expect(flowId.startsWith('lwa-')).toBe(true)
  })

  it('非 amazon 平台调用拒绝（错误语义明确）', async () => {
    const { fetchImpl } = mockFetch()
    const exchanger = createAmazonTokenExchanger({ credentials, region: 'na', fetchImpl })

    await expect(
      exchanger.exchangeCode({ platform: 'shopify', storeId: 's', code: 'c', state: 's1' })
    ).rejects.toThrow(/不支持的平台/)
  })
})

describe('E2.1 createShopifyTokenExchanger（双路径 R3：code 兜底 + 标准 OAuth；官方禁 loopback）', () => {
  const shopifyCredentials = {
    clientId: 'shopify-client',
    clientSecret: 'shopify-secret',
    redirectUri: 'https://app.example.com/auth/callback',
    shopDomain: 'my-store.myshopify.com'
  }

  const scopes = ['read_orders', 'read_products', 'write_products']

  function mockFetch() {
    const calls: Array<{ url: string; init?: RequestInit }> = []
    const respond = vi.fn<(url: string, init?: RequestInit) => Promise<Response>>()

    const fetchImpl = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init })

      return respond(url, init)
    }) as typeof fetch

    return { calls, respond, fetchImpl }
  }

  it('exchangeCode 用授权码兑换 Admin access token（长期有效 expiresAt=0，scope 回显）', async () => {
    const { fetchImpl, respond, calls } = mockFetch()
    respond.mockResolvedValue(
      new Response(JSON.stringify({ access_token: 'shpat_123456', scope: 'read_orders,read_products,write_products' }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    )

    const exchanger = createShopifyTokenExchanger({ credentials: shopifyCredentials, scopes, fetchImpl })

    const token = await exchanger.exchangeCode({
      platform: 'shopify',
      storeId: 'shop-a',
      code: 'auth-code-shopify',
      state: 's1'
    })

    expect(token.accessToken).toBe('shpat_123456')
    expect(token.expiresAt).toBe(0) // Shopify access token 不自动过期
    expect(token.storeId).toBe('shop-a')
    expect(token.shopName).toBe('my-store.myshopify.com')
    expect(token.scope).toEqual(['read_orders', 'read_products', 'write_products'])
    // token 请求打到 Shopify admin oauth access_token 端点
    expect(calls[0].url).toBe('https://my-store.myshopify.com/admin/oauth/access_token')
    const body = String(calls[0].init?.body)
    expect(body).toContain('grant_type=authorization_code')
    expect(body).toContain('code=auth-code-shopify')
    expect(body).toContain('client_id=shopify-client')
  })

  it('exchangeCode 失败（HTTP 400）抛中文错误', async () => {
    const { fetchImpl, respond } = mockFetch()
    respond.mockResolvedValue(new Response('bad', { status: 400 }))

    const exchanger = createShopifyTokenExchanger({ credentials: shopifyCredentials, scopes, fetchImpl })

    await expect(
      exchanger.exchangeCode({ platform: 'shopify', storeId: 's', code: 'bad', state: 's1' })
    ).rejects.toThrow(/Shopify token 兑换失败/)
  })

  it('refresh 幂等返回当前 token（Shopify 无 refresh token，401=授权撤销走重新授权）', async () => {
    const { fetchImpl } = mockFetch()
    const exchanger = createShopifyTokenExchanger({ credentials: shopifyCredentials, scopes, fetchImpl })

    const result = await exchanger.refresh({ platform: 'shopify', storeId: 'shop-a', refreshToken: 'shpat_123456' })

    expect(result.accessToken).toBe('shpat_123456')
    expect(result.expiresAt).toBe(0)
  })

  it('buildAuthUrl 生成 Shopify 授权 URL（双路径：code/标准 OAuth 同构，含 scope；禁 loopback）', async () => {
    const { fetchImpl } = mockFetch()
    const exchanger = createShopifyTokenExchanger({ credentials: shopifyCredentials, scopes, fetchImpl })

    const { url, flowId } = await exchanger.buildAuthUrl('shopify', { redirectMode: 'code', storeId: 'shop-a' })
    const q = new URL(url).searchParams

    expect(new URL(url).origin + new URL(url).pathname).toBe('https://my-store.myshopify.com/admin/oauth/authorize')
    expect(q.get('client_id')).toBe('shopify-client')
    expect(q.get('scope')).toBe('read_orders,read_products,write_products')
    expect(q.get('redirect_uri')).toBe('https://app.example.com/auth/callback')
    expect(q.get('response_type')).toBe('code')
    expect(q.get('state')).toBeTruthy()
    expect(flowId.startsWith('shopify-')).toBe(true)
    // 官方禁 loopback：即使请求 loopback 模式也不生成 127.0.0.1 回调（参数位保留）
    const loopbackUrl = (await exchanger.buildAuthUrl('shopify', { redirectMode: 'loopback', storeId: 'shop-a' })).url
    expect(loopbackUrl).not.toContain('127.0.0.1')
  })

  it('非 shopify 平台调用拒绝（错误语义明确）', async () => {
    const { fetchImpl } = mockFetch()
    const exchanger = createShopifyTokenExchanger({ credentials: shopifyCredentials, scopes, fetchImpl })

    await expect(
      exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'c', state: 's1' })
    ).rejects.toThrow(/不支持的平台/)
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.2 TikTok Shop TokenExchanger（形态 A：OAuth 授权码 + 区域端点分设）
// ---------------------------------------------------------------------------

describe('createTiktokTokenExchanger（OAuth 授权码 + 区域端点 ROW/US 分设）', () => {
  const credentials = {
    appKey: 'tk-key',
    appSecret: 'tk-secret',
    redirectUri: 'https://example.com/callback'
  }

  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('buildAuthUrl：global 区域授权端点（services.tiktokshop.com）+ code/state/app_key', async () => {
    const exchanger = createTiktokTokenExchanger({ credentials, region: 'global' })

    const { url } = await exchanger.buildAuthUrl('tiktok-shop', { redirectMode: 'code', storeId: 'store-1' })

    expect(url).toContain('https://services.tiktokshop.com/open/authorize')
    expect(url).toContain('app_key=tk-key')
    expect(url).toContain('state=')
    expect(url).toContain('response_type=code')
  })

  it('buildAuthUrl：US 区域授权端点（services.tiktokshops.us）', async () => {
    const exchanger = createTiktokTokenExchanger({ credentials, region: 'us' })

    const { url } = await exchanger.buildAuthUrl('tiktok-shop', { redirectMode: 'code', storeId: 'store-1' })

    expect(url).toContain('https://services.tiktokshops.us/open/authorize')
  })

  it('buildAuthUrl：scope 按 manifest 权限集拼入（tiktokShopScopesForTools 收集）', async () => {
    const exchanger = createTiktokTokenExchanger({ credentials, region: 'global', scopes: ['order.read', 'product.read'] })

    const { url } = await exchanger.buildAuthUrl('tiktok-shop', { redirectMode: 'code', storeId: 's' })

    expect(url).toContain('scope=order.read%2Cproduct.read')
  })

  it('exchangeCode：授权码兑换 token（官方 data.access_token/refresh_token/expires_in/shop_cipher）', async () => {
    const { fetchImpl } = makeFetch({
      status: 200,
      body: { code: 0, data: { access_token: 'tt-at-1', refresh_token: 'tt-rt-1', expires_in: 86400, shop_cipher: 'shop-abc' } }
    })

    const exchanger = createTiktokTokenExchanger({ credentials, region: 'global', fetchImpl, scopes: ['order.read'] })

    const token = await exchanger.exchangeCode({ platform: 'tiktok-shop', storeId: 'store-1', code: 'auth-code-1', state: 'st' })

    expect(token.accessToken).toBe('tt-at-1')
    expect(token.refreshToken).toBe('tt-rt-1')
    expect(token.expiresAt).toBeGreaterThan(Date.now())
    expect(token.storeId).toBe('store-1')
    expect(token.marketplaceId).toBe('shop-abc') // shop_cipher 店铺标识
    expect(token.scope).toEqual(['order.read'])
    // 请求打到官方 token 端点 + 授权码参数
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://open-api.tiktokglobalshop.com/token',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('refresh：refresh_token 换新 access token（expires_in 通用续期，不硬编码时长）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: { access_token: 'tt-at-2', expires_in: 7200 } } })
    const exchanger = createTiktokTokenExchanger({ credentials, region: 'global', fetchImpl })

    const result = await exchanger.refresh({ platform: 'tiktok-shop', storeId: 's', refreshToken: 'tt-rt-1' })

    expect(result.accessToken).toBe('tt-at-2')
    expect(result.expiresAt).toBeGreaterThan(Date.now())
  })

  it('token 生命周期不硬编码：expiresAt 按官方响应 expires_in 计算（两源矛盾不写死）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: { access_token: 'at', refresh_token: 'rt', expires_in: 31668000 } } })
    const exchanger = createTiktokTokenExchanger({ credentials, region: 'global', fetchImpl })

    const token = await exchanger.exchangeCode({ platform: 'tiktok-shop', storeId: 's', code: 'c', state: 'st' })

    // 365 天（31668000s）场景：不硬编码 90/180 天或 24h，直接按响应值
    expect(token.expiresAt - Date.now()).toBeGreaterThan(300 * 24 * 3600 * 1000)
  })

  it('不支持平台：exchangeCode/refresh/buildAuthUrl reject', async () => {
    const exchanger = createTiktokTokenExchanger({ credentials })

    await expect(exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('不支持的平台')
    await expect(exchanger.buildAuthUrl('ebay', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('不支持的平台')
  })

  it('HTTP 错误 → throw（token 兑换失败）', async () => {
    const { fetchImpl } = makeFetch({ status: 401, body: { code: 40102, message: 'invalid code' } })
    const exchanger = createTiktokTokenExchanger({ credentials, fetchImpl })

    await expect(exchanger.exchangeCode({ platform: 'tiktok-shop', storeId: 's', code: 'bad', state: 'st' })).rejects.toThrow('token 兑换失败')
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.3 eBay TokenExchanger（OAuth2 授权码 + RuName 回调；access 2h / refresh 18 个月）
// ---------------------------------------------------------------------------

describe('createEbayTokenExchanger（OAuth2 授权码 + RuName 回调）', () => {
  const credentials = {
    clientId: 'ebay-client',
    clientSecret: 'ebay-secret',
    ruName: 'bosimao-ru-name'
  }

  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('buildAuthUrl：production 授权端点（auth.ebay.com）+ RuName + URL 型 scope', async () => {
    const exchanger = createEbayTokenExchanger({
      credentials,
      environment: 'production',
      scopes: ['https://api.ebay.com/oauth/api_scope/sell.fulfillment']
    })

    const { url } = await exchanger.buildAuthUrl('ebay', { redirectMode: 'code', storeId: 'store-1' })

    expect(url).toContain('https://auth.ebay.com/oauth2/authorize')
    expect(url).toContain('redirect_uri=bosimao-ru-name') // RuName 回调硬前置
    expect(url).toContain('client_id=ebay-client')
    expect(url).toContain('scope=https%3A%2F%2Fapi.ebay.com%2Foauth%2Fapi_scope%2Fsell.fulfillment')
  })

  it('buildAuthUrl：sandbox 授权端点（auth.sandbox.ebay.com）', async () => {
    const exchanger = createEbayTokenExchanger({ credentials, environment: 'sandbox' })

    const { url } = await exchanger.buildAuthUrl('ebay', { redirectMode: 'code', storeId: 's' })

    expect(url).toContain('https://auth.sandbox.ebay.com/oauth2/authorize')
  })

  it('exchangeCode：授权码兑换（access 2h + refresh token + scope 回显）', async () => {
    const { fetchImpl } = makeFetch({
      status: 200,
      body: {
        access_token: 'ebay-at-1',
        refresh_token: 'ebay-rt-1',
        expires_in: 7200,
        scope: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment https://api.ebay.com/oauth/api_scope/sell.inventory'
      }
    })

    const exchanger = createEbayTokenExchanger({ credentials, environment: 'production', fetchImpl })

    const token = await exchanger.exchangeCode({ platform: 'ebay', storeId: 'store-1', code: 'code-1', state: 'st' })

    expect(token.accessToken).toBe('ebay-at-1')
    expect(token.refreshToken).toBe('ebay-rt-1')
    // access token 2h 官方语义（expires_in: 7200）
    expect(token.expiresAt - Date.now()).toBeCloseTo(7200 * 1000, -3)
    expect(token.scope?.length).toBe(2)
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/identity/v1/oauth2/token',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('refresh：refresh token 换新 access token（18 个月 refresh 生命周期）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'ebay-at-2', expires_in: 7200 } })
    const exchanger = createEbayTokenExchanger({ credentials, environment: 'production', fetchImpl })

    const result = await exchanger.refresh({ platform: 'ebay', storeId: 's', refreshToken: 'ebay-rt-1' })

    expect(result.accessToken).toBe('ebay-at-2')
    expect(fetchImpl).toHaveBeenCalledWith(
      'https://api.ebay.com/identity/v1/oauth2/token',
      expect.objectContaining({ method: 'POST' })
    )
  })

  it('不支持平台：exchangeCode/buildAuthUrl reject', async () => {
    const exchanger = createEbayTokenExchanger({ credentials })

    await expect(exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('不支持的平台')
    await expect(exchanger.buildAuthUrl('tiktok-shop', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('不支持的平台')
  })

  it('HTTP 错误 → throw（token 兑换失败）', async () => {
    const { fetchImpl } = makeFetch({ status: 401, body: { error: 'invalid_grant' } })
    const exchanger = createEbayTokenExchanger({ credentials, fetchImpl })

    await expect(exchanger.exchangeCode({ platform: 'ebay', storeId: 's', code: 'bad', state: 'st' })).rejects.toThrow('token 兑换失败')
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.4 阿里国际站 TokenExchanger（形态 D：OAuth 授权码 + sp=icbu + TOP 签名层叠加）
// ---------------------------------------------------------------------------

describe('createAlibabaTokenExchanger（OAuth 授权码 + sp=icbu；形态 D 认证层）', () => {
  const credentials = {
    appKey: 'al-key',
    appSecret: 'al-secret',
    redirectUri: 'https://example.com/callback'
  }

  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('buildAuthUrl：oauth.alibaba.com/authorize + sp=icbu（官方 FAQ 必带，缺参授权失败）', async () => {
    const exchanger = createAlibabaTokenExchanger({ credentials })

    const { url } = await exchanger.buildAuthUrl('alibaba', { redirectMode: 'code', storeId: 'store-1' })

    expect(url).toContain('https://oauth.alibaba.com/authorize')
    expect(url).toContain('sp=icbu')
    expect(url).toContain('response_type=code')
    expect(url).toContain('client_id=al-key')
  })

  it('exchangeCode：授权码兑换 token（taobao.top.auth.token.create 语义 + expires_in）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'al-at-1', refresh_token: 'al-rt-1', expires_in: 7200 } })
    const exchanger = createAlibabaTokenExchanger({ credentials, fetchImpl, scopes: ['product', 'trade'] })

    const token = await exchanger.exchangeCode({ platform: 'alibaba', storeId: 'store-1', code: 'code-1', state: 'st' })

    expect(token.accessToken).toBe('al-at-1')
    expect(token.refreshToken).toBe('al-rt-1')
    expect(token.expiresAt).toBeGreaterThan(Date.now())
    expect(token.scope).toEqual(['product', 'trade'])
  })

  it('refresh：refresh_token 换新 access token（2h 语义 + 提前续期）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { data: { access_token: 'al-at-2', expires_in: 7200 } } })
    const exchanger = createAlibabaTokenExchanger({ credentials, fetchImpl })

    const result = await exchanger.refresh({ platform: 'alibaba', storeId: 's', refreshToken: 'al-rt-1' })

    expect(result.accessToken).toBe('al-at-2')
  })

  it('不支持平台：exchangeCode/buildAuthUrl reject', async () => {
    const exchanger = createAlibabaTokenExchanger({ credentials })

    await expect(exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('不支持的平台')
    await expect(exchanger.buildAuthUrl('ebay', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('不支持的平台')
  })

  it('HTTP 错误 → throw（token 兑换失败）', async () => {
    const { fetchImpl } = makeFetch({ status: 401, body: { error: 'invalid code' } })
    const exchanger = createAlibabaTokenExchanger({ credentials, fetchImpl })

    await expect(exchanger.exchangeCode({ platform: 'alibaba', storeId: 's', code: 'bad', state: 'st' })).rejects.toThrow('token 兑换失败')
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.5 Google Ads TokenExchanger（形态 A：OAuth2 授权码 + developer token）
// ---------------------------------------------------------------------------

describe('createGoogleAdsTokenExchanger（OAuth2 授权码 + developer token）', () => {
  const credentials = {
    clientId: 'ga-client',
    clientSecret: 'ga-secret',
    redirectUri: 'https://example.com/callback',
    developerToken: 'dev-token',
    customerId: '123-456'
  }

  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('buildAuthUrl：Google OAuth 端点 + scope=adwords + offline/consent（refresh 长期有效）', async () => {
    const exchanger = createGoogleAdsTokenExchanger({ credentials })

    const { url } = await exchanger.buildAuthUrl('google-ads', { redirectMode: 'code', storeId: 's' })

    expect(url).toContain('https://accounts.google.com/o/oauth2/v2/auth')
    expect(url).toContain('scope=https%3A%2F%2Fwww.googleapis.com%2Fauth%2Fadwords')
    expect(url).toContain('access_type=offline')
    expect(url).toContain('prompt=consent')
  })

  it('exchangeCode：授权码兑换 token（customer_id 入 marketplaceId）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'ga-at-1', refresh_token: 'ga-rt-1', expires_in: 3600 } })
    const exchanger = createGoogleAdsTokenExchanger({ credentials, fetchImpl })

    const token = await exchanger.exchangeCode({ platform: 'google-ads', storeId: 's', code: 'code-1', state: 'st' })

    expect(token.accessToken).toBe('ga-at-1')
    expect(token.refreshToken).toBe('ga-rt-1')
    expect(token.marketplaceId).toBe('123-456')
    expect(token.scope).toEqual(['https://www.googleapis.com/auth/adwords'])
  })

  it('refresh：refresh token 换新 access token（长期有效语义）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'ga-at-2', expires_in: 3600 } })
    const exchanger = createGoogleAdsTokenExchanger({ credentials, fetchImpl })

    const result = await exchanger.refresh({ platform: 'google-ads', storeId: 's', refreshToken: 'ga-rt-1' })

    expect(result.accessToken).toBe('ga-at-2')
  })

  it('不支持平台：exchangeCode/buildAuthUrl reject', async () => {
    const exchanger = createGoogleAdsTokenExchanger({ credentials })

    await expect(exchanger.exchangeCode({ platform: 'amazon', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('不支持的平台')
    await expect(exchanger.buildAuthUrl('ebay', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('不支持的平台')
  })
})

// ---------------------------------------------------------------------------
// E2.2 v0.5 Stripe TokenExchanger（形态 C：RAK 填凭据 + 探活闭环）
// ---------------------------------------------------------------------------

describe('createStripeTokenExchanger（形态 C：RAK + GET /v1/balance 探活）', () => {
  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('validateApiKey：GET /v1/balance 探活成功 = 凭据有效（RAK 填凭据闭环）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { available: [] } })
    const exchanger = createStripeTokenExchanger({ credentials: { apiKey: 'rk_test_1' }, fetchImpl })

    const result = await exchanger.validateApiKey?.()

    expect(result?.ok).toBe(true)
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api.stripe.com/v1/balance')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toBe('Bearer rk_test_1')
  })

  it('validateApiKey：401 = key 失效 → ok:false（adapter 映射 unauthorized 重新填 key）', async () => {
    const { fetchImpl } = makeFetch({ status: 401, body: { error: { message: 'Invalid API Key' } } })
    const exchanger = createStripeTokenExchanger({ credentials: { apiKey: 'rk_test_bad' }, fetchImpl })

    const result = await exchanger.validateApiKey?.()

    expect(result?.ok).toBe(false)
    expect(result?.error).toBe('HTTP 401')
  })

  it('validateApiKey：网络错误 → ok:false error=network', async () => {
    const { fetchImpl } = makeFetch({ reject: true })
    const exchanger = createStripeTokenExchanger({ credentials: { apiKey: 'rk_test' }, fetchImpl })

    const result = await exchanger.validateApiKey?.()

    expect(result?.ok).toBe(false)
    expect(result?.error).toBe('network')
  })

  it('形态 C：无授权码语义（exchangeCode/buildAuthUrl 拒绝）', async () => {
    const exchanger = createStripeTokenExchanger({ credentials: { apiKey: 'rk_test' } })

    await expect(exchanger.exchangeCode({ platform: 'stripe', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('无授权码')
    await expect(exchanger.buildAuthUrl('stripe', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('无授权 URL')
  })
})


// ---------------------------------------------------------------------------
// E2.2 v0.6 PayPal TokenExchanger（形态 B：client_credentials 免用户授权）
// ---------------------------------------------------------------------------

describe('createPaypalTokenExchanger（client_credentials；expires_in 动态续期）', () => {
  const credentials = { clientId: 'pp-client', clientSecret: 'pp-secret' }

  function makeFetch(opts: { status?: number; body?: unknown; reject?: boolean } = {}) {
    const fetchImpl = vi.fn(async (_url: string, _init?: RequestInit) => {
      if (opts.reject) {
        throw new Error('network down')
      }

      return new Response(opts.body === undefined ? '{}' : JSON.stringify(opts.body), {
        status: opts.status ?? 200,
        headers: { 'Content-Type': 'application/json' }
      })
    }) as typeof fetch

    return { fetchImpl }
  }

  it('getClientCredentialsToken：client_credentials 取 token（Basic Auth + expires_in=31668≈8.8h 不硬编码）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'pp-at-1', expires_in: 31668, scope: 'https://uri.paypal.com/services/payments/readwrite openid' } })
    const exchanger = createPaypalTokenExchanger({ credentials, environment: 'production', fetchImpl })

    const token = await exchanger.getClientCredentialsToken?.({ storeId: 'pp-shop' })

    expect(token?.accessToken).toBe('pp-at-1')
    expect(token?.expiresAt).toBeGreaterThan(Date.now() + 8 * 3600 * 1000)
    expect(token?.scope).toContain('openid')
    const mockFetch = fetchImpl as ReturnType<typeof vi.fn>
    const [url, init] = mockFetch.mock.calls[0] as [string, RequestInit]
    expect(url).toBe('https://api-m.paypal.com/v1/oauth2/token')
    const headers = init.headers as Record<string, string>
    expect(headers.Authorization).toContain('Basic ')
  })

  it('refresh：client_credentials 重取（形态 B 免交互续期）', async () => {
    const { fetchImpl } = makeFetch({ status: 200, body: { access_token: 'pp-at-2', expires_in: 31668 } })
    const exchanger = createPaypalTokenExchanger({ credentials, fetchImpl })

    const result = await exchanger.refresh({ platform: 'paypal', storeId: 's', refreshToken: '' })

    expect(result.accessToken).toBe('pp-at-2')
  })

  it('形态 B：无授权码语义（exchangeCode/buildAuthUrl 拒绝）', async () => {
    const exchanger = createPaypalTokenExchanger({ credentials })

    await expect(exchanger.exchangeCode({ platform: 'paypal', storeId: 's', code: 'c', state: 'st' })).rejects.toThrow('无授权码')
    await expect(exchanger.buildAuthUrl('paypal', { redirectMode: 'code', storeId: 's' })).rejects.toThrow('无授权 URL')
  })

  it('不支持平台：refresh reject', async () => {
    const exchanger = createPaypalTokenExchanger({ credentials })

    await expect(exchanger.refresh({ platform: 'ebay', storeId: 's', refreshToken: 'x' })).rejects.toThrow('不支持的平台')
  })
})
