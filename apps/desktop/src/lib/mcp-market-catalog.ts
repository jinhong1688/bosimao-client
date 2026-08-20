/**
 * mcp-market-catalog.ts（E2.4 新增，v0.1 MCP 连接器市场目录数据源）
 *
 * 契约（任务卡 T02-E2.4 §3 红线）：MCP 目录 manifest = `{ id, name, source, sourceUrl,
 * transport: 'stdio'|'http'|'sse', iconSource（复用三态）, scopeGroup（复用）,
 * region?, toolsInclude[]（白名单，复用）, authType: 'oauth'|'apikey'|'none',
 * securityTier: 'L0'|'L1'|'L2'|'L3', license }`。
 *
 * 首批 25 项（L3：官方 22 + 社区合格 3）——数据提取自：
 *   - E2.4-MCP电商生态竞标报告-2026-08-08.md §5（L3 明细口径）
 *   - E2.4-技术面调研-2026-08-08.md §1（盘点表全表 45 条）
 *   - E2.4-需求面调研-2026-08-08.md §二（L3 明细 25 条 URL）
 * 每项含 sourceUrl（必填，可回查竞标报告来源列）。
 *
 * 红线（任务卡 §5）：本模块仅目录数据展示 + 安装状态持久化，**不实际安装/连接外部
 * MCP server**（安装执行留 08-15 集成终验，含社区 server 安全审计流程）。
 * 本模块为纯数据 + 校验，不依赖 electron/gateway，vitest 可直测。
 */

import {
  type ConnectorIconSource,
  SIMPLE_ICON_SOURCE,
  UPCOMING_ICON_SOURCES
} from './mcp-connector-registry'

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** MCP 传输形态（三态，对齐 Hermes mcp_tool.py 三传输）。 */
export type McpTransport = 'stdio' | 'http' | 'sse'

/** 授权形态（三选一；OAuth 含 PKCE/扫码/粘贴 code 复用 E2 状态机）。 */
export type McpAuthType = 'oauth' | 'apikey' | 'none'

/** 安全分级（竞标报告 §5：L0 官方全门 / L1 官方 stdio 全门+版本 pin / L2 社区限权 / L3 手工）。 */
export type McpSecurityTier = 'L0' | 'L1' | 'L2' | 'L3'

/** 目录来源（官方 = 平台厂商发布并托管/维护；社区 = 第三方开源或商业）。 */
export type McpCatalogOrigin = 'official' | 'community'

/** 展示分类（需求面 L3 明细口径：电商/广告/营销/客服/物流/支付/财务/数据）。 */
export type McpCatalogCategory =
  | 'ecommerce'
  | 'ads'
  | 'marketing'
  | 'support'
  | 'logistics'
  | 'payment'
  | 'finance'
  | 'data'

/** MCP 目录 manifest（契约 §3.1 融合 schema；category 为展示扩展字段，向后兼容超集）。 */
export interface McpCatalogItem {
  /** 目录项唯一 id（kebab-case；安装命名空间 mcp-market.<id> 的基础） */
  id: string
  /** 市场卡展示名 */
  name: string
  /** 官方 / 社区标注（信任信号） */
  source: McpCatalogOrigin
  /** 来源 URL（必填，可回查竞标报告来源列） */
  sourceUrl: string
  /** 传输形态 */
  transport: McpTransport
  /** 图标来源（复用 ConnectorIconSource 三态：simple-icons / official / monogram） */
  iconSource: ConnectorIconSource
  /** scope 分组（复用自研 schema：read 只读 / readwrite 含写） */
  scopeGroup: 'read' | 'readwrite'
  /** 平台级区域配置（如 Intercom 限 US-hosted workspace；缺省 global） */
  region?: string
  /** 工具白名单（复用；装配层按此过滤，L2 社区项只读默认） */
  toolsInclude: string[]
  /** 授权形态 */
  authType: McpAuthType
  /** 安全分级（L0-L3） */
  securityTier: McpSecurityTier
  /** 许可证（图标数据 CC0-1.0 / monogram 受控降级品牌政策） */
  license: string
  /** 展示分类（需求面 L3 明细口径） */
  category: McpCatalogCategory
  /** 一句话用途（市场卡副标题；展示扩展字段） */
  description: string
  /** 真实 server 定义（T-FIX-001：有定义才可一键真装；无 = 安装时诚实提示待配置凭据） */
  server?: MarketServerDefinition
}

