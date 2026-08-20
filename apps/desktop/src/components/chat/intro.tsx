import { useState } from 'react'

import { capitalize, normalize } from '@/lib/text'

import introCopyJsonl from './intro-copy.jsonl?raw'
import { WelcomeScreen } from './welcome-screen'

type IntroCopy = {
  headline: string
  body: string
}

type IntroCopyRecord = IntroCopy & {
  personality: string
}

export type IntroProps = {
  personality?: string
  seed?: number
}

const NEUTRAL_PERSONALITIES = new Set(['', 'default', 'none', 'neutral'])

const FALLBACK_COPY: IntroCopy[] = [
  {
    headline: '今天要推进什么？',
    body: '发送 bug、分支、计划或粗略想法。我会先检查仓库，再把它变成下一步具体行动。'
  },
  {
    headline: '有什么想法？',
    body: '把代码、问题或卡住的部分发给我。我会先了解情况再动手。'
  },
  {
    headline: '想让我看什么？',
    body: '发送任务、失败路径或半成品计划。我会帮你把它变成行动。'
  },
  {
    headline: '我们从哪里开始？',
    body: '带上问题、目标或文件。我会先检查，然后给出具体的下一步。'
  },
  {
    headline: '有什么需要关注的？',
    body: '把你掌握的背景发给我。我会帮你梳理成计划或修复方案。'
  }
]

function normalizeKey(value?: string): string {
  return normalize(value)
}

function titleize(value: string): string {
  return value
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map(capitalize)
    .join(' ')
}

function isIntroCopyRecord(value: unknown): value is IntroCopyRecord {
  if (!value || typeof value !== 'object') {
    return false
  }

  const record = value as Record<string, unknown>

  return (
    typeof record.personality === 'string' &&
    typeof record.headline === 'string' &&
    typeof record.body === 'string' &&
    Boolean(record.personality.trim()) &&
    Boolean(record.headline.trim()) &&
    Boolean(record.body.trim())
  )
}

function parseIntroCopy(raw: string): Record<string, IntroCopy[]> {
  const byPersonality: Record<string, IntroCopy[]> = {}

  for (const line of raw.split(/\r?\n/)) {
    const trimmed = line.trim()

    if (!trimmed) {
      continue
    }

    try {
      const parsed: unknown = JSON.parse(trimmed)

      if (!isIntroCopyRecord(parsed)) {
        continue
      }

      const key = normalizeKey(parsed.personality)
      byPersonality[key] ??= []
      byPersonality[key].push({
        headline: parsed.headline.trim(),
        body: parsed.body.trim()
      })
    } catch {
      // Bad generated copy should not break the whole desktop app.
    }
  }

  return byPersonality
}

const INTRO_COPY_BY_PERSONALITY = parseIntroCopy(introCopyJsonl)

function neutralCopy(): IntroCopy[] {
  return INTRO_COPY_BY_PERSONALITY.none || INTRO_COPY_BY_PERSONALITY.default || FALLBACK_COPY
}

function fallbackCopyForPersonality(personalityKey: string): IntroCopy[] {
  if (NEUTRAL_PERSONALITIES.has(personalityKey)) {
    return neutralCopy()
  }

  const label = titleize(personalityKey)

  return [
    {
      headline: `${label} 模式已开启。我们今天做什么？`,
      body: '发送任务、文件或粗略想法。我会按你配置的风格，把工作落实到这个仓库。'
    },
    {
      headline: `${label} 需要看什么？`,
      body: '带上背景或卡住的部分。我会按你配置的性格来配合。'
    },
    {
      headline: `${label} 模式已就绪。`,
      body: '发送问题、文件或想法。我会遵循你配置的性格。'
    },
    {
      headline: `${label} 想解决什么？`,
      body: '把任务放在这里。我会让工作扎根于仓库。'
    },
    {
      headline: '我们从哪里开始？',
      body: `告诉我背景，我会以 ${label} 模式回答。`
    }
  ]
}

function pickCopy(copies: IntroCopy[], seed = 0): IntroCopy {
  return copies[Math.abs(seed) % copies.length] || FALLBACK_COPY[0]
}

function resolveCopy(personality?: string, seed?: number): IntroCopy {
  const personalityKey = normalizeKey(personality)

  const copies = NEUTRAL_PERSONALITIES.has(personalityKey)
    ? INTRO_COPY_BY_PERSONALITY[personalityKey] || neutralCopy()
    : INTRO_COPY_BY_PERSONALITY[personalityKey] || fallbackCopyForPersonality(personalityKey)

  return pickCopy(copies, seed)
}

/**
 * Intro — 欢迎页壳组件（E1 I4 重构为委托 WelcomeScreen）。
 * 兼容红线：签名/导出/data-slot 不变（thread/index.tsx 与 streaming.test.tsx 依赖）。
 * 品牌 hero / 4 卡 / 品牌句 / 版本号见 WelcomeScreen。
 */
export function Intro({ personality, seed }: IntroProps) {
  const [mountSeed] = useState(() => Math.floor(Math.random() * 100000))
  const copy = resolveCopy(personality, mountSeed + (seed ?? 0))

  return <WelcomeScreen copy={copy} />
}
