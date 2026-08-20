/**
 * connectors-contrast.test.ts — Token audit #19 / V1 §6.3-3 guard.
 *
 * Every platform chip in connectors.css must carry a foreground that clears
 * WCAG AA (>= 4.5:1) against its brand background. The previous white-on-orange
 * Amazon/Shopify chips measured 2.14:1 (P0, flagged in V0 audit §6).
 *
 * The platform brand hexes are the sanctioned platform color table
 * (simpleicons.org), so the chip BACKGROUND stays the brand color; only the
 * foreground is per-platform tuned. This test parses the CSS directly so a
 * future platform addition or hue tweak cannot silently regress contrast.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

import { describe, expect, it } from 'vitest'

import { contrastRatio } from '../../themes/color'

const css = readFileSync(resolve(import.meta.dirname, './connectors.css'), 'utf8')

interface PlatformPair {
  platform: string
  fg: string
  bg: string
}

/** Parse `[data-platform='X'] { color: …; background-color: …; }` blocks. */
function extractPlatformPairs(source: string): PlatformPair[] {
  const rules = source.matchAll(/\[data-platform='([^']+)'\]\s*\{([^}]*)\}/g)
  const pairs: PlatformPair[] = []

  for (const match of rules) {
    const platform = match[1]
    const body = match[2]
    const fgMatch = body.match(/color:\s*(#[0-9a-fA-F]{3,8});/)
    const bgMatch = body.match(/background-color:\s*(#[0-9a-fA-F]{3,8});/)

    if (!fgMatch || !bgMatch) {
      continue
    }

    // Expand #rgb shorthand so contrastRatio (6-digit only) can consume it.
    const expand = (hex: string): string =>
      hex.length === 4 ? `#${hex.slice(1).split('').map(ch => ch + ch).join('')}` : hex

    pairs.push({ platform, fg: expand(fgMatch[1]), bg: expand(bgMatch[1]) })
  }

  return pairs
}

describe('connectors platform chip contrast (Token audit #19)', () => {
  const pairs = extractPlatformPairs(css)

  it('defines a color + background pair for every connected platform', () => {
    // All 12 connected platforms must resolve a fg/bg pair (upcoming/gray
    // placeholders use --upcoming var() and are intentionally skipped).
    expect(pairs.map(p => p.platform).sort()).toEqual(
      [
        'alibaba',
        'amazon',
        'dingtalk',
        'ebay',
        'google-ads',
        'paypal',
        'pdd',
        'shopify',
        'stripe',
        'taobao',
        'tiktok-shop',
        'wecom'
      ].sort()
    )
  })

  it.each(pairs.map(p => [p.platform, p] as const))(
    '%s chip fg/bg clears WCAG AA (>= 4.5:1)',
    (_platform, pair) => {
      const ratio = contrastRatio(pair.fg, pair.bg)
      expect(ratio, `${pair.fg} on ${pair.bg} is ${ratio.toFixed(2)}:1`).toBeGreaterThanOrEqual(4.5)
    }
  )
})