/** 真实 MCP server 定义（T-FIX-001：市场安装真实接线）。
 *  url = http/sse 端点；command/args/env = stdio 进程；auth 与后端 MCPServerCreate 对齐。 */
export interface MarketServerDefinition {
  /** 安装后 server 名（缺省 mcp-market.<id>） */
  name?: string
  /** http/sse transport 端点 */
  url?: string
  /** stdio transport 命令 */
  command?: string
  args?: string[]
  env?: Record<string, string>
  auth?: 'none' | 'oauth' | 'header'
}

// ---------------------------------------------------------------------------
// 图标源（复用三态；monogram 仅 Simple Icons 官方库/官方资源均缺失平台受控降级）
// ---------------------------------------------------------------------------

/** monogram 受控降级构造（可审计：品牌政策 URL + 原因）。 */
function MONOGRAM(name: string, ref: string, reason: string): ConnectorIconSource {
  return { source: 'monogram', name, license: 'monogram-brand-policy', ref, reason }
}

// ---------------------------------------------------------------------------
// 首批 25 项（L3：官方 22 + 社区合格 3）
// ---------------------------------------------------------------------------

export const MCP_CATALOG_ITEMS: McpCatalogItem[] = [
  // ── 官方 22 ─────────────────────────────────────────────────────────────
  // 电商平台（6）：Shopify（4 server 合一卡）/WooCommerce/BigCommerce/Square/Wix/eBay
  {
    id: 'shopify',
    name: 'Shopify',
    source: 'official',
    // 官方 4 server 合一卡（Storefront/Customer Account/Dev/Checkout-UCP）；
    // 竞标报告矩阵：MCP 补前台、自研 Admin 深度层保底（无交易域）
    sourceUrl: 'https://shopify.dev/docs/ai-toolkit',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiShopify'),
    scopeGroup: 'read',
    region: 'global',
    toolsInclude: ['get_products', 'search_products', 'get_cart', 'get_policies', 'get_customer_orders'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: '独立站前台：商品/购物车/政策（官方 Storefront MCP）'
  },
  {
    id: 'woocommerce',
    name: 'WooCommerce',
    source: 'official',
    // 官方 Native MCP beta（WordPress Abilities API，WooCommerce 10.3+，订单/商品/库存/客服/报表/营销全覆盖）
    sourceUrl: 'https://apigene.ai/mcp/official/woocommerce',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiWoo'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_orders', 'get_order', 'list_products', 'get_product', 'update_product', 'list_reports', 'create_coupon'],
    authType: 'oauth',
    securityTier: 'L1',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: 'WordPress 自建站电商（官方 Native MCP beta）'
  },
  {
    id: 'bigcommerce',
    name: 'BigCommerce',
    source: 'official',
    // 官方 Storefront MCP beta（2026-05-11 上线；前台商品）
    sourceUrl: 'https://chatforest.com/reviews/ecommerce-shopping-mcp-servers',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiBigcommerce'),
    scopeGroup: 'read',
    toolsInclude: ['list_products', 'get_product', 'search_products'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: '中大型品牌电商平台（官方 Storefront MCP beta）'
  },
  {
    id: 'square',
    name: 'Square',
    source: 'official',
    // 官方 beta：mcp.squareup.com/sse（订单/商品/库存/客户/支付）
    sourceUrl: 'https://developer.squareup.com/docs/mcp',
    transport: 'sse',
    iconSource: SIMPLE_ICON_SOURCE('SiSquare'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_orders', 'get_order', 'list_products', 'list_inventory', 'list_customers', 'get_payment'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: 'POS + 电商 + 支付（官方 beta）'
  },
  {
    id: 'wix',
    name: 'Wix',
    source: 'official',
    // 官方：mcp.wix.com/mcp（建站/CMS）
    sourceUrl: 'https://apigene.ai/mcp/official/wix',
    transport: 'sse',
    iconSource: SIMPLE_ICON_SOURCE('SiWix'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_site_content', 'get_cms_items', 'update_cms_item'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: '建站 + 电商（官方 CMS/站点工具）'
  },
  {
    id: 'ebay',
    name: 'eBay',
    source: 'official',
    // 官方 npm-public-api-mcp（Public API 面，production 仅支持只读 GET；
    // 社区 325-tool 版带 CVE-2026-27203 未修补 → 禁引用，自研 URL scope 映射层保留）
    sourceUrl: 'https://github.com/eBay/npm-public-api-mcp',
    transport: 'stdio',
    iconSource: SIMPLE_ICON_SOURCE('SiEbay'),
    scopeGroup: 'read',
    toolsInclude: ['list_items', 'get_item', 'search_items', 'get_orders'],
    authType: 'oauth',
    securityTier: 'L1',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: '官方 Public API 面（只读 GET；深度层自研并行）'
  },
  // 广告（4）：Amazon Ads / Google Ads / Meta Ads / TikTok Ads
  {
    id: 'amazon-ads',
    name: 'Amazon Ads',
    source: 'official',
    // 官方 open beta（2026-02-02 全球开放，50+ tools，广告域）
    sourceUrl: 'https://advertising.amazon.com/library/news/amazon-ads-mcp-server-open-beta',
    transport: 'http',
    // Amazon 被 Simple Icons 品牌方要求移除 + 官方公开页无连接器用途 SVG → monogram 受控降级
    iconSource: MONOGRAM('A', 'https://advertising.amazon.com/resources/ad-policy/brand-usage', 'Simple Icons 品牌方要求移除（与自研 amazon 卡同因）→ monogram 受控降级'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_campaigns', 'get_campaign', 'create_campaign', 'update_campaign', 'get_reports'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'monogram-brand-policy',
    category: 'ads',
    description: 'Amazon 站内广告（官方 open beta，50+ tools）'
  },
  {
    id: 'google-ads',
    name: 'Google Ads',
    source: 'official',
    // 官方开源（2026-04-28，只读：3 tools + 4 resources，GAQL 查询）
    sourceUrl: 'https://digitalapplied.com/blog/official-ads-mcp-servers-meta-google-tiktok-2026-playbook',
    transport: 'stdio',
    iconSource: SIMPLE_ICON_SOURCE('SiGoogleads'),
    scopeGroup: 'read',
    toolsInclude: ['search_reports', 'list_campaigns', 'get_campaign_performance'],
    authType: 'oauth',
    securityTier: 'L1',
    license: 'CC0-1.0',
    category: 'ads',
    description: 'Google 搜索/购物广告报表（官方开源只读）'
  },
  {
    id: 'meta-ads',
    name: 'Meta Ads',
    source: 'official',
    // 官方 open beta（2026-04-29，mcp.facebook.com/ads，29 tools 读写，新建默认暂停态）
    sourceUrl: 'https://digitalapplied.com/blog/official-ads-mcp-servers-meta-google-tiktok-2026-playbook',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiMeta'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_campaigns', 'get_campaign', 'create_campaign', 'update_campaign', 'get_insights'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ads',
    description: 'Meta 系广告（官方 open beta，新建默认暂停态护栏）'
  },
  {
    id: 'tiktok-ads',
    name: 'TikTok Ads',
    source: 'official',
    // 官方（2026-05-13 TikTok World 宣布，读写全生命周期）
    sourceUrl: 'https://digitalapplied.com/blog/official-ads-mcp-servers-meta-google-tiktok-2026-playbook',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiTiktok'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_campaigns', 'create_campaign', 'update_campaign', 'get_insights'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'ads',
    description: 'TikTok 广告（官方，规划→投放→优化全生命周期）'
  },
  // 营销邮件/CRM（3）：Klaviyo / Mailchimp / HubSpot
  {
    id: 'klaviyo',
    name: 'Klaviyo',
    source: 'official',
    // 官方 remote mcp.klaviyo.com/mcp（~40 core tools，read-only 参数可选）
    sourceUrl: 'https://developers.klaviyo.com/en/docs/klaviyo_mcp_server',
    transport: 'http',
    // Simple Icons 13.11.1 未收录 Klaviyo（全包 grep 0）→ monogram 受控降级
    iconSource: MONOGRAM('K', 'https://www.klaviyo.com', 'Simple Icons 未收录 Klaviyo → monogram 受控降级'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_profiles', 'get_profile', 'list_campaigns', 'get_campaign', 'list_segments', 'create_campaign'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'marketing',
    description: '邮件/SMS 营销自动化（Shopify 卖家标配）'
  },
  {
    id: 'mailchimp',
    name: 'Mailchimp',
    source: 'official',
    // 官方 remote ai-inc.mailchimp.com/claude/mcp/v2（OAuth）
    sourceUrl: 'https://mcpservers.org/zh-CN/remote-mcp-servers/mailchimp',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiMailchimp'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_campaigns', 'get_campaign', 'list_audiences', 'get_audience', 'create_campaign'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'marketing',
    description: '邮件营销（中小卖家；Intuit 官方 remote）'
  },
  {
    id: 'hubspot',
    name: 'HubSpot',
    source: 'official',
    // 官方 GA（2026-04-13 转 GA，mcp.hubspot.com，OAuth+PKCE 必需）
    sourceUrl: 'https://developers.hubspot.com/mcp',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiHubspot'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_contacts', 'get_contact', 'update_contact', 'list_deals', 'get_deal', 'list_tickets'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'marketing',
    description: 'CRM + 客服 + 营销一体化（官方 GA）'
  },
  // 客服（2）：Gorgias / Intercom
  {
    id: 'gorgias',
    name: 'Gorgias',
    source: 'official',
    // 官方 open beta（mcp.gorgias.com/mcp，OAuth，读写；112 tools 三级权限 readonly/agent/admin）
    sourceUrl: 'https://docs.gorgias.com/en-US/connect-your-ai-assistant-to-gorgias-6310546',
    transport: 'http',
    iconSource: MONOGRAM('G', 'https://docs.gorgias.com', 'Simple Icons 未收录 Gorgias → monogram 受控降级'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_tickets', 'get_ticket', 'reply_ticket', 'search_tickets'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'monogram-brand-policy',
    category: 'support',
    description: '电商专用客服（Shopify 卖家标配，官方 open beta）'
  },
  {
    id: 'intercom',
    name: 'Intercom',
    source: 'official',
    // 官方（只读，mcp.intercom.com/sse，6 tools：conversations/contacts/search；US-hosted 限定，无写能力）
    sourceUrl: 'https://developers.intercom.com/docs/mcp',
    transport: 'sse',
    iconSource: SIMPLE_ICON_SOURCE('SiIntercom'),
    scopeGroup: 'read',
    region: 'us',
    toolsInclude: ['list_conversations', 'search_conversations', 'list_contacts'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'support',
    description: '产品内消息客服（官方只读，US 区域限定）'
  },
  // 物流（2）：Shippo / Easyship
  {
    id: 'shippo',
    name: 'Shippo',
    source: 'official',
    // 官方 @shippo/shippo-mcp（npm，API key，地址校验/比价/打标/退货/清关/追踪）
    sourceUrl: 'https://chatforest.com/guides/best-ecommerce-mcp-servers',
    transport: 'http',
    // SiShippo 全包不存在（registry 调研实证）→ monogram 受控降级（复用 UPCOMING 决策）
    iconSource: UPCOMING_ICON_SOURCES.shippo,
    scopeGroup: 'readwrite',
    toolsInclude: ['get_rates', 'create_label', 'track_shipment', 'create_return'],
    authType: 'apikey',
    securityTier: 'L0',
    license: 'shippo-brand-policy',
    category: 'logistics',
    description: '多承运商物流（USPS/UPS/FedEx/DHL 聚合）'
  },
  {
    id: 'easyship',
    name: 'Easyship',
    source: 'official',
    // 官方（2026 已上线；chatforest 归入 cross-border shipping 子类目）
    sourceUrl: 'https://chatforest.com/reviews/ecommerce-shopping-mcp-servers',
    transport: 'http',
    iconSource: MONOGRAM('E', 'https://www.easyship.com', 'Simple Icons 未收录 Easyship → monogram 受控降级'),
    scopeGroup: 'readwrite',
    toolsInclude: ['get_rates', 'create_shipment', 'track_shipment'],
    authType: 'apikey',
    securityTier: 'L0',
    license: 'monogram-brand-policy',
    category: 'logistics',
    description: '跨境物流/履约（官方 cross-border 子类目）'
  },
  // 支付（2）：Stripe / PayPal
  {
    id: 'stripe',
    name: 'Stripe',
    source: 'official',
    // 官方 mcp.stripe.com（RAK restricted key 按工具限权，官方 AI 智能体推荐）
    sourceUrl: 'https://docs.stripe.com/mcp',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiStripe'),
    scopeGroup: 'readwrite',
    toolsInclude: ['get_balance', 'list_charges', 'get_charge', 'list_refunds', 'list_disputes', 'create_refund'],
    authType: 'apikey',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'payment',
    description: '在线支付/订阅（官方 remote，RAK 按工具限权）'
  },
  {
    id: 'paypal',
    name: 'PayPal',
    source: 'official',
    // 官方 Agent Toolkit（mcp.paypal.com，orders/invoices/disputes/refunds + 物流跟踪）
    sourceUrl: 'https://developer.paypal.com/ai-tools/toolkit',
    transport: 'http',
    iconSource: SIMPLE_ICON_SOURCE('SiPaypal'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_orders', 'get_order', 'capture_order', 'refund_payment', 'list_disputes'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'payment',
    description: '在线支付/收款（官方 Agent Toolkit）'
  },
  // 财务（1）：QuickBooks
  {
    id: 'quickbooks',
    name: 'QuickBooks',
    source: 'official',
    // 官方 remote ai-inc.quickbooks.intuit.com/v1/mcp（OAuth，Streamable HTTP）
    sourceUrl: 'https://mcpservers.org/remote-mcp-servers/quickbooks',
    transport: 'sse',
    iconSource: SIMPLE_ICON_SOURCE('SiQuickbooks'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_invoices', 'get_invoice', 'create_invoice', 'list_accounts'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'CC0-1.0',
    category: 'finance',
    description: '小企业记账/开票（官方 remote）'
  },
  // 数据（2）：FastMoss / Seller Labs
  {
    id: 'fastmoss',
    name: 'FastMoss',
    source: 'official',
    // 官方 FastMoss MCP（API key，60 秒接入；TikTok Shop 市场数据）
    sourceUrl: 'https://fastmoss.com/blog/mcp-for-ecommerce-explained-what-it-is-the-best-mcp-servers-for-tiktok-shop-sellers-2026',
    transport: 'http',
    iconSource: MONOGRAM('F', 'https://fastmoss.com', 'Simple Icons 未收录 FastMoss → monogram 受控降级'),
    scopeGroup: 'read',
    toolsInclude: ['search_products', 'get_product_data', 'get_creator_data', 'get_market_data'],
    authType: 'apikey',
    securityTier: 'L0',
    license: 'monogram-brand-policy',
    category: 'data',
    description: 'TikTok Shop 市场数据（选品/竞品/达人，官方）'
  },
  {
    id: 'seller-labs',
    name: 'Seller Labs',
    source: 'official',
    // 商业服务 MCP（Amazon 业务分析，非免费官方；需求面 D2 实证）
    sourceUrl: 'https://chatforest.com/guides/best-ecommerce-mcp-servers',
    transport: 'http',
    iconSource: MONOGRAM('L', 'https://sellerlabs.com', 'Simple Icons 未收录 Seller Labs → monogram 受控降级'),
    scopeGroup: 'read',
    toolsInclude: ['get_sales_analytics', 'get_ad_analytics', 'get_product_performance'],
    authType: 'oauth',
    securityTier: 'L0',
    license: 'monogram-brand-policy',
    category: 'data',
    description: 'Amazon 商业分析（商业订阅服务）'
  },
  // ── 社区合格 3（无官方替代、R2 活跃、R3 工具面匹配、无已知严重 CVE）────────────
  {
    id: 'etsy',
    name: 'Etsy',
    source: 'community',
    // 社区 aserper/etsy-mcp（37 tools，OAuth2+PKCE，2026-04 活跃；Etsy 无官方 MCP）
    sourceUrl: 'https://github.com/aserper/etsy-mcp',
    transport: 'stdio',
    iconSource: SIMPLE_ICON_SOURCE('SiEtsy'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_products', 'get_product', 'update_listing', 'create_listing', 'list_orders', 'get_order', 'list_inventory', 'get_reviews'],
    authType: 'oauth',
    securityTier: 'L2',
    license: 'CC0-1.0',
    category: 'ecommerce',
    description: '手作/创意品类销售（社区 37 tools；L2 只读默认）'
  },
  {
    id: 'odoo',
    name: 'Odoo',
    source: 'community',
    // 社区 ivnvxd/mcp-server-odoo（259★，MPL-2.0，全模型 CRUD；Odoo 无官方 MCP）
    sourceUrl: 'https://github.com/ivnvxd/mcp-server-odoo',
    transport: 'stdio',
    iconSource: SIMPLE_ICON_SOURCE('SiOdoo'),
    scopeGroup: 'readwrite',
    toolsInclude: ['list_orders', 'get_order', 'list_products', 'get_product', 'update_product', 'create_product', 'list_inventory'],
    authType: 'apikey',
    securityTier: 'L2',
    license: 'MPL-2.0',
    category: 'finance',
    description: '开源 ERP（社区 259★；L2 只读默认）'
  },
  {
    id: 'netsuite',
    name: 'NetSuite',
    source: 'community',
    // 社区桥 dsvantien/netsuite-mcp-server（SuiteQL/Reports/Saved Searches，OAuth2+PKCE；
    // NetSuite 官方仅 AI Connector SuiteApp 非 MCP）
    sourceUrl: 'https://github.com/dsvantien/netsuite-mcp-server',
    transport: 'stdio',
    // Simple Icons 13.11.1 未收录 NetSuite（全包 grep 0）→ monogram 受控降级
    iconSource: MONOGRAM('N', 'https://www.netsuite.com', 'Simple Icons 未收录 NetSuite → monogram 受控降级'),
    scopeGroup: 'read',
    toolsInclude: ['search_records', 'get_record', 'run_saved_search', 'get_report'],
    authType: 'oauth',
    securityTier: 'L2',
    license: 'CC0-1.0',
    category: 'finance',
    description: '企业 ERP（社区桥 7+ tools；L2 只读默认）'
  }
]

// ---------------------------------------------------------------------------
// Schema 校验（机器可断言：25 项全过）
// ---------------------------------------------------------------------------

const MCP_TRANSPORTS = ['stdio', 'http', 'sse'] as const
const MCP_AUTH_TYPES = ['oauth', 'apikey', 'none'] as const
const MCP_TIERS = ['L0', 'L1', 'L2', 'L3'] as const
const MCP_CATEGORIES = ['ecommerce', 'ads', 'marketing', 'support', 'logistics', 'payment', 'finance', 'data'] as const

/** 单项 manifest 校验（契约 §3.1：字段合法 + sourceUrl 非空 + toolsInclude 非空）。 */
export function validateMcpCatalogItem(input: unknown): input is McpCatalogItem {
  if (!input || typeof input !== 'object') {
    return false
  }

  const m = input as Record<string, unknown>

  const validEnum = (value: unknown, allowed: readonly string[]): value is string =>
    typeof value === 'string' && allowed.includes(value)

  return (
    typeof m.id === 'string' &&
    m.id.length > 0 &&
    /^[a-z0-9-]+$/.test(m.id) &&
    typeof m.name === 'string' &&
    m.name.length > 0 &&
    validEnum(m.source, ['official', 'community']) &&
    typeof m.sourceUrl === 'string' &&
    m.sourceUrl.length > 0 &&
    // sourceUrl 必须可回查（http(s) 来源，竞标报告 R6 口径）
    /^https?:\/\//.test(m.sourceUrl) &&
    validEnum(m.transport, MCP_TRANSPORTS) &&
    (m.iconSource === undefined || m.iconSource !== null) &&
    typeof m.iconSource === 'object' &&
    validEnum(m.scopeGroup, ['read', 'readwrite']) &&
    (m.region === undefined || typeof m.region === 'string') &&
    Array.isArray(m.toolsInclude) &&
    m.toolsInclude.length > 0 &&
    m.toolsInclude.every(t => typeof t === 'string' && t.length > 0) &&
    validEnum(m.authType, MCP_AUTH_TYPES) &&
    validEnum(m.securityTier, MCP_TIERS) &&
    typeof m.license === 'string' &&
    m.license.length > 0 &&
    validEnum(m.category, MCP_CATEGORIES) &&
    typeof m.description === 'string' &&
    m.description.length > 0
  )
}

/** 目录全量校验（id 唯一 + 每项合法；机器可断言：25 项全过）。 */
export function validateMcpCatalog(items: McpCatalogItem[]): boolean {
  if (items.length === 0) {
    return false
  }

  const ids = new Set(items.map(item => item.id))

  return ids.size === items.length && items.every(validateMcpCatalogItem)
}

// ---------------------------------------------------------------------------
// 目录查询与统计
// ---------------------------------------------------------------------------

/** 按 id 取目录项（未命中返回 null）。 */
export function getMcpCatalogItem(id: string): McpCatalogItem | null {
  return MCP_CATALOG_ITEMS.find(item => item.id === id) ?? null
}

/** 目录全量（只读快照）。 */
export function listMcpCatalog(): McpCatalogItem[] {
  return MCP_CATALOG_ITEMS
}

export interface McpCatalogStats {
  total: number
  official: number
  community: number
  /** 安全分级计数（L0/L1/L2/L3） */
  byTier: Record<McpSecurityTier, number>
  /** 分类计数 */
  byCategory: Record<McpCatalogCategory, number>
}

/** 目录统计（官方/社区/分级/分类；市场区块「N 项可用」口径）。 */
export function mcpCatalogStats(items: McpCatalogItem[] = MCP_CATALOG_ITEMS): McpCatalogStats {
  const byTier: McpCatalogStats['byTier'] = { L0: 0, L1: 0, L2: 0, L3: 0 }

  const byCategory: Record<McpCatalogCategory, number> = {
    ecommerce: 0,
    ads: 0,
    marketing: 0,
    support: 0,
    logistics: 0,
    payment: 0,
    finance: 0,
    data: 0
  }

  let official = 0
  let community = 0

  for (const item of items) {
    if (item.source === 'official') {
      official += 1
    } else {
      community += 1
    }

    byTier[item.securityTier] += 1
    byCategory[item.category] += 1
  }

  return { total: items.length, official, community, byTier, byCategory }
}

/**
 * 搜索过滤（市场区块客户端过滤；目录条目量级 ≤ 数百，无需后端检索服务——
 * 技术面 §3.4 口径）。匹配字段：name（工具名）与 id（厂商/平台关键字），大小写不敏感。
 */
export function filterMcpCatalog(query: string, items: McpCatalogItem[] = MCP_CATALOG_ITEMS): McpCatalogItem[] {
  const q = query.trim().toLowerCase()

  if (!q) {
    return items
  }

  return items.filter(
    item => item.name.toLowerCase().includes(q) || item.id.toLowerCase().includes(q) || item.category.includes(q)
  )
}

// ---------------------------------------------------------------------------
// E2.4 v0.3：安装状态持久化（mock 闭环——不实际安装/连接外部 server）
// 复用 mcp-connector-registry SkillBinding 的 localStorage 持久化模式
// （非敏感数据；token 等敏感数据走 secrets 桥，不在此处）。
// ---------------------------------------------------------------------------

const INSTALLED_MARKET_KEY = 'bosimao:mcp-market:installed'

function readInstalledIds(): string[] {
  if (typeof localStorage === 'undefined') {
    return []
  }

  try {
    const raw = localStorage.getItem(INSTALLED_MARKET_KEY)

    if (!raw) {
      return []
    }

    const parsed = JSON.parse(raw) as unknown

    if (!Array.isArray(parsed)) {
      return []
    }

    // 只保留目录内真实存在的 id（防脏数据/越界 id 进入已安装列表）
    return parsed.filter(
      (id): id is string => typeof id === 'string' && MCP_CATALOG_ITEMS.some(item => item.id === id)
    )
  } catch {
    return []
  }
}

function writeInstalledIds(ids: string[]): void {
  if (typeof localStorage === 'undefined') {
    return
  }

  localStorage.setItem(INSTALLED_MARKET_KEY, JSON.stringify(ids))
}

/** 读取已安装目录项 id 列表（持久化；按目录顺序稳定返回）。 */
export function loadInstalledMarketItems(items: McpCatalogItem[] = MCP_CATALOG_ITEMS): string[] {
  const stored = new Set(readInstalledIds())
  const ordered: string[] = []

  for (const item of items) {
    if (stored.has(item.id)) {
      ordered.push(item.id)
    }
  }

  return ordered
}

/** 标记目录项为已安装（持久化；返回更新后的列表）。 */
export function markMarketItemInstalled(id: string): string[] {
  if (!MCP_CATALOG_ITEMS.some(item => item.id === id)) {
    return loadInstalledMarketItems()
  }

  const next = loadInstalledMarketItems()

  if (!next.includes(id)) {
    next.push(id)
    writeInstalledIds(next)
  }

  return next
}

/** 目录项是否已安装。 */
export function isMarketItemInstalled(id: string): boolean {
  return loadInstalledMarketItems().includes(id)
}
