import { afterEach, describe, expect, it } from 'vitest'

import {
  activateSkillBinding,
  ALIBABA_SCOPE_BY_TOOL,
  alibabaScopesForTools,
  AMAZON_SCOPE_BY_TOOL,
  amazonScopesForTools,
  CONNECTOR_MANIFESTS,
  connectorNamespace,
  CROSS_BORDER_SCENES,
  defaultSkillBindings,
  DINGTALK_SCOPE_BY_TOOL,
  EBAY_SCOPE_BY_TOOL,
  ebayScopesForTools,
  getActiveSkillId,
  getConnectorManifest,
  GOOGLE_ADS_SCOPE_BY_TOOL,
  googleAdsScopesForTools,
  isCrossBorderPlatform,
  isValidIconSource,
  listConnectorPlatforms,
  loadSkillBindings,
  PAYPAL_SCOPE_BY_TOOL,
  paypalScopesForTools,
  PDD_SCOPE_BY_TOOL,
  platformIconPath,
  saveSkillBindings,
  scopesForPlatformTools,
  SHOPIFY_SCOPE_BY_TOOL,
  shopifyScopesForTools,
  STRIPE_SCOPE_BY_TOOL,
  stripeScopesForTools,
  TAOBAO_SCOPE_BY_TOOL,
  TIKTOK_SHOP_SCOPE_BY_TOOL,
  tiktokShopScopesForTools,
  UPCOMING_ICON_SOURCES,
  UPCOMING_PLATFORMS,
  validateAllManifests,
  validateManifest,
  WECOM_SCOPE_BY_TOOL
} from './mcp-connector-registry'

// localStorage 在 jsdom 中可用；每用例后清空，避免污染。
function clearStorage(): void {
  localStorage.clear()
}

afterEach(() => {
  clearStorage()
})

