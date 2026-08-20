/**
 * mcp-market-card.tsx（E2.4 v0.2 新增）
 *
 * MCP 市场卡片组件：图标/名称/官方社区标注/来源链接/授权形态/安全分级/安装按钮。
 *
 * 契约（任务卡 T02-E2.4 §3 + §4-B）：
 * - 官方/社区徽标（信任信号，防"质量参差"砸招牌——竞标质疑 #1 预案）
 * - 来源链接 sourceUrl 可回查（R6 口径）
 * - 图标复用 ConnectorIconSource 三态（simple-icons 官方字形 / official 资源 / monogram 受控降级）
 *
 * 零术语边界：卡片内禁「MCP/OAuth/Server/transport」术语；授权形态/安全分级用
 * i18n 键区人话化文案（t.connector.market.*），由父组件传入。
 *
 * 本组件为纯展示 + 事件上抛，不 import store/gateway，vitest 可直测。
 */
import {
  SiBigcommerce,
  SiEbay,
  SiEtsy,
  SiGoogleads,
  SiHubspot,
  SiIntercom,
  SiMailchimp,
  SiMeta,
  SiOdoo,
  SiPaypal,
  SiQuickbooks,
  SiShopify,
  SiSquare,
  SiStripe,
  SiTiktok,
  SiWix,
  SiWoo
} from '@icons-pack/react-simple-icons'
import type { ComponentType, SVGProps } from 'react'

import type { ConnectorIconSource } from '@/lib/mcp-connector-registry'
import type { McpCatalogItem } from '@/lib/mcp-market-catalog'
import { cn } from '@/lib/utils'

type SimpleIconComponent = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string; color?: string; title?: string }>

/**
 * 静态映射表：Simple Icons 组件名 → 组件（命名导入，禁动态 import——tree-shake + TS 类型安全）。
 * 组件存在性已实测（@icons-pack/react-simple-icons@13.11.1；Klaviyo/NetSuite/Gorgias/
 * Easyship/FastMoss/Seller Labs/Amazon Ads 未收录 → monogram 受控降级，见 catalog 数据）。
 */
const CATALOG_SIMPLE_ICONS: Record<string, SimpleIconComponent> = {
  SiShopify,
  SiWoo,
  SiBigcommerce,
  SiSquare,
  SiWix,
  SiEbay,
  SiGoogleads,
  SiMeta,
  SiTiktok,
  SiMailchimp,
  SiHubspot,
  SiIntercom,
  SiStripe,
  SiPaypal,
  SiQuickbooks,
  SiEtsy,
  SiOdoo
}

/** 图标渲染（复用三态；simple-icons 映射表未命中/其他来源走官方资源或 monogram 受控降级）。 */
function CatalogIcon({ iconSource, size = 18 }: { iconSource: ConnectorIconSource; size?: number }) {
  if (iconSource.source === 'simple-icons') {
    const Icon = CATALOG_SIMPLE_ICONS[iconSource.name]

    if (Icon) {
      return (
        <span aria-hidden="true" className="e2-mcp-market__icon">
          <Icon size={size} title="" />
        </span>
      )
    }

    // 映射表未命中（catalog 数据与组件映射脱节的防御）：降级渲染首字符
    return (
      <span aria-hidden="true" className="e2-mcp-market__icon">
        {iconSource.name.replace(/^Si/, '').charAt(0)}
      </span>
    )
  }

  if (iconSource.source === 'official') {
    return (
      <span aria-hidden="true" className="e2-mcp-market__icon">
        <img
          alt=""
          className="e2-mcp-market__icon-img"
          draggable={false}
          src={`/assets/connectors/${iconSource.name}.svg`}
          style={{ width: size, height: size }}
        />
      </span>
    )
  }

  // monogram 受控降级（iconSource.reason 已标注原因，可审计）
  return (
    <span aria-hidden="true" className="e2-mcp-market__icon" title={iconSource.reason}>
      {iconSource.name}
    </span>
  )
}

