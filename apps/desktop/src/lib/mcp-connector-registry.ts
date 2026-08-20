/**
 * mcp-connector-registry.ts
 *
 * 场景连接器注册表（方案 A：manifest JSON + 声明式 skill 绑定）。
 *
 * 契约（任务卡 T02-E2 §3）：schema = `{ platform, scene, skillId, toolsInclude[],
 * oauthType, authMode: 'read'|'readwrite' }`。首批 4 平台（拼多多/淘宝/钉钉/企微），
 * skill 静态绑定先行（E3 边界），授权后经 registry 单点激活（方案 C，禁散落）。
 *
 * 本模块为纯数据 + 校验 + 绑定持久化，不依赖 electron/gateway，vitest 可直测。
 * 绑定持久化走 localStorage（非敏感数据；token 等敏感数据走 secrets 桥，不在此处）。
 */

export type ConnectorAuthMode = 'read' | 'readwrite'

export type ConnectorOAuthType = 'pkce' | 'scan' | 'code'

/**
 * E2.2 图标来源（任务卡 §3.1 契约：v1.3 决策 Simple Icons 官方库优先，禁自创首字母）。
 * - simple-icons：官方品牌库（@icons-pack/react-simple-icons，双轨许可：wrapper MIT + 图标数据 CC0 1.0）
 * - official：Simple Icons 未覆盖平台（钉钉/企微）→ 平台官方品牌资源
 * - monogram：官方资源亦不可得（amazon/pdd/shippo）→ 受控降级（带原因，仓库既有先例）
 */
export type ConnectorIconSource =
  | {
      source: 'simple-icons'
      /** Simple Icons 组件名（PascalCase，如 SiShopify；实测确认，禁子路径导入） */
      name: string
      /** 包版本（pin 铁律：=13.11.1） */
      version: string
      /** 图标数据许可证 = CC0-1.0（wrapper 代码 MIT，双轨标注） */
      license: 'CC0-1.0'
      /** 溯源：包名@版本 */
      ref: string
    }
  | {
      source: 'official'
      /** 官方资源标识（如 dingtalk-official / wecom-official） */
      name: string
      /** 官方品牌条款（如 dingtalk-brand-assets / wecom-open-platform-assets） */
      license: string
      /** 官方品牌页 URL（溯源可查） */
      ref: string
      /** 官方品牌资源 URL（可选：未拿到静态资源时仅 ref 溯源） */
      url?: string
    }
  | {
      source: 'monogram'
      /** 受控降级字母（如 A/P/S；非自创图标方案，是官方库/资源缺失时的兜底） */
      name: string
      /** 官方品牌条款/使用政策 */
      license: string
      /** 官方品牌政策页或溯源 URL */
      ref: string
      /** 降级原因（可审计：官方资源不可得/库内无此品牌） */
      reason: string
    }

/** E2.1 跨境平台（P0 = amazon/shopify；P1 扩展 tiktok/ebay 等）。 */
export type CrossBorderPlatform = 'amazon' | 'shopify'

/**
 * Simple Icons 图标源构造（双轨许可标注：wrapper 包 MIT + 图标数据 CC0-1.0）。
 * 组件名实测确认（@icons-pack/react-simple-icons@13.11.1，pin 铁律禁 latest）。
 */
export function SIMPLE_ICON_SOURCE(component: string): ConnectorIconSource {
  return {
    source: 'simple-icons',
    name: component,
    version: '13.11.1',
    license: 'CC0-1.0',
    ref: '@icons-pack/react-simple-icons@13.11.1'
  }
}

/** 未接平台灰占位图标源（E2.2：PlatformIcon 组件渲染，Simple Icons 或 monogram 受控降级）。 */
export const UPCOMING_ICON_SOURCES: Record<string, ConnectorIconSource> = {
  // 调研修正（46f2cb2）：SiShippo 全包不存在 → shippo 移入未覆盖组 → monogram 受控降级
  shippo: {
    source: 'monogram',
    name: 'S',
    license: 'shippo-brand-policy',
    ref: 'https://www.goshippo.com',
    reason: 'Simple Icons 全包 0 命中 SiShippo（调研全量扫描修正 B 方案误判）→ monogram 受控降级，P2 期再定'
  }
}

/** 任意平台取图标源（manifest 优先，未接平台查 UPCOMING 表；兜底 monogram）。 */
export function iconSourceFor(platform: string): ConnectorIconSource | null {
  const manifest = CONNECTOR_MANIFESTS.find(m => m.platform === platform)

  return manifest?.iconSource ?? UPCOMING_ICON_SOURCES[platform] ?? null
}

