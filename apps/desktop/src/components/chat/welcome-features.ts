/**
 * welcome-features.ts — E1 I4 欢迎页快捷入口数据（4 卡，卡 §8 裁决）
 *
 * 4 张卡片：新建会话 / 连接平台 / 添加员工 / 知识库
 * route 复用现有路由（A-spec §10.3）：
 *   - 新建会话 → `/`（会话区）
 *   - 连接平台 → `/bosimao/connectors`（连接器中心）
 *   - 添加员工 → `/bosimao/employees`（员工管理）
 *   - 知识库   → `/bosimao/knowledge`（知识库）
 *
 * 数据驱动：welcome-screen.tsx 只消费本常量，测试友好。
 * 图标：Tabler 直接导入（不改 src/lib/icons.ts——白名单外）。
 */
import { IconLibrary, IconMessageCircle, IconPlug, IconUsers } from '@tabler/icons-react'

import type { IconComponent } from '@/lib/icons'

export interface WelcomeFeature {
  /** 卡片唯一 id（用于测试断言 data-feature-id） */
  id: 'new-session' | 'connect' | 'employees' | 'knowledge'
  /** 标题（i18n 键名，渲染时经 t() 取文案） */
  titleKey: string
  /** 一行说明（i18n 键名） */
  descKey: string
  /** 跳转路由（复用现有路由，不新建路由框架） */
  route: string
  icon: IconComponent
}

export const WELCOME_FEATURES: WelcomeFeature[] = [
  {
    id: 'new-session',
    titleKey: 'intro.quickNew',
    descKey: 'intro.quickNewDesc',
    route: '/',
    icon: IconMessageCircle
  },
  {
    id: 'connect',
    titleKey: 'intro.quickConnect',
    descKey: 'intro.quickConnectDesc',
    route: '/bosimao/connectors',
    icon: IconPlug
  },
  {
    id: 'employees',
    titleKey: 'intro.quickEmployee',
    descKey: 'intro.quickEmployeeDesc',
    route: '/bosimao/employees',
    icon: IconUsers
  },
  {
    id: 'knowledge',
    titleKey: 'intro.quickKnowledge',
    descKey: 'intro.quickKnowledgeDesc',
    route: '/bosimao/knowledge',
    icon: IconLibrary
  }
]

/** 品牌句（i18n 键）——「波斯猫 AI · 为电商经营打造的 AI 员工团队」 */
export const BRANDLINE_KEY = 'intro.brandline'