describe('mcp-connector-registry schema', () => {
  it('首批 4 + E2.1 amazon/shopify + E2.2 tiktok-shop manifest schema 全过（任务卡 §3 契约字段）', () => {
    expect(validateAllManifests(CONNECTOR_MANIFESTS)).toBe(true)
    expect(CONNECTOR_MANIFESTS).toHaveLength(12)
  })

  it('12 平台字段齐全：platform/scene/skillId/toolsInclude/oauthType/authMode', () => {
    for (const m of CONNECTOR_MANIFESTS) {
      expect(m.platform.length).toBeGreaterThan(0)
      expect(m.scene.length).toBeGreaterThan(0)
      expect(m.skillId.length).toBeGreaterThan(0)
      expect(m.toolsInclude.length).toBeGreaterThan(0)
      expect(m.toolsInclude.every(t => t.length > 0)).toBe(true)
      expect(['pkce', 'scan', 'code']).toContain(m.oauthType)
      expect(['read', 'readwrite']).toContain(m.authMode)
    }
  })

  it('平台标识唯一（pdd/taobao/dingtalk/wecom/amazon/shopify/tiktok-shop）', () => {
    const platforms = listConnectorPlatforms()
    expect(platforms).toHaveLength(12)
    expect(new Set(platforms).size).toBe(platforms.length)
    expect(platforms).toEqual(expect.arrayContaining(['pdd', 'taobao', 'dingtalk', 'wecom', 'amazon', 'shopify', 'tiktok-shop', 'ebay', 'alibaba', 'google-ads', 'stripe', 'paypal']))
  })

  it('amazon manifest：E2.1 扩展字段齐备（icon/storeId 可选/scopeGroup/region/code 授权）', () => {
    const amazon = getConnectorManifest('amazon')
    expect(amazon).not.toBeNull()
    expect(amazon?.oauthType).toBe('code')
    expect(amazon?.authMode).toBe('readwrite')
    expect(amazon?.scopeGroup).toBe('readwrite')
    expect(amazon?.region).toBe('na')
    expect(amazon?.icon).toBe('amazon')
    expect(amazon?.toolsInclude).toEqual(
      expect.arrayContaining(['list_orders', 'get_order', 'list_fba_inventory', 'list_items', 'get_item'])
    )
  })

  it('shopify manifest：P0 工具=订单/商品/库存读 + 商品写，scopeGroup=readwrite，code 授权（R3/R4/R5）', () => {
    const shopify = getConnectorManifest('shopify')
    expect(shopify).not.toBeNull()
    expect(shopify?.oauthType).toBe('code')
    expect(shopify?.authMode).toBe('readwrite')
    expect(shopify?.scopeGroup).toBe('readwrite')
    expect(shopify?.icon).toBe('shopify')
    // R2 对齐：P0 不含买家 PII 明细工具
    expect(shopify?.toolsInclude).toEqual(
      expect.arrayContaining(['list_orders', 'get_order', 'list_products', 'get_product', 'list_inventory_levels', 'update_product'])
    )
    expect(shopify?.toolsInclude).not.toContain('get_customer')
  })

  it('R5 scope 映射表：SHOPIFY_SCOPE_BY_TOOL 逐工具映射 read_*/write_*', () => {
    expect(SHOPIFY_SCOPE_BY_TOOL.list_orders).toBe('read_orders')
    expect(SHOPIFY_SCOPE_BY_TOOL.get_order).toBe('read_orders')
    expect(SHOPIFY_SCOPE_BY_TOOL.list_products).toBe('read_products')
    expect(SHOPIFY_SCOPE_BY_TOOL.get_product).toBe('read_products')
    expect(SHOPIFY_SCOPE_BY_TOOL.list_inventory_levels).toBe('read_inventory')
    expect(SHOPIFY_SCOPE_BY_TOOL.update_product).toBe('write_products')
  })

  it('shopifyScopesForTools 按 manifest 工具收集去重 scope（read 组/readwrite 组联动）', () => {
    // read 组：只申请 read_*
    expect(shopifyScopesForTools(['list_orders', 'get_order', 'list_products'])).toEqual(['read_orders', 'read_products'])
    // readwrite 组：追加 write_*
    expect(shopifyScopesForTools(['list_products', 'update_product'])).toEqual(['read_products', 'write_products'])
    // manifest 全量（P0 6 工具 → 4 scope，去重后稳定顺序）
    const manifest = getConnectorManifest('shopify')
    expect(shopifyScopesForTools(manifest?.toolsInclude ?? [])).toEqual(['read_orders', 'read_products', 'read_inventory', 'write_products'])
  })

  // E2.3 P0-4：amazon LWA 角色按工具收窄（审计 E2-5 P0-4）
  it('amazon：AMAZON_SCOPE_BY_TOOL 按工具映射 LWA 角色（6 工具全 GET→read 组）', () => {
    expect(AMAZON_SCOPE_BY_TOOL.list_orders).toBe('orders')
    expect(AMAZON_SCOPE_BY_TOOL.get_order).toBe('orders')
    expect(AMAZON_SCOPE_BY_TOOL.list_fba_inventory).toBe('inventory')
    expect(AMAZON_SCOPE_BY_TOOL.list_items).toBe('listings')
    expect(AMAZON_SCOPE_BY_TOOL.get_item).toBe('listings')
    expect(AMAZON_SCOPE_BY_TOOL.get_offer_listings_prices).toBe('listings')
  })

  it('amazon：amazonScopesForTools 按 manifest 工具收集角色（去重、稳定顺序；6 工具全 read 组）', () => {
    const manifest = getConnectorManifest('amazon')
    const scopes = amazonScopesForTools(manifest?.toolsInclude ?? [])

    expect(scopes).toEqual(['orders', 'inventory', 'listings'])
  })

  it('amazon：SCOPE_BY_TOOL 已注册（scopesForPlatformTools 非空——此前 P0 平台反而无收窄）', () => {
    const manifest = getConnectorManifest('amazon')
    const scopes = scopesForPlatformTools('amazon', manifest?.toolsInclude ?? [])

    expect(scopes).toEqual(['orders', 'inventory', 'listings'])
  })

  // E2.3 P1-1：国内 4 平台 scope 映射（调研结论见交付说明 §scope 调研）
  it('国内 4 平台：SCOPE_BY_TOOL 映射存在（pdd 权限包说明 / taobao 权限包 / dingtalk openid / wecom snsapi_base）', () => {
    expect(PDD_SCOPE_BY_TOOL.get_reviews).toContain('pdd-review')
    expect(TAOBAO_SCOPE_BY_TOOL.list_items).toBe('item')
    expect(TAOBAO_SCOPE_BY_TOOL.list_orders).toBe('trade')
    expect(DINGTALK_SCOPE_BY_TOOL.send_message).toBe('openid')
    expect(WECOM_SCOPE_BY_TOOL.send_customer_message).toBe('snsapi_base')
  })

  it('国内 4 平台：scopesForPlatformTools 按 manifest 工具收集非空（此前返回空数组）', () => {
    for (const platform of ['pdd', 'taobao', 'dingtalk', 'wecom']) {
      const manifest = getConnectorManifest(platform)
      const scopes = scopesForPlatformTools(platform, manifest?.toolsInclude ?? [])

      expect(scopes.length, `${platform} scope 映射应存在`).toBeGreaterThan(0)
    }

    // 语义核对：taobao 4 工具 → item+item+item+trade = [item, trade]；dingtalk → [openid]；wecom → [snsapi_base]
    expect(scopesForPlatformTools('taobao', getConnectorManifest('taobao')?.toolsInclude ?? [])).toEqual(['item', 'trade'])
    expect(scopesForPlatformTools('dingtalk', getConnectorManifest('dingtalk')?.toolsInclude ?? [])).toEqual(['openid'])
    expect(scopesForPlatformTools('wecom', getConnectorManifest('wecom')?.toolsInclude ?? [])).toEqual(['snsapi_base'])
  })

  it('validateManifest 接受 E2.1 可选扩展字段（向后兼容）', () => {
    expect(
      validateManifest({
        platform: 'amazon',
        scene: '店铺订单与库存',
        skillId: 'shop-ops',
        toolsInclude: ['list_orders'],
        oauthType: 'code',
        authMode: 'readwrite',
        icon: 'amazon',
        scopeGroup: 'readwrite',
        region: 'na'
      })
    ).toBe(true)
    // 无扩展字段的旧 manifest 仍合法
    expect(
      validateManifest({ platform: 'x', scene: 's', skillId: 'k', toolsInclude: ['t'], oauthType: 'pkce', authMode: 'read' })
    ).toBe(true)
  })

  it('validateManifest 拒绝非法 schema', () => {
    expect(validateManifest(null)).toBe(false)
    expect(validateManifest({})).toBe(false)
    expect(validateManifest({ platform: 'x', scene: 's', skillId: 'k', toolsInclude: [], oauthType: 'pkce', authMode: 'read' })).toBe(false)
    expect(validateManifest({ platform: 'x', scene: 's', skillId: 'k', toolsInclude: ['t'], oauthType: 'weird', authMode: 'read' })).toBe(false)
    expect(validateManifest({ platform: 'x', scene: 's', skillId: 'k', toolsInclude: ['t'], oauthType: 'pkce', authMode: 'write-only' })).toBe(false)
  })

  it('getConnectorManifest 按平台取回且未知平台返回 null', () => {
    expect(getConnectorManifest('pdd')?.scene).toBe('评价分析')
    expect(getConnectorManifest('not-a-platform')).toBeNull()
  })

  it('isCrossBorderPlatform 判定跨境平台（amazon/shopify）', () => {
    expect(isCrossBorderPlatform('amazon')).toBe(true)
    expect(isCrossBorderPlatform('shopify')).toBe(true)
    expect(isCrossBorderPlatform('pdd')).toBe(false)
    expect(isCrossBorderPlatform('taobao')).toBe(false)
  })

  it('v0.5 图标点亮：6 平台 manifest 均有 icon 字段（SVG 路径可解析）', () => {
    for (const platform of ['pdd', 'taobao', 'dingtalk', 'wecom', 'amazon', 'shopify']) {
      const manifest = getConnectorManifest(platform)
      expect(manifest?.icon, `${platform} icon 字段`).toBe(platform)
      expect(platformIconPath(manifest?.icon ?? '')).toBe(`/assets/connectors/${platform}.svg`)
    }
  })

  it('E2.2 v0.1 iconSource：6 平台 manifest 全部有 iconSource 且结构合法（任务卡 §3.1）', () => {
    expect(CONNECTOR_MANIFESTS.length).toBeGreaterThanOrEqual(6)

    for (const m of CONNECTOR_MANIFESTS) {
      expect(m.iconSource, `${m.platform} iconSource 必填`).toBeDefined()
      expect(isValidIconSource(m.iconSource), `${m.platform} iconSource 结构合法`).toBe(true)
    }
  })

  it('E2.2 v0.1 iconSource：Simple Icons 覆盖平台（shopify/taobao）标注 simple-icons + 双轨许可', () => {
    const shopify = getConnectorManifest('shopify')
    expect(shopify?.iconSource).toEqual({
      source: 'simple-icons',
      name: 'SiShopify',
      version: '13.11.1',
      license: 'CC0-1.0',
      ref: '@icons-pack/react-simple-icons@13.11.1'
    })

    const taobao = getConnectorManifest('taobao')
    expect(taobao?.iconSource?.source).toBe('simple-icons')
    expect(taobao?.iconSource?.name).toBe('SiTaobao')
    expect(taobao?.iconSource?.license).toBe('CC0-1.0')
  })

  it('E2.2 v0.1 iconSource：未覆盖平台（amazon/pdd）monogram 受控降级 + 原因可审计；钉钉/企微 official 官方资源', () => {
    const amazon = getConnectorManifest('amazon')
    expect(amazon?.iconSource?.source).toBe('monogram')
    expect((amazon?.iconSource as { reason?: string }).reason?.length ?? 0).toBeGreaterThan(0)

    const pdd = getConnectorManifest('pdd')
    expect(pdd?.iconSource?.source).toBe('monogram')
    expect((pdd?.iconSource as { reason?: string }).reason?.length ?? 0).toBeGreaterThan(0)

    const dingtalk = getConnectorManifest('dingtalk')
    expect(dingtalk?.iconSource?.source).toBe('official')
    expect(dingtalk?.iconSource?.ref).toMatch(/^https:\/\//)
    expect(dingtalk?.iconSource?.license.length).toBeGreaterThan(0)
    // E2.3（P0-3）：manifest 矛盾修正锁定——authMode 与写工具一致（send_message 为真实能力）
    expect(dingtalk?.authMode).toBe('readwrite')

    const wecom = getConnectorManifest('wecom')
    expect(wecom?.iconSource?.source).toBe('official')
    expect(wecom?.iconSource?.ref).toMatch(/^https:\/\//)
    expect(wecom?.iconSource?.license.length).toBeGreaterThan(0)
    // E2.3（P0-3）：同上（send_customer_message 为真实能力）
    expect(wecom?.authMode).toBe('readwrite')
  })

  it('E2.2 v0.1 iconSource：UPCOMING 灰占位图标源（P1 平台 Simple Icons 组件 + shippo monogram 降级）', () => {
    // v0.2：tiktok-shop 已转正移入 manifest，其图标源在 manifest.iconSource（SiTiktok）
    expect(UPCOMING_ICON_SOURCES['tiktok-shop']).toBeUndefined()
    expect(UPCOMING_ICON_SOURCES.ebay).toBeUndefined()
    expect(UPCOMING_ICON_SOURCES['google-ads']).toBeUndefined()
    expect(UPCOMING_ICON_SOURCES.stripe).toBeUndefined()
    expect(UPCOMING_ICON_SOURCES.paypal).toBeUndefined()
    // 调研修正（46f2cb2）：SiShippo 全包不存在 → monogram 受控降级
    expect(UPCOMING_ICON_SOURCES.shippo?.source).toBe('monogram')
    expect((UPCOMING_ICON_SOURCES.shippo as { reason?: string }).reason?.length ?? 0).toBeGreaterThan(0)
  })

  it('E2.2 v0.1 isValidIconSource：三分支合法/非法判定', () => {
    // simple-icons 合法
    expect(isValidIconSource({ source: 'simple-icons', name: 'SiShopify', version: '13.11.1', license: 'CC0-1.0', ref: '@icons-pack/react-simple-icons@13.11.1' })).toBe(true)
    // 组件名非 Si* 前缀 → 非法
    expect(isValidIconSource({ source: 'simple-icons', name: 'Shopify', version: '13.11.1', license: 'CC0-1.0', ref: 'x' })).toBe(false)
    // 非 CC0 许可 → 非法
    expect(isValidIconSource({ source: 'simple-icons', name: 'SiShopify', version: '13.11.1', license: 'MIT', ref: 'x' })).toBe(false)
    // official 合法（url 可选）
    expect(isValidIconSource({ source: 'official', name: 'dingtalk-official', license: 'dingtalk-brand-assets', ref: 'https://open.dingtalk.com/document/design' })).toBe(true)
    // official url 非字符串 → 非法
    expect(isValidIconSource({ source: 'official', name: 'x', license: 'y', ref: 'https://x', url: 42 })).toBe(false)
    // monogram 合法（含 reason）
    expect(isValidIconSource({ source: 'monogram', name: 'A', license: 'amazon-brand-guideline', ref: 'https://x', reason: '官方资源不可得' })).toBe(true)
    // monogram 缺 reason → 非法
    expect(isValidIconSource({ source: 'monogram', name: 'A', license: 'x', ref: 'https://x' })).toBe(false)
    // 未知 source → 非法
    expect(isValidIconSource({ source: 'bogus', name: 'x', license: 'x', ref: 'x' })).toBe(false)
  })

  it('v0.5 场景包：跨境平台声明 5 场景（amazon/shopify/tiktok-shop），国内平台不声明', () => {
    expect(getConnectorManifest('amazon')?.scenes).toEqual([...CROSS_BORDER_SCENES])
    expect(getConnectorManifest('shopify')?.scenes).toEqual([...CROSS_BORDER_SCENES])
    expect(getConnectorManifest('tiktok-shop')?.scenes).toEqual([...CROSS_BORDER_SCENES])
    expect(getConnectorManifest('pdd')?.scenes).toBeUndefined()
    expect(getConnectorManifest('taobao')?.scenes).toBeUndefined()
    expect(CROSS_BORDER_SCENES).toEqual(['selection', 'listing', 'service', 'orders', 'profit'])
  })

  it('v0.5 未接平台灰占位：UPCOMING_PLATFORMS 剩 5 平台（E2.2 v0.2 tiktok-shop 转正移入）', () => {
    expect([...UPCOMING_PLATFORMS]).toEqual(['shippo'])
  })

  it('E2.2 v0.2 tiktok-shop manifest：code 授权 + readwrite + region=global + 5 场景 + SiTiktok 图标', () => {
    const tiktok = getConnectorManifest('tiktok-shop')
    expect(tiktok).not.toBeNull()
    expect(tiktok?.oauthType).toBe('code')
    expect(tiktok?.authMode).toBe('readwrite')
    expect(tiktok?.scopeGroup).toBe('readwrite')
    expect(tiktok?.region).toBe('global')
    expect(tiktok?.toolsInclude).toEqual(
      expect.arrayContaining(['list_orders', 'get_order', 'list_products', 'update_product', 'list_logistics', 'update_logistics'])
    )
    expect(tiktok?.iconSource?.source).toBe('simple-icons')
    expect(tiktok?.iconSource?.name).toBe('SiTiktok')
  })

  it('E2.2 v0.2 TikTok Shop scope 映射：逐工具 read/write 权限集（最小化）', () => {
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.list_orders).toBe('order.read')
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.get_order).toBe('order.read')
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.list_products).toBe('product.read')
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.update_product).toBe('product.write')
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.list_logistics).toBe('logistics.read')
    expect(TIKTOK_SHOP_SCOPE_BY_TOOL.update_logistics).toBe('logistics.write')
  })

  it('E2.2 v0.2 tiktokShopScopesForTools：read 组只申请读权限集，readwrite 组追加写（最小化）', () => {
    // read 组（只读工具）：无 write 权限集
    expect(tiktokShopScopesForTools(['list_orders', 'get_order', 'list_products', 'list_logistics'])).toEqual([
      'order.read',
      'product.read',
      'logistics.read'
    ])
    // readwrite 组：追加 write 权限集
    expect(tiktokShopScopesForTools(['list_products', 'update_product'])).toEqual(['product.read', 'product.write'])
    // manifest 全量：6 工具 → 6 权限集去重后稳定顺序
    const manifest = getConnectorManifest('tiktok-shop')
    expect(tiktokShopScopesForTools(manifest?.toolsInclude ?? [])).toEqual([
      'order.read',
      'product.read',
      'product.write',
      'logistics.read',
      'logistics.write'
    ])
  })

  it('E2.2 v0.2 scopesForPlatformTools：统一工具↔scope 表（shopify/tiktok-shop/ebay；未注册平台空）', () => {
    expect(scopesForPlatformTools('shopify', ['list_orders'])).toEqual(['read_orders'])
    expect(scopesForPlatformTools('tiktok-shop', ['list_orders'])).toEqual(['order.read'])
    expect(scopesForPlatformTools('ebay', ['list_orders'])).toEqual(['https://api.ebay.com/oauth/api_scope/sell.fulfillment'])
    expect(scopesForPlatformTools('alibaba', ['list_products'])).toEqual(['product'])
    expect(scopesForPlatformTools('google-ads', ['search_reports'])).toEqual(['https://www.googleapis.com/auth/adwords'])
    expect(scopesForPlatformTools('stripe', ['get_balance'])).toEqual(['balance.read'])
    expect(scopesForPlatformTools('paypal', ['list_orders'])).toEqual(['https://uri.paypal.com/services/payments/readwrite'])
  })

  it('E2.2 v0.5 google-ads manifest：P1 只读组（authMode=read）+ 单 scope adwords + SiGoogleads', () => {
    const ga = getConnectorManifest('google-ads')
    expect(ga).not.toBeNull()
    expect(ga?.authMode).toBe('read') // D4：P1 只读
    expect(ga?.scopeGroup).toBe('read')
    expect(ga?.toolsInclude).toEqual(expect.arrayContaining(['search_reports', 'list_campaigns', 'get_campaign_performance']))
    expect(ga?.iconSource?.source).toBe('simple-icons')
    expect(ga?.iconSource?.name).toBe('SiGoogleads')
  })

  it('E2.2 v0.5 Google Ads scope 映射：全部工具单 scope adwords（只读由工具层限制，G4/G5）', () => {
    expect(GOOGLE_ADS_SCOPE_BY_TOOL.search_reports).toBe('https://www.googleapis.com/auth/adwords')
    expect(GOOGLE_ADS_SCOPE_BY_TOOL.list_campaigns).toBe('https://www.googleapis.com/auth/adwords')
    expect(GOOGLE_ADS_SCOPE_BY_TOOL.get_campaign_performance).toBe('https://www.googleapis.com/auth/adwords')
    expect(googleAdsScopesForTools(['search_reports', 'list_campaigns'])).toEqual(['https://www.googleapis.com/auth/adwords'])
  })

  it('E2.2 v0.5 stripe manifest：readwrite + RAK 权限映射 + SiStripe', () => {
    const stripe = getConnectorManifest('stripe')
    expect(stripe).not.toBeNull()
    expect(stripe?.authMode).toBe('readwrite')
    expect(stripe?.toolsInclude).toEqual(expect.arrayContaining(['get_balance', 'list_charges', 'get_charge', 'list_refunds', 'list_disputes']))
    expect(stripe?.iconSource?.source).toBe('simple-icons')
    expect(stripe?.iconSource?.name).toBe('SiStripe')
  })

  it('E2.2 v0.5 Stripe RAK 权限映射：按资源 read（最小集，禁裸 sk_）', () => {
    expect(STRIPE_SCOPE_BY_TOOL.get_balance).toBe('balance.read')
    expect(STRIPE_SCOPE_BY_TOOL.list_charges).toBe('charges.read')
    expect(STRIPE_SCOPE_BY_TOOL.get_charge).toBe('charges.read')
    expect(STRIPE_SCOPE_BY_TOOL.list_refunds).toBe('refunds.read')
    expect(STRIPE_SCOPE_BY_TOOL.list_disputes).toBe('disputes.read')
    expect(stripeScopesForTools(['get_balance', 'list_charges', 'list_refunds', 'list_disputes'])).toEqual([
      'balance.read',
      'charges.read',
      'refunds.read',
      'disputes.read'
    ])
  })

  it('E2.2 v0.6 paypal manifest：code 授权 + readwrite + 3 场景 + SiPaypal', () => {
    const paypal = getConnectorManifest('paypal')
    expect(paypal).not.toBeNull()
    expect(paypal?.oauthType).toBe('code')
    expect(paypal?.authMode).toBe('readwrite')
    expect(paypal?.scopeGroup).toBe('readwrite')
    expect(paypal?.region).toBe('production')
    expect(paypal?.toolsInclude).toEqual(expect.arrayContaining(['list_orders', 'get_order', 'capture_order', 'refund_payment', 'list_disputes']))
    expect(paypal?.scenes).toEqual(['orders', 'profit', 'service'])
    expect(paypal?.iconSource?.source).toBe('simple-icons')
    expect(paypal?.iconSource?.name).toBe('SiPaypal')
  })

  it('E2.2 v0.6 PayPal 能力映射：payments 系（readwrite/realtimepayment/refund）+ disputes', () => {
    expect(PAYPAL_SCOPE_BY_TOOL.list_orders).toBe('https://uri.paypal.com/services/payments/readwrite')
    expect(PAYPAL_SCOPE_BY_TOOL.get_order).toBe('https://uri.paypal.com/services/payments/readwrite')
    expect(PAYPAL_SCOPE_BY_TOOL.capture_order).toBe('https://uri.paypal.com/services/payments/realtimepayment')
    expect(PAYPAL_SCOPE_BY_TOOL.refund_payment).toBe('https://uri.paypal.com/services/payments/refund')
    expect(PAYPAL_SCOPE_BY_TOOL.list_disputes).toBe('https://uri.paypal.com/services/customer-disputes/read')
    expect(paypalScopesForTools(['list_orders', 'capture_order', 'refund_payment', 'list_disputes'])).toEqual([
      'https://uri.paypal.com/services/payments/readwrite',
      'https://uri.paypal.com/services/payments/realtimepayment',
      'https://uri.paypal.com/services/payments/refund',
      'https://uri.paypal.com/services/customer-disputes/read'
    ])
  })

  it('E2.2 v0.4 alibaba manifest：code 授权 + readwrite + 权限包映射 + SiAlibabadotcom 图标', () => {
    const alibaba = getConnectorManifest('alibaba')
    expect(alibaba).not.toBeNull()
    expect(alibaba?.oauthType).toBe('code')
    expect(alibaba?.authMode).toBe('readwrite')
    expect(alibaba?.scopeGroup).toBe('readwrite')
    expect(alibaba?.region).toBe('global')
    expect(alibaba?.toolsInclude).toEqual(
      expect.arrayContaining(['list_products', 'get_product', 'list_orders', 'get_order', 'list_inquiries', 'reply_inquiry'])
    )
    expect(alibaba?.iconSource?.source).toBe('simple-icons')
    expect(alibaba?.iconSource?.name).toBe('SiAlibabadotcom')
  })

  it('E2.2 v0.4 阿里国际站权限包映射：工具→权限包（product/trade/inquiry，最小化）', () => {
    expect(ALIBABA_SCOPE_BY_TOOL.list_products).toBe('product')
    expect(ALIBABA_SCOPE_BY_TOOL.get_product).toBe('product')
    expect(ALIBABA_SCOPE_BY_TOOL.list_orders).toBe('trade')
    expect(ALIBABA_SCOPE_BY_TOOL.get_order).toBe('trade')
    expect(ALIBABA_SCOPE_BY_TOOL.list_inquiries).toBe('inquiry')
    expect(ALIBABA_SCOPE_BY_TOOL.reply_inquiry).toBe('inquiry')
  })

  it('E2.2 v0.4 alibabaScopesForTools：权限包去重稳定顺序', () => {
    expect(alibabaScopesForTools(['list_products', 'get_product'])).toEqual(['product'])
    expect(alibabaScopesForTools(['list_products', 'list_orders', 'list_inquiries'])).toEqual(['product', 'trade', 'inquiry'])
    const manifest = getConnectorManifest('alibaba')
    expect(alibabaScopesForTools(manifest?.toolsInclude ?? [])).toEqual(['product', 'trade', 'inquiry'])
  })

  it('E2.2 v0.3 ebay manifest：code 授权 + readwrite + URL 型 scope + SiEbay 图标', () => {
    const ebay = getConnectorManifest('ebay')
    expect(ebay).not.toBeNull()
    expect(ebay?.oauthType).toBe('code')
    expect(ebay?.authMode).toBe('readwrite')
    expect(ebay?.scopeGroup).toBe('readwrite')
    expect(ebay?.toolsInclude).toEqual(
      expect.arrayContaining(['list_orders', 'get_order', 'list_items', 'get_item', 'update_item', 'list_fulfillments'])
    )
    expect(ebay?.iconSource?.source).toBe('simple-icons')
    expect(ebay?.iconSource?.name).toBe('SiEbay')
  })

  it('E2.2 v0.3 eBay URL 型 scope 映射：逐工具最小化（sell.fulfillment/sell.inventory）', () => {
    expect(EBAY_SCOPE_BY_TOOL.list_orders).toBe('https://api.ebay.com/oauth/api_scope/sell.fulfillment')
    expect(EBAY_SCOPE_BY_TOOL.get_order).toBe('https://api.ebay.com/oauth/api_scope/sell.fulfillment')
    expect(EBAY_SCOPE_BY_TOOL.list_items).toBe('https://api.ebay.com/oauth/api_scope/sell.inventory')
    expect(EBAY_SCOPE_BY_TOOL.get_item).toBe('https://api.ebay.com/oauth/api_scope/sell.inventory')
    expect(EBAY_SCOPE_BY_TOOL.update_item).toBe('https://api.ebay.com/oauth/api_scope/sell.inventory')
    expect(EBAY_SCOPE_BY_TOOL.list_fulfillments).toBe('https://api.ebay.com/oauth/api_scope/sell.fulfillment')
  })

  it('E2.2 v0.3 ebayScopesForTools：URL 型 scope 去重稳定顺序（read 组只读）', () => {
    expect(ebayScopesForTools(['list_orders', 'get_order', 'list_fulfillments'])).toEqual([
      'https://api.ebay.com/oauth/api_scope/sell.fulfillment'
    ])
    expect(ebayScopesForTools(['list_items', 'update_item'])).toEqual([
      'https://api.ebay.com/oauth/api_scope/sell.inventory'
    ])
    const manifest = getConnectorManifest('ebay')
    expect(ebayScopesForTools(manifest?.toolsInclude ?? [])).toEqual([
      'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
      'https://api.ebay.com/oauth/api_scope/sell.inventory'
    ])
  })

  it('validateManifest 校验 scenes（合法 5 场景通过；非法场景拒绝）', () => {
    expect(
      validateManifest({
        platform: 'amazon',
        scene: 's',
        skillId: 'k',
        toolsInclude: ['list_orders'],
        oauthType: 'code',
        authMode: 'readwrite',
        scenes: ['selection', 'orders']
      })
    ).toBe(true)
    expect(
      validateManifest({
        platform: 'amazon',
        scene: 's',
        skillId: 'k',
        toolsInclude: ['list_orders'],
        oauthType: 'code',
        authMode: 'readwrite',
        scenes: ['bogus-scene']
      })
    ).toBe(false)
  })

  it('connectorNamespace：R4 店铺维度 namespace（单店铺兼容 connector.<platform>）', () => {
    expect(connectorNamespace('amazon')).toBe('connector.amazon')
    expect(connectorNamespace('amazon', 'shop-123')).toBe('connector.amazon.shop-123')
    expect(connectorNamespace('pdd')).toBe('connector.pdd')
  })
})