export interface ConnectorManifest {
  /** 平台标识（唯一）：pdd / taobao / dingtalk / wecom / amazon / shopify */
  platform: string
  /** 场景名（业务叙事，非术语） */
  scene: string
  /** 默认绑定 skill 标识（声明式绑定，授权后激活） */
  skillId: string
  /** 工具白名单（toolsInclude） */
  toolsInclude: string[]
  /** 授权方式：pkce=loopback 授权；scan=扫码；code=粘贴授权码兜底（E2.1 跨境主路径） */
  oauthType: ConnectorOAuthType
  /** 权限分级：read 只查 / readwrite 可改 */
  authMode: ConnectorAuthMode
  // ── E2.1 新增（向后兼容：均为可选字段，v0.2 方案 §3.1）──────────────
  /** 图标路径（assets/connectors/<platform>.svg；接入点亮/未接灰占位） */
  icon?: string
  /** 店铺维度标识（R4：多店铺时 connector.<platform>.<storeId> 形成唯一 namespace） */
  storeId?: string
  /** scope 分组（R5：read 组只申请 read_* scope；readwrite 组追加 write_*） */
  scopeGroup?: ConnectorAuthMode
  /** 平台级区域配置（Amazon region：na/eu/fe 等） */
  region?: string
  /** 场景包声明（v0.5：跨境 5 场景 key，见 CROSS_BORDER_SCENES；可点入口，深度归 E2.2/E3） */
  scenes?: CrossBorderScene[]
  // ── E2.2 新增（任务卡 §3.1 契约：图标溯源 + 许可证标注，机器可断言）────────
  /** 图标来源（simple-icons 官方库 / 平台官方资源 / monogram 受控降级）；渲染唯一依据 */
  iconSource?: ConnectorIconSource
}

/** 是否为跨境平台（E2.1 定义，供 adapter/授权路由分发）。 */
export function isCrossBorderPlatform(platform: string): platform is CrossBorderPlatform {
  return platform === 'amazon' || platform === 'shopify'
}

/**
 * R4 storeId namespace 辅助：连接器 token/绑定命名空间。
 * 单店铺（无 storeId）= connector.<platform>；多店铺 = connector.<platform>.<storeId>。
 */
export function connectorNamespace(platform: string, storeId?: string): string {
  return storeId ? `connector.${platform}.${storeId}` : `connector.${platform}`
}

export interface SkillBinding {
  /** 连接器命名空间：connector.<platform> */
  namespace: string
  /** 绑定的 skill 标识 */
  skillId: string
  /** 是否已激活（授权后置 true） */
  activated: boolean
}

const BINDINGS_STORAGE_KEY = 'bosimao:connector:skill-bindings'

