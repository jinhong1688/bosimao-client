/**
 * connector-platform-icon.tsx（E2.2 新增，v1.3 图标决策落地）
 *
 * 连接器平台图标（PlatformIcon）：Simple Icons 官方品牌字形优先，未覆盖平台走
 * 官方资源（<img>）或 monogram 受控降级。
 *
 * 铁律（任务卡 §3.3）：
 * - 静态映射表命名导入 Si* 组件（禁字符串动态 import——tree-shake + TS 类型安全）
 * - 禁子路径导入（实测 ERR_MODULE_NOT_FOUND）
 * - 禁自创首字母作为图标方案（v1.3 Owner 批评修正点）；monogram 仅限官方库/资源
 *   均缺失平台的受控降级（iconSource.reason 标注可审计）
 */
import {
  SiAlibabadotcom,
  SiEbay,
  SiGoogleads,
  SiPaypal,
  SiShopify,
  SiStripe,
  SiTaobao,
  SiTiktok
} from '@icons-pack/react-simple-icons'
import type { ComponentType, SVGProps } from 'react'

import type { ConnectorIconSource } from '@/lib/mcp-connector-registry'
import { platformIconPath } from '@/lib/mcp-connector-registry'
import { cn } from '@/lib/utils'

/** Simple Icons 组件类型（size/color/title + 标准 SVG props）。 */
type SimpleIconComponent = ComponentType<SVGProps<SVGSVGElement> & { size?: number | string; color?: string; title?: string }>

/**
 * 静态映射表：platform → Simple Icons 组件（命名导入，禁动态 import）。
 * 组件存在性已实测（@icons-pack/react-simple-icons@13.11.1，调研全量扫描）。
 */
export const SIMPLE_ICON_COMPONENTS: Record<string, SimpleIconComponent> = {
  shopify: SiShopify,
  taobao: SiTaobao,
  'tiktok-shop': SiTiktok,
  ebay: SiEbay,
  alibaba: SiAlibabadotcom,
  'google-ads': SiGoogleads,
  stripe: SiStripe,
  paypal: SiPaypal
}

export interface PlatformIconProps {
  /** 平台 key（registry 平台标识） */
  platform: string
  /** 图标来源（manifest.iconSource；未接平台传 UPCOMING_ICON_SOURCES） */
  iconSource: ConnectorIconSource
  /** 是否已连接（点亮态：品牌色 + 主色描边） */
  connected?: boolean
  /** 是否未接灰占位（灰态渲染） */
  upcoming?: boolean
  /** 图标尺寸（px；默认 20，容器 24px 内渲染） */
  size?: number
  className?: string
}

/**
 * 平台图标渲染（E2.2 v0.1）：
 * - simple-icons：命名导入组件（currentColor 继承，品牌色由 CSS data-platform 控制）
 * - official：官方资源 <img>（platformIconPath 垫片：assets/connectors/<platform>-official.svg）
 * - monogram：受控降级字母（仅官方库/资源均缺失平台，aria-hidden 不承载可读性）
 * 一律 aria-hidden（可访问性：平台名文本承载可读性，延续 connectors.tsx 现状）。
 */
export function PlatformIcon({
  platform,
  iconSource,
  connected = false,
  upcoming = false,
  size = 20,
  className
}: PlatformIconProps) {
  const classes = cn(
    'e2-shop-scene__icon',
    upcoming && 'e2-shop-scene__icon--upcoming',
    connected && 'e2-shop-scene__icon--connected',
    className
  )

  if (iconSource.source === 'simple-icons') {
    const Icon = SIMPLE_ICON_COMPONENTS[platform]

    if (!Icon) {
      return null
    }

    return (
      <span aria-hidden="true" className={classes} data-connected={connected} data-platform={platform}>
        {/* title 置空：Simple Icons 组件默认渲染 <title>品牌名</title>，与平台名文本
            （.e2-shop-scene__platform）重复；图标 aria-hidden，可读性由平台名承载 */}
        <Icon size={size} title="" />
      </span>
    )
  }

  if (iconSource.source === 'official') {
    return (
      <span aria-hidden="true" className={classes} data-connected={connected} data-platform={platform}>
        <img
          alt=""
          className="e2-shop-scene__icon-img"
          draggable={false}
          src={platformIconPath(iconSource.name)}
          style={{ width: size, height: size }}
        />
      </span>
    )
  }

  // monogram 受控降级（iconSource.reason 已标注原因，可审计）
  return (
    <span aria-hidden="true" className={classes} data-connected={connected} data-platform={platform}>
      {iconSource.name}
    </span>
  )
}