export interface McpMarketCardI18n {
  official: string
  community: string
  installed: string
  install: string
  authorizing: string
  source: string
  authOauth: string
  authApikey: string
  authNone: string
  tierL0: string
  tierL1: string
  tierL2: string
  tierL3: string
  category: Record<string, string>
}

export interface McpMarketCardProps {
  item: McpCatalogItem
  /** 是否已安装（已安装态徽标 + 按钮禁用/文案切换） */
  installed: boolean
  /** 是否授权中（按钮 disabled + 授权中文案） */
  authorizing?: boolean
  /** i18n 键区（t.connector.market.*；测试可注入桩） */
  i18n: McpMarketCardI18n
  /** 安装点击（上抛目录项 id；安装闭环由父组件承接） */
  onInstall: (id: string) => void
  /** 安装/连接失败文案（T-FIX-001：真实接线诚实报错；有值渲染 role=alert 行） */
  error?: string | null
}

/** 安全分级 i18n 文案映射（L0 官方全门 / L1 官方本地 / L2 社区只读 / L3 手工）。 */
export function tierCopy(tier: string, i18n: McpMarketCardI18n): string {
  switch (tier) {
    case 'L0':
      return i18n.tierL0

    case 'L1':
      return i18n.tierL1

    case 'L2':
      return i18n.tierL2

    case 'L3':
      return i18n.tierL3

    default:
      return tier
  }
}

/** 授权形态 i18n 文案映射（人话化）。 */
export function authCopy(authType: string, i18n: McpMarketCardI18n): string {
  switch (authType) {
    case 'oauth':
      return i18n.authOauth

    case 'apikey':
      return i18n.authApikey

    case 'none':
      return i18n.authNone

    default:
      return authType
  }
}

/**
 * MCP 市场卡片（E2.4 v0.2）。
 * 展示：图标 + 名称 + 官方/社区徽标 + 分类/授权/安全分级 + 来源链接 + 安装按钮。
 */
export function McpMarketCard({ item, installed, authorizing = false, i18n, onInstall, error }: McpMarketCardProps) {
  const sourceBadge = item.source === 'official' ? i18n.official : i18n.community

  return (
    <div className="e2-mcp-market__card" data-id={item.id} data-source={item.source}>
      <div className="e2-mcp-market__card-header">
        <div className="e2-mcp-market__brand">
          <CatalogIcon iconSource={item.iconSource} />
          <span className="e2-mcp-market__name">{item.name}</span>
        </div>
        <span className={cn('e2-mcp-market__badge', item.source === 'official' ? 'e2-mcp-market__badge--official' : 'e2-mcp-market__badge--community')}>
          {sourceBadge}
        </span>
      </div>

      <p className="e2-mcp-market__desc">{item.description}</p>

      <div className="e2-mcp-market__meta">
        <span className="e2-mcp-market__chip">{i18n.category[item.category] ?? item.category}</span>
        <span className="e2-mcp-market__chip">{authCopy(item.authType, i18n)}</span>
        <span className="e2-mcp-market__chip">{tierCopy(item.securityTier, i18n)}</span>
        {item.region && item.region !== 'global' && <span className="e2-mcp-market__chip">{item.region}</span>}
      </div>

      <div className="e2-mcp-market__tools" title={item.toolsInclude.join(', ')}>
        {item.toolsInclude.length} 工具
      </div>

      <a
        aria-label={`${i18n.source}: ${item.name}`}
        className="e2-mcp-market__source"
        href={item.sourceUrl}
        rel="noreferrer"
        target="_blank"
      >
        {i18n.source}
      </a>

      {error && (
        <p className="e2-mcp-market__error" role="alert">
          {error}
        </p>
      )}

      <div className="e2-mcp-market__footer">
        {installed ? (
          <span className="e2-mcp-market__badge e2-mcp-market__badge--installed">{i18n.installed}</span>
        ) : (
          <button
            aria-label={`${i18n.install}: ${item.name}`}
            className="e2-mcp-market__install"
            disabled={authorizing}
            onClick={() => onInstall(item.id)}
            type="button"
          >
            {authorizing ? i18n.authorizing : i18n.install}
          </button>
        )}
      </div>
    </div>
  )
}