// ---------------------------------------------------------------------------
// 首批 4 平台 manifest（任务卡裁决值，不得擅改）
// ---------------------------------------------------------------------------
export const CONNECTOR_MANIFESTS: ConnectorManifest[] = [
  {
    platform: 'pdd',
    scene: '评价分析',
    skillId: 'review-analysis',
    toolsInclude: ['get_reviews', 'reply_review', 'list_review_metrics'],
    oauthType: 'pkce',
    authMode: 'readwrite',
    icon: 'pdd',
    // E2.2：拼多多 Simple Icons 从未收录 + 官方开放平台无品牌资源页 → monogram 受控降级
    iconSource: {
      source: 'monogram',
      name: 'P',
      license: 'pinduoduo-brand-policy',
      ref: 'https://open.pinduoduo.com',
      reason: 'Simple Icons 未收录（pinduoduo/pdd 全包 grep 0），官方开放平台无品牌资源页 → monogram 受控降级'
    }
  },
  {
    platform: 'taobao',
    scene: '商品与订单',
    skillId: 'shop-ops',
    toolsInclude: ['list_items', 'get_item', 'list_orders', 'update_item'],
    oauthType: 'pkce',
    authMode: 'readwrite',
    icon: 'taobao',
    iconSource: SIMPLE_ICON_SOURCE('SiTaobao')
  },
  {
    platform: 'dingtalk',
    scene: '办公消息',
    skillId: 'message-handler',
    toolsInclude: ['send_message', 'read_message', 'list_conversations'],
    oauthType: 'scan',
    // E2.3（P0-3）修正：authMode 原 'read' 与 toolsInclude 含写工具 send_message 矛盾——
    // 按真实能力定 authMode='readwrite'（办公消息发送为核心能力，审计 E2-5 P0-3 方案一）
    authMode: 'readwrite',
    icon: 'dingtalk',
    // E2.2：钉钉 Simple Icons 从未收录 → 官方品牌素材（open.dingtalk.com/document/design Logo 可得，
    // 连接器指代性展示 + 明示；产品规范 2.5 禁应用头像用钉钉标识，此处为连接器卡片指代性使用）
    iconSource: {
      source: 'official',
      name: 'dingtalk-official',
      license: 'dingtalk-brand-assets',
      ref: 'https://open.dingtalk.com/document/design',
      url: 'https://img.alicdn.com/imgextra/i4/O1CN01RtfAks1Xa6qJFAekm_!!6000000002939-2-tps-128-128.png'
    }
  },
  {
    platform: 'wecom',
    scene: '客户运营',
    skillId: 'customer-ops',
    toolsInclude: ['list_customers', 'get_customer', 'send_customer_message'],
    oauthType: 'scan',
    // E2.3（P0-3）修正：authMode 原 'read' 与 toolsInclude 含写工具 send_customer_message 矛盾——
    // 按真实能力定 authMode='readwrite'（客户消息发送为核心能力，审计 E2-5 P0-3 方案一）
    authMode: 'readwrite',
    icon: 'wecom',
    // E2.2：企微 Simple Icons 从未收录 → 官方设计资源（open.work.weixin.qq.com 设计资源栏目，
    // 连接器指代性展示 + 明示）
    iconSource: {
      source: 'official',
      name: 'wecom-official',
      license: 'wecom-open-platform-assets',
      ref: 'https://open.work.weixin.qq.com',
      url: 'https://wwcdn.weixin.qq.com/node/wework/images/helpcenter_wecomlogo_zh_2x.0d97f2a95e.png'
    }
  },
  {
    // E2.1 P0：Amazon SP-API 直连（官方 API，禁社区 MCP）。
    // 授权走 code 兜底主路径（D2：LWA loopback 待验证，不支持时与 Shopify 同构）。
    // P0 只做 Orders/FBA Inventory/Listings/Pricing 只读+基础写（R2：剔除买家 PII）。
    platform: 'amazon',
    scene: '店铺订单与库存',
    skillId: 'shop-ops',
    toolsInclude: ['list_orders', 'get_order', 'list_fba_inventory', 'list_items', 'get_item', 'get_offer_listings_prices'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'amazon',
    scopeGroup: 'readwrite',
    region: 'na',
    scenes: ['selection', 'listing', 'service', 'orders', 'profit'],
    // E2.2：Amazon 被 Simple Icons 品牌方要求移除（brand-icon.ts:182-184）+ 官方公开页无
    // 连接器用途 SVG（brand.amazon.com 门禁 + Smile 徽标政策）→ 官方资源不可得 → monogram 受控降级
    iconSource: {
      source: 'monogram',
      name: 'A',
      license: 'amazon-brand-guideline',
      ref: 'https://advertising.amazon.com/resources/ad-policy/brand-usage',
      reason: 'Simple Icons 品牌方要求移除 + 官方公开页无连接器用途 SVG（brand.amazon.com 门禁）→ monogram 受控降级（nominative fair use）'
    }
  },
  {
    // E2.1 P0：Shopify Admin API 直连（官方库 @shopify/admin-api-client，禁社区 MCP）。
    // 授权走双路径（R3/D4）：code 兜底主路径 + 有公网 HTTPS 时标准 OAuth 授权码。
    // 官方禁 localhost 回调（Shopify Staff 实锤）→ loopback 不可用。
    // P0 工具=订单/商品/库存读 + 商品写（R2 对齐：不含买家 PII 明细）；
    // scopeGroup=readwrite → R5 映射（见 SHOPIFY_SCOPE_BY_TOOL）。
    platform: 'shopify',
    scene: '独立站订单与商品',
    skillId: 'shop-ops',
    toolsInclude: ['list_orders', 'get_order', 'list_products', 'get_product', 'list_inventory_levels', 'update_product'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'shopify',
    scopeGroup: 'readwrite',
    scenes: ['selection', 'listing', 'service', 'orders', 'profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiShopify')
  },
  {
    // E2.2 P1：TikTok Shop 官方 Open API 直连（OAuth 授权码 + 区域端点 ROW/US 分设，形态 A）。
    // 主场景：选品/订单；次：Listing/客服；利润为辅助（任务卡 A 规格 §1.1）。
    // token 生命周期两源矛盾（24h/365d vs 90/180 天）→ 不硬编码，以官方响应 expires_in +
    // 通用续期语义落地（质疑清单 T4）。
    platform: 'tiktok-shop',
    scene: '跨境直播电商订单',
    skillId: 'shop-ops',
    toolsInclude: ['list_orders', 'get_order', 'list_products', 'update_product', 'list_logistics', 'update_logistics'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'tiktok-shop',
    scopeGroup: 'readwrite',
    region: 'global',
    scenes: ['selection', 'listing', 'service', 'orders', 'profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiTiktok')
  },
  {
    // E2.2 P1：eBay 官方 Sell/Buy API 直连（OAuth 授权码 + RuName 回调，形态 A）。
    // 主场景：订单/利润（eBay 费用结构复杂=利润核算最复杂一环）；次：Listing/客服；选品为辅助。
    // **禁社区 MCP**（CVE-2026-27203 环境变量注入 CVSS 8.3 无修复，cve.org 实抓）——全部官方 API 直连。
    // token 生命周期官方确认：access 2h / refresh 18 个月（community.ebay.com 官方 Developer Support）；
    // scope 为 URL 型（https://api.ebay.com/oauth/api_scope/sell.inventory 等，质疑清单 E6）。
    platform: 'ebay',
    scene: '跨境拍卖与订单',
    skillId: 'shop-ops',
    toolsInclude: ['list_orders', 'get_order', 'list_items', 'get_item', 'update_item', 'list_fulfillments'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'ebay',
    scopeGroup: 'readwrite',
    region: 'production',
    scenes: ['selection', 'listing', 'service', 'orders', 'profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiEbay')
  },
  {
    // E2.2 P1：阿里国际站 Alibaba.com 官方开放平台直连（形态 D：OAuth 授权码认证层 +
    // TOP 签名请求层叠加，任务卡 §3.5）。
    // 主场景：订单/Listing/客服（B2B 询盘）；次：选品/利润。
    // **D3 首步核准（2026-08-07 实抓）**：网关 = 官方海外环境 https://api.taobao.com/router/rest
    // （gw.open.alibaba.com 仅第三方来源不采信）；sign_method=hmac-sha256（官方三选一，无 SHA1）；
    // OAuth 授权地址 oauth.alibaba.com/authorize 必带 sp=icbu；token 兑换 taobao.top.auth.token.create。
    // 权限包审批制（商品/交易数据包）→ 工具级白名单映射（质疑清单 A6）；IP 白名单为阿里特有硬约束。
    // 对标：Accio 唯一完整授权电商（app.asar 实测 authType:mcp-oauth2 + docId=107343）→ 正面竞标样本。
    platform: 'alibaba',
    scene: '跨境批发商品与订单',
    skillId: 'shop-ops',
    toolsInclude: ['list_products', 'get_product', 'list_orders', 'get_order', 'list_inquiries', 'reply_inquiry'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'alibaba',
    scopeGroup: 'readwrite',
    region: 'global',
    scenes: ['selection', 'listing', 'service', 'orders', 'profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiAlibabadotcom')
  },
  {
    // E2.2 P1：Google Ads API 直连（OAuth2 + developer token；**P1 只读组**，D4 裁决）。
    // 主场景：广告（数据读取 + 建议先行；写操作排 P2）。
    // 资质：developer token 审核周期长（Test 立即可用 / Basic 1-3 工作日 / 2026-02 backlog）→
    //   mock 闭环先行，资质并行（质疑清单 G2）。claim 收敛（调研修正）：官方 2025-10 已开源
    //   只读 Ads MCP → 不可 claim「官方无」；波斯猫 claim = 成品连接器 + 本地化定位（G6）。
    // scope = https://www.googleapis.com/auth/adwords（Google 无只读细分 scope，只读由工具层限制）。
    platform: 'google-ads',
    scene: '广告投放报表',
    skillId: 'ads-reporting',
    toolsInclude: ['search_reports', 'list_campaigns', 'get_campaign_performance'],
    oauthType: 'code',
    authMode: 'read',
    icon: 'google-ads',
    scopeGroup: 'read',
    region: 'global',
    scenes: ['profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiGoogleads')
  },
  {
    // E2.2 P1：Stripe API 直连（**RAK restricted key，禁裸 secret key**——官方 2024-09-30 起强制，
    // 支持.stripe.com 实抓；质疑清单 S2）。形态 C：填凭据 + 探活闭环（GET /v1/balance，官方端点）。
    // 主场景：利润/订单（收款结算层，手续费/退款/拒付对账）。
    // OAuth Connect 为多商户扩展路径（P2）；单商户本地应用 = RAK 主路径（官方「AI 智能体」推荐）。
    platform: 'stripe',
    scene: '收款与账单',
    skillId: 'payment-ops',
    toolsInclude: ['get_balance', 'list_charges', 'get_charge', 'list_refunds', 'list_disputes'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'stripe',
    scopeGroup: 'readwrite',
    region: 'global',
    scenes: ['orders', 'profit'],
    iconSource: SIMPLE_ICON_SOURCE('SiStripe')
  },
  {
    // E2.2 P1：PayPal API 直连（形态 B：OAuth2 client_credentials——免用户授权，填凭据+探活）。
    // 主场景：利润/订单（收款结算层）；次：客服（争议处理）。
    // expires_in=31668≈8.8h（官方响应实例实抓，P3）→ 不硬编码，按官方响应 expires_in 动态续期。
    // 探活端点：GET /v2/checkout/orders（B 方案建议，实施期核准——写进交付说明 BLOCKED 记录）。
    // 生产需 PayPal Business 账户（官方 get-started 实抓，P6）；sandbox/live 环境分离（P3）。
    platform: 'paypal',
    scene: '收款与退款',
    skillId: 'payment-ops',
    toolsInclude: ['list_orders', 'get_order', 'capture_order', 'refund_payment', 'list_disputes'],
    oauthType: 'code',
    authMode: 'readwrite',
    icon: 'paypal',
    scopeGroup: 'readwrite',
    region: 'production',
    scenes: ['orders', 'profit', 'service'],
    iconSource: SIMPLE_ICON_SOURCE('SiPaypal')
  }
]

// ---------------------------------------------------------------------------
// E2.1 v0.5：场景包 + 未接平台灰占位
// ---------------------------------------------------------------------------

/** 跨境场景包（E2.1 蓝图 E2.1 期场景包：选品/Listing/客服/订单/利润）。
 *  场景 key 供 i18n sceneNames 翻译；深度能力归 E2.2/E3（本棒只声明 + 可点入口）。 */
export const CROSS_BORDER_SCENES = ['selection', 'listing', 'service', 'orders', 'profit'] as const

export type CrossBorderScene = (typeof CROSS_BORDER_SCENES)[number]

/** 未接平台灰占位（E2.1 图标体系：接入点亮/未接灰占位；后续批次接入时移除）。
 *  E2.2 v0.2：tiktok-shop 已转正移入 CONNECTOR_MANIFESTS。 */
export const UPCOMING_PLATFORMS = ['shippo'] as const

export type UpcomingPlatform = (typeof UPCOMING_PLATFORMS)[number]

/** 平台图标路径（assets/connectors/<icon>.svg；接入平台必有图标，未接平台无）。 */
export function platformIconPath(icon: string): string {
  return `/assets/connectors/${icon}.svg`
}

// ---------------------------------------------------------------------------
// E2.1 R5：工具 ↔ Shopify scope 映射表（v0.2 方案 §3.4 落成，机器可断言）
// 授权时按 manifest.toolsInclude 收集 scope；read 组只申请 read_*，
// readwrite 组追加 write_*（联动 mcp-tool-filter 的 isWriteTool 过滤）。
// ---------------------------------------------------------------------------
export const SHOPIFY_SCOPE_BY_TOOL: Record<string, string> = {
  list_orders: 'read_orders',
  get_order: 'read_orders',
  list_products: 'read_products',
  get_product: 'read_products',
  list_inventory_levels: 'read_inventory',
  update_product: 'write_products'
}

/** 按 manifest 工具白名单收集授权所需 Shopify scopes（去重、稳定顺序）。 */
export function shopifyScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => SHOPIFY_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：TikTok Shop 工具 ↔ 权限集映射（应用审核制权限集：商品/订单/库存/物流）
// 授权时按 manifest.toolsInclude 收集权限集；read 组只申请读权限，readwrite 组追加写。
// 权限集官方来源：Partner Center 应用权限审核（商品/订单/库存/物流/财务，质疑清单 T6）。
// ---------------------------------------------------------------------------
export const TIKTOK_SHOP_SCOPE_BY_TOOL: Record<string, string> = {
  list_orders: 'order.read',
  get_order: 'order.read',
  list_products: 'product.read',
  update_product: 'product.write',
  list_logistics: 'logistics.read',
  update_logistics: 'logistics.write'
}

/** 按 manifest 工具白名单收集 TikTok Shop 授权权限集（去重、稳定顺序）。 */
export function tiktokShopScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => TIKTOK_SHOP_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：eBay 工具 ↔ URL 型 scope 映射（最小化；官方 scope 表，质疑清单 E6）
// read 组工具只申请只读 scope；写工具才含写 scope。URL 型 scope：
//   https://api.ebay.com/oauth/api_scope/sell.inventory / sell.fulfillment / sell.account
// ---------------------------------------------------------------------------
export const EBAY_SCOPE_BY_TOOL: Record<string, string> = {
  list_orders: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  get_order: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment',
  list_items: 'https://api.ebay.com/oauth/api_scope/sell.inventory',
  get_item: 'https://api.ebay.com/oauth/api_scope/sell.inventory',
  update_item: 'https://api.ebay.com/oauth/api_scope/sell.inventory',
  list_fulfillments: 'https://api.ebay.com/oauth/api_scope/sell.fulfillment'
}

/** 按 manifest 工具白名单收集 eBay 授权 scopes（去重、稳定顺序）。 */
export function ebayScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => EBAY_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：阿里国际站工具 ↔ 权限包映射（非标准 OAuth scope——权限包审批制，质疑清单 A6）
// 权限包：product（商品服务包）/ trade（交易数据包，30 天交易数据额外审批）/
// inquiry（询盘服务包）。工具级白名单映射（复用 E2.1 R5 模式），最小化原则。
// ---------------------------------------------------------------------------
export const ALIBABA_SCOPE_BY_TOOL: Record<string, string> = {
  list_products: 'product',
  get_product: 'product',
  list_orders: 'trade',
  get_order: 'trade',
  list_inquiries: 'inquiry',
  reply_inquiry: 'inquiry'
}

/** 按 manifest 工具白名单收集阿里国际站权限包（去重、稳定顺序）。 */
export function alibabaScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => ALIBABA_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：Google Ads 工具 ↔ scope 映射（P1 只读组；单 scope adwords，只读由工具层限制——
// 官方 reporting permissible use 界定，质疑清单 G4/G5）
// ---------------------------------------------------------------------------
export const GOOGLE_ADS_SCOPE_BY_TOOL: Record<string, string> = {
  search_reports: 'https://www.googleapis.com/auth/adwords',
  list_campaigns: 'https://www.googleapis.com/auth/adwords',
  get_campaign_performance: 'https://www.googleapis.com/auth/adwords'
}

/** 按 manifest 工具白名单收集 Google Ads scopes（去重、稳定顺序）。 */
export function googleAdsScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => GOOGLE_ADS_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：Stripe 工具 ↔ RAK 权限映射（restricted key 按资源 read/write 三档，
// 官方 docs.stripe.com/keys/restricted-api-keys；质疑清单 S5——最小权限集）
// ---------------------------------------------------------------------------
export const STRIPE_SCOPE_BY_TOOL: Record<string, string> = {
  get_balance: 'balance.read',
  list_charges: 'charges.read',
  get_charge: 'charges.read',
  list_refunds: 'refunds.read',
  list_disputes: 'disputes.read'
}

/** 按 manifest 工具白名单收集 Stripe RAK 权限（去重、稳定顺序）。 */
export function stripeScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => STRIPE_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.2 R5：PayPal 工具 ↔ 能力映射（令牌 scope 由应用注册决定并回显，无逐工具 OAuth scope 审批制，
// 官方响应实例 P5；P1 = payments 系 authcapture/refund + openid）
// ---------------------------------------------------------------------------
export const PAYPAL_SCOPE_BY_TOOL: Record<string, string> = {
  list_orders: 'https://uri.paypal.com/services/payments/readwrite',
  get_order: 'https://uri.paypal.com/services/payments/readwrite',
  capture_order: 'https://uri.paypal.com/services/payments/realtimepayment',
  refund_payment: 'https://uri.paypal.com/services/payments/refund',
  list_disputes: 'https://uri.paypal.com/services/customer-disputes/read'
}

/** 按 manifest 工具白名单收集 PayPal 能力（去重、稳定顺序）。 */
export function paypalScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => PAYPAL_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

/** 平台统一工具↔scope 映射表（E2.2 六平台 + E2.1 shopify；供 adapter/授权分发复用）。 */
export const SCOPE_BY_TOOL: Record<string, Record<string, string>> = {
  shopify: SHOPIFY_SCOPE_BY_TOOL,
  'tiktok-shop': TIKTOK_SHOP_SCOPE_BY_TOOL,
  ebay: EBAY_SCOPE_BY_TOOL,
  alibaba: ALIBABA_SCOPE_BY_TOOL,
  'google-ads': GOOGLE_ADS_SCOPE_BY_TOOL,
  stripe: STRIPE_SCOPE_BY_TOOL,
  paypal: PAYPAL_SCOPE_BY_TOOL
}

// ---------------------------------------------------------------------------
// E2.3 P0-4：Amazon LWA 角色按工具收窄（SP-API 应用级 LWA 角色，非逐工具 OAuth scope）
// 角色：orders（订单）/ inventory（FBA 库存）/ listings（商品 Listing 与定价）。
// P0 六工具全 GET 只读 → 全部落在 read 组角色；readwrite 写工具接入（E2.4）时追加角色。
// ---------------------------------------------------------------------------
export const AMAZON_SCOPE_BY_TOOL: Record<string, string> = {
  list_orders: 'orders',
  get_order: 'orders',
  list_fba_inventory: 'inventory',
  list_items: 'listings',
  get_item: 'listings',
  get_offer_listings_prices: 'listings'
}

/** 按 manifest 工具白名单收集 Amazon LWA 角色（去重、稳定顺序）。 */
export function amazonScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => AMAZON_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// E2.3 P1-1：国内 4 平台 scope/权限点映射（调研结论见交付说明 §scope；禁编造）
//
// 调研实证（2026-08-08 官方文档）：
// - pdd：OAuth2 授权 URL 无 scope 参数（open.pinduoduo.com 授权说明）；权限 = 应用接口权限申请制
//   → 映射值 = 接口权限包说明（文档化授权范围 + 授权页平台侧选权 + scope 回显校验）
// - taobao：官方 authorize 参数表无 scope（open.taobao.com docId=102635）；权限 = TOP 接口权限包
//   → 映射值 = 权限包名（item/trade，第三方实践 scope=item,trade 同源）
// - dingtalk：OAuth scope 官方仅支持 openid / openid corpid（ding-doc 获取登录用户访问凭证）；
//   工具权限 = 后台权限点申请制 → 映射值 = openid（身份授权 scope）
// - wecom：网页授权 scope = snsapi_base（自建应用固定，open.work.weixin.qq.com 90143/91120）；
//   客户联系权限 = 应用权限申请制 → 映射值 = snsapi_base（身份授权 scope）
// ---------------------------------------------------------------------------
export const PDD_SCOPE_BY_TOOL: Record<string, string> = {
  get_reviews: 'pdd-review（接口权限申请制，授权页用户确认）',
  reply_review: 'pdd-review（接口权限申请制，授权页用户确认）',
  list_review_metrics: 'pdd-review（接口权限申请制，授权页用户确认）'
}

export const TAOBAO_SCOPE_BY_TOOL: Record<string, string> = {
  list_items: 'item',
  get_item: 'item',
  update_item: 'item',
  list_orders: 'trade'
}

export const DINGTALK_SCOPE_BY_TOOL: Record<string, string> = {
  send_message: 'openid',
  read_message: 'openid',
  list_conversations: 'openid'
}

export const WECOM_SCOPE_BY_TOOL: Record<string, string> = {
  list_customers: 'snsapi_base',
  get_customer: 'snsapi_base',
  send_customer_message: 'snsapi_base'
}

/** 按 manifest 工具白名单收集 PDD 权限包说明（去重、稳定顺序）。 */
export function pddScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => PDD_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

/** 按 manifest 工具白名单收集 taobao 权限包（去重、稳定顺序）。 */
export function taobaoScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => TAOBAO_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

/** 按 manifest 工具白名单收集 dingtalk OAuth scope（去重、稳定顺序；官方仅 openid 族）。 */
export function dingtalkScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => DINGTALK_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

/** 按 manifest 工具白名单收集 wecom OAuth scope（去重、稳定顺序；自建应用固定 snsapi_base）。 */
export function wecomScopesForTools(tools: string[]): string[] {
  const scopes = tools
    .map(tool => WECOM_SCOPE_BY_TOOL[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// E2.3 P0-4/P1-1：SCOPE_BY_TOOL 补 amazon + 国内 4 平台（此前 7 平台；收窄覆盖 12/12）
Object.assign(SCOPE_BY_TOOL, {
  amazon: AMAZON_SCOPE_BY_TOOL,
  pdd: PDD_SCOPE_BY_TOOL,
  taobao: TAOBAO_SCOPE_BY_TOOL,
  dingtalk: DINGTALK_SCOPE_BY_TOOL,
  wecom: WECOM_SCOPE_BY_TOOL
})

/** 按平台 + 工具白名单收集授权 scope/权限集（去重、稳定顺序；未注册平台返回空）。 */
export function scopesForPlatformTools(platform: string, tools: string[]): string[] {
  const mapping = SCOPE_BY_TOOL[platform]

  if (!mapping) {
    return []
  }

  const scopes = tools
    .map(tool => mapping[tool])
    .filter((scope): scope is string => typeof scope === 'string')

  return Array.from(new Set(scopes))
}

// ---------------------------------------------------------------------------
// Schema 校验（机器可断言：4 平台 schema 全过）
// ---------------------------------------------------------------------------

/** E2.2：iconSource 结构校验（契约 §3.1：simple-icons/official/monogram 三分支）。 */
export function isValidIconSource(value: unknown): value is ConnectorIconSource {
  if (!value || typeof value !== 'object') {
    return false
  }

  const s = value as Record<string, unknown>

  if (s.source === 'simple-icons') {
    return (
      typeof s.name === 'string' &&
      /^Si[A-Z][A-Za-z0-9]*$/.test(s.name) &&
      typeof s.version === 'string' &&
      s.version.length > 0 &&
      s.license === 'CC0-1.0' &&
      typeof s.ref === 'string' &&
      s.ref.length > 0
    )
  }

  if (s.source === 'official') {
    return (
      typeof s.name === 'string' &&
      s.name.length > 0 &&
      typeof s.license === 'string' &&
      s.license.length > 0 &&
      typeof s.ref === 'string' &&
      s.ref.length > 0 &&
      (s.url === undefined || typeof s.url === 'string')
    )
  }

  if (s.source === 'monogram') {
    return (
      typeof s.name === 'string' &&
      s.name.length === 1 &&
      /^[A-Za-z]$/.test(s.name) &&
      typeof s.license === 'string' &&
      s.license.length > 0 &&
      typeof s.ref === 'string' &&
      s.ref.length > 0 &&
      typeof s.reason === 'string' &&
      s.reason.length > 0
    )
  }

  return false
}

export function validateManifest(input: unknown): input is ConnectorManifest {
  if (!input || typeof input !== 'object') {
    return false
  }

  const m = input as Record<string, unknown>

  const validEnum = (value: unknown, allowed: readonly string[]): value is string =>
    typeof value === 'string' && allowed.includes(value)

  return (
    typeof m.platform === 'string' &&
    m.platform.length > 0 &&
    typeof m.scene === 'string' &&
    m.scene.length > 0 &&
    typeof m.skillId === 'string' &&
    m.skillId.length > 0 &&
    Array.isArray(m.toolsInclude) &&
    m.toolsInclude.length > 0 &&
    m.toolsInclude.every(t => typeof t === 'string' && t.length > 0) &&
    validEnum(m.oauthType, ['pkce', 'scan', 'code']) &&
    validEnum(m.authMode, ['read', 'readwrite']) &&
    (m.icon === undefined || typeof m.icon === 'string') &&
    (m.storeId === undefined || typeof m.storeId === 'string') &&
    (m.scopeGroup === undefined || validEnum(m.scopeGroup, ['read', 'readwrite'])) &&
    (m.region === undefined || typeof m.region === 'string') &&
    (m.scenes === undefined ||
      (Array.isArray(m.scenes) &&
        m.scenes.length > 0 &&
        m.scenes.every((s): s is CrossBorderScene => validEnum(s, CROSS_BORDER_SCENES)))) &&
    // E2.2：iconSource 可选（向后兼容旧 manifest）但存在时必须结构合法
    (m.iconSource === undefined || isValidIconSource(m.iconSource))
  )
}

export function validateAllManifests(manifests: ConnectorManifest[]): boolean {
  return manifests.length > 0 && manifests.every(validateManifest)
}

// ---------------------------------------------------------------------------
// 平台查询
// ---------------------------------------------------------------------------
export function getConnectorManifest(platform: string): ConnectorManifest | null {
  return CONNECTOR_MANIFESTS.find(m => m.platform === platform) ?? null
}

export function listConnectorPlatforms(): string[] {
  return CONNECTOR_MANIFESTS.map(m => m.platform)
}

/** 默认 skill 绑定（≥1，任务卡 B 验收要求）：每个平台至少一个声明式绑定。 */
export function defaultSkillBindings(): SkillBinding[] {
  return CONNECTOR_MANIFESTS.map(m => ({
    namespace: `connector.${m.platform}`,
    skillId: m.skillId,
    activated: false
  }))
}

// ---------------------------------------------------------------------------
// 绑定持久化（localStorage；授权后激活，registry 单点）
// ---------------------------------------------------------------------------
function readStoredBindings(): SkillBinding[] {
  if (typeof localStorage === 'undefined') {
    return []
  }

  try {
    const raw = localStorage.getItem(BINDINGS_STORAGE_KEY)

    if (!raw) {
      return []
    }

    const parsed = JSON.parse(raw) as unknown

    if (!Array.isArray(parsed)) {
      return []
    }

    return parsed.filter(
      (b): b is SkillBinding =>
        !!b &&
        typeof (b as SkillBinding).namespace === 'string' &&
        typeof (b as SkillBinding).skillId === 'string' &&
        typeof (b as SkillBinding).activated === 'boolean'
    )
  } catch {
    return []
  }
}

function writeStoredBindings(bindings: SkillBinding[]): void {
  if (typeof localStorage === 'undefined') {
    return
  }

  localStorage.setItem(BINDINGS_STORAGE_KEY, JSON.stringify(bindings))
}

/** 读取当前绑定（默认值合并存储值，保证默认 skill 绑定 ≥1 持久化语义）。 */
export function loadSkillBindings(): SkillBinding[] {
  const defaults = defaultSkillBindings()
  const stored = readStoredBindings()

  if (stored.length === 0) {
    return defaults
  }

  // 以存储为准，但补回默认集中缺失的平台绑定（防新增平台无绑定）。
  const storedByNs = new Map(stored.map(b => [b.namespace, b]))
  const merged = defaults.map(d => storedByNs.get(d.namespace) ?? d)

  return merged
}

/** 授权后激活绑定（registry 单点；返回更新后的绑定列表）。 */
export function activateSkillBinding(platform: string): SkillBinding[] {
  const next = loadSkillBindings().map(b =>
    b.namespace === `connector.${platform}` ? { ...b, activated: true } : b
  )

  writeStoredBindings(next)

  return next
}

/** 持久化绑定（供测试断言"默认 skill 绑定 ≥1 持久化"）。 */
export function saveSkillBindings(bindings: SkillBinding[]): void {
  writeStoredBindings(bindings)
}

/** 获取某平台已激活的 skill 标识（未激活返回 null）。 */
export function getActiveSkillId(platform: string): string | null {
  const binding = loadSkillBindings().find(b => b.namespace === `connector.${platform}`)

  return binding?.activated ? binding.skillId : null
}

export const CONNECTOR_NAMESPACE_PREFIX = 'connector.'

// ---------------------------------------------------------------------------
// Mock 授权辅助（S3：dev/sandbox 层 4 平台 mock 授权流程）
// 店铺名 = S15「✅ 已连接 店铺名」的 mock 数据来源；真实店铺名留授权回跳 profile。
// ---------------------------------------------------------------------------
export interface MockPlatformProfile {
  platform: string
  shopName: string
  tools: Array<{ name: string; description: string }>
}

export const MOCK_PLATFORM_PROFILES: MockPlatformProfile[] = [
  { platform: 'pdd', shopName: '我的拼多多店铺', tools: [{ name: 'get_reviews', description: '查看评价' }, { name: 'reply_review', description: '回复评价' }] },
  { platform: 'taobao', shopName: '我的淘宝店铺', tools: [{ name: 'list_items', description: '查看商品' }, { name: 'update_item', description: '更新商品' }] },
  { platform: 'dingtalk', shopName: '我的钉钉办公', tools: [{ name: 'send_message', description: '发送消息' }, { name: 'read_message', description: '读取消息' }] },
  { platform: 'wecom', shopName: '我的企微客户', tools: [{ name: 'list_customers', description: '查看客户' }, { name: 'send_customer_message', description: '发送客户消息' }] },
  { platform: 'amazon', shopName: '我的亚马逊店铺', tools: [{ name: 'list_orders', description: '查看订单' }, { name: 'list_fba_inventory', description: '查看 FBA 库存' }, { name: 'list_items', description: '查看商品' }] },
  { platform: 'shopify', shopName: '我的 Shopify 店铺', tools: [{ name: 'list_orders', description: '查看订单' }, { name: 'list_products', description: '查看商品' }, { name: 'update_product', description: '更新商品' }] },
  // E2.2 v0.2：TikTok Shop mock 店铺（主场景：订单/选品）
  { platform: 'tiktok-shop', shopName: '我的 TikTok Shop 店铺', tools: [{ name: 'list_orders', description: '查看订单' }, { name: 'list_products', description: '查看商品' }, { name: 'list_logistics', description: '查看物流' }] },
  // E2.2 v0.3：eBay mock 店铺（主场景：订单/利润）
  { platform: 'ebay', shopName: '我的 eBay 店铺', tools: [{ name: 'list_orders', description: '查看订单' }, { name: 'list_items', description: '查看商品' }, { name: 'list_fulfillments', description: '查看物流' }] },
  // E2.2 v0.4：阿里国际站 mock 店铺（主场景：订单/Listing/客服；B2B 询盘）
  { platform: 'alibaba', shopName: '我的阿里国际站店铺', tools: [{ name: 'list_products', description: '查看商品' }, { name: 'list_orders', description: '查看订单' }, { name: 'list_inquiries', description: '查看询盘' }] },
  // E2.2 v0.5：Google Ads mock 店铺（P1 只读：广告报表）
  { platform: 'google-ads', shopName: '我的 Google Ads 广告账户', tools: [{ name: 'search_reports', description: '查看广告报表' }, { name: 'list_campaigns', description: '查看广告组' }] },
  // E2.2 v0.5：Stripe mock 店铺（填 RAK 凭据 + 探活；主场景：利润/订单）
  { platform: 'stripe', shopName: '我的 Stripe 收款账户', tools: [{ name: 'get_balance', description: '查看余额' }, { name: 'list_charges', description: '查看收款' }, { name: 'list_refunds', description: '查看退款' }] },
  // E2.2 v0.6：PayPal mock 店铺（填 client_id/secret + 探活；主场景：利润/订单）
  { platform: 'paypal', shopName: '我的 PayPal 收款账户', tools: [{ name: 'list_orders', description: '查看订单' }, { name: 'refund_payment', description: '处理退款' }, { name: 'list_disputes', description: '查看争议' }] }
]

/** mock 店铺名（S15 成功反馈数据源）。 */
export function mockShopName(platform: string): string {
  return MOCK_PLATFORM_PROFILES.find(p => p.platform === platform)?.shopName ?? ''
}

/** mock 工具列表（S16「能干什么」列表）。 */
export function mockPlatformTools(platform: string): Array<{ name: string; description: string }> {
  return MOCK_PLATFORM_PROFILES.find(p => p.platform === platform)?.tools ?? []
}

/**
 * 模拟一次授权流程（dev/sandbox：无真账号环境）。
 * 返回授权后的 token 集合（含 mock 店铺名），供 persistConnectorToken 走 secrets 桥。
 */
export async function mockAuthorizePlatform(platform: string): Promise<{ accessToken: string; shopName: string }> {
  const shopName = mockShopName(platform)

  if (!shopName) {
    throw new Error(`未配置平台 mock：${platform}`)
  }

  // 模拟授权耗时（如打开授权页 + 用户确认），真实流程由 completeMcpDesktopOAuth 驱动
  await new Promise<void>(resolve => window.setTimeout(resolve, 300))

  return { accessToken: `mock-at-${platform}-${Date.now()}`, shopName }
}
