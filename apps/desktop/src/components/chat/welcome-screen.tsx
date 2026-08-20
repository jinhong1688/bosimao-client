/**
 * welcome-screen.tsx — E1 I4 欢迎页主体（S5 空会话态）
 *
 * 构成（A-spec §3.5 + 卡 §8 裁决）：
 *   1. 品牌 hero：logo（--bosimao-logo-size token，T10.2 定稿 6.5rem）+ wordmark「波斯猫」
 *   2. 快捷入口 4 卡：新建会话 / 连接平台 / 添加员工 / 知识库（数据驱动）
 *   3. 主提示语（intro-copy.jsonl，intro.tsx 解析后传入）
 *   4. 版本号（window.bosimao.getVersion()，异步失败隐藏）
 *   5. 品牌句「波斯猫 AI · 为电商经营打造的 AI 员工团队」
 *
 * 兼容红线：Intro 组件签名/导出不变（thread/index.tsx 与 streaming.test.tsx 兼容），
 * 本组件由 intro.tsx 委托渲染。
 */
import { useEffect, useState } from 'react'

import { Card } from '@/components/ui/card'
import { useI18n } from '@/i18n'

/** 解析点号 i18n 键（'intro.quickNew' → t.intro.quickNew）——t 为嵌套对象。 */
const getI18n = (t: unknown, key: string): string => {
  const v = key.split('.').reduce<unknown>((acc, k) =>
    (acc == null ? acc : (acc as Record<string, unknown>)[k]), t)
  return typeof v === 'string' ? v : ''
}

import { WELCOME_FEATURES } from './welcome-features'

const WORDMARK = '波斯猫'

/** logo 资产路径：dev/build/打包均解析（现状 intro.tsx 同模式） */
const assetPath = (path: string) => `${import.meta.env.BASE_URL}${path.replace(/^\/+/, '')}`

export interface WelcomeScreenProps {
  /** 主提示语（intro-copy.jsonl 解析结果，现状语义） */
  copy: {
    headline: string
    body: string
  }
}

export function WelcomeScreen({ copy }: WelcomeScreenProps) {
  const { t } = useI18n()
  const [appVersion, setAppVersion] = useState<string | null>(null)

  useEffect(() => {
    let cancelled = false

    // 版本号异步获取（preload 暴露 hermesDesktop.getVersion → IPC hermes:version）；
    // 失败/不可用则隐藏（B-tech §3.2 失败模式）
    window.hermesDesktop
      ?.getVersion()
      .then((info: { appVersion: string }) => {
        if (!cancelled) {
          setAppVersion(info.appVersion)
        }
      })
      .catch(() => {
        if (!cancelled) {
          setAppVersion(null)
        }
      })

    return () => {
      cancelled = true
    }
  }, [])

  return (
    <div
      className="flex w-full min-w-0 flex-col items-center justify-center gap-5 overflow-y-auto px-4 py-6 text-center sm:px-6 lg:px-8"
      data-slot="aui_intro"
    >
      {/* 品牌 hero */}
      <div className="flex w-full min-w-0 flex-col items-center">
        <img
          alt=""
          aria-hidden="true"
          className="mb-3 object-contain drop-shadow-[0_4px_16px_var(--brand-logo-glow-weak)]"
          src={assetPath('assets/bosimao-logo.png')}
          style={{ width: 'var(--bosimao-logo-size)', height: 'var(--bosimao-logo-size)' }}
        />
        <p
          aria-label={WORDMARK}
          className="mb-1 w-fit font-['Collapse'] text-sm font-semibold tracking-[0.12em] text-muted-foreground"
          style={{ fontSize: '0.95rem' }}
        >
          <span>{WORDMARK}</span>
        </p>

        <p className="m-0 max-w-xl text-center text-base leading-normal tracking-tight text-foreground">
          {copy.body}
        </p>
      </div>

      {/* 快捷入口 4 卡（点击跳现有路由；键盘可达；focus-visible 品牌描边）
          用原生 <a href="#/route"> 而非 useNavigate：应用为 HashRouter，
          hash 链接原生触发路由切换；且不依赖 Router context（兼容
          thread/index.tsx 无 Router 包装的测试 harness 环境） */}
      <div
        aria-label={t.intro.quickNew}
        className="grid w-full max-w-3xl grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4"
        role="list"
      >
        {WELCOME_FEATURES.map(feature => (
          <Card
            className="group gap-2 rounded-lg border-(--ui-stroke-secondary) bg-card py-4 shadow-none transition-all duration-300 outline-none hover:-translate-y-0.5 hover:shadow-[var(--shadow-overlay)] focus-within:border-primary focus-within:ring-2 focus-within:ring-ring/50"
            data-feature-id={feature.id}
            key={feature.id}
            role="listitem"
          >
            <a
              aria-label={getI18n(t, feature.titleKey)}
              className="flex w-full cursor-pointer flex-col items-center gap-2 rounded-md px-3 py-2 outline-none"
              data-testid={`welcome-feature-${feature.id}`}
              href={`#${feature.route}`}
            >
              <feature.icon aria-hidden="true" className="size-5 text-(--theme-primary)" strokeWidth={1.75} />
              <span className="text-sm font-semibold text-foreground">
                {getI18n(t, feature.titleKey)}
              </span>
              <span className="text-xs leading-snug text-muted-foreground">
                {getI18n(t, feature.descKey)}
              </span>
            </a>
          </Card>
        ))}
      </div>

      {/* 品牌句 + 版本号 + 帮助/客服入口（E1-v0.8.3 AC-S3；URL 产品级占位，PM 定稿后替换） */}
      <footer className="flex flex-col items-center gap-1">
        <p className="text-xs text-muted-foreground">{t.intro.brandline}</p>
        <div className="flex items-center gap-3">
          {/* PLACEHOLDER - PM: 帮助文档/联系客服 URL 待产品定稿 */}
          <a
            className="text-xs text-muted-foreground underline-offset-2 hover:underline"
            href="https://bosimao.ai/docs"
            rel="noreferrer"
            target="_blank"
          >
            {t.boot.failure.helpDocs}
          </a>
          <span aria-hidden="true" className="text-xs text-muted-foreground/50">
            ·
          </span>
          <a
            className="text-xs text-muted-foreground underline-offset-2 hover:underline"
            href="mailto:support@bosimao.ai"
          >
            {t.boot.failure.contactSupport}
          </a>
        </div>
        {appVersion ? (
          <p className="font-mono text-[0.64rem] tracking-[0.2em] text-muted-foreground/70">
            Bosimao Desktop v{appVersion}
          </p>
        ) : null}
      </footer>
    </div>
  )
}