describe('mcp-connector-registry default skill binding (方案 C 声明式绑定)', () => {
  it('默认 skill 绑定 ≥1 且持久化（任务卡 B 验收）', () => {
    const bindings = defaultSkillBindings()
    expect(bindings.length).toBeGreaterThanOrEqual(1)
    expect(bindings).toHaveLength(CONNECTOR_MANIFESTS.length)

    // 持久化到 localStorage 后读取不丢失
    saveSkillBindings(bindings)
    const reloaded = loadSkillBindings()
    expect(reloaded).toHaveLength(bindings.length)
    expect(reloaded.every((b, i) => b.namespace === bindings[i].namespace && b.skillId === bindings[i].skillId)).toBe(true)
  })

  it('每个平台都有命名空间 connector.<platform> 的默认绑定', () => {
    const bindings = defaultSkillBindings()
    const namespaces = new Set(bindings.map(b => b.namespace))

    for (const p of listConnectorPlatforms()) {
      expect(namespaces.has(`connector.${p}`)).toBe(true)
    }
  })

  it('授权后激活绑定（activateSkillBinding），未激活返回 null', () => {
    expect(getActiveSkillId('pdd')).toBeNull()

    const next = activateSkillBinding('pdd')
    const pdd = next.find(b => b.namespace === 'connector.pdd')
    expect(pdd?.activated).toBe(true)
    expect(getActiveSkillId('pdd')).toBe('review-analysis')

    // 其他平台不受影响
    expect(getActiveSkillId('taobao')).toBeNull()
  })

  it('loadSkillBindings 无存储时返回默认集（保证默认绑定持续存在）', () => {
    clearStorage()
    const bindings = loadSkillBindings()
    expect(bindings.length).toBeGreaterThanOrEqual(1)
    expect(bindings.every(b => b.skillId.length > 0)).toBe(true)
  })
})
