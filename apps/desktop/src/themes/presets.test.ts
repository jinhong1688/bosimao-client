import { describe, expect, it } from 'vitest'

import { BUILTIN_THEME_LIST, DEFAULT_TYPOGRAPHY, EMOJI_FALLBACK } from './presets'

// #40364: none of the UI text/mono fonts carry emoji glyphs, so every font
// stack must end with a color-emoji fallback or emoji render as tofu on
// platforms whose default font lacks them (e.g. Linux).
describe('theme typography emoji fallback (#40364)', () => {
  const stacks: Array<[string, string]> = [
    ['DEFAULT_TYPOGRAPHY.fontSans', DEFAULT_TYPOGRAPHY.fontSans],
    ['DEFAULT_TYPOGRAPHY.fontMono', DEFAULT_TYPOGRAPHY.fontMono],
    // A theme may override only fontMono (fontSans then falls back to the
    // default, which already carries the emoji stack), so skip undefined.
    ...BUILTIN_THEME_LIST.flatMap(theme =>
      (
        [
          [`${theme.name}.fontSans`, theme.typography?.fontSans],
          [`${theme.name}.fontMono`, theme.typography?.fontMono]
        ] as Array<[string, string | undefined]>
      ).filter((entry): entry is [string, string] => typeof entry[1] === 'string')
    )
  ]

  it.each(stacks)('%s includes a color-emoji font', (_label, stack) => {
    expect(stack).toMatch(/Apple Color Emoji|Segoe UI Emoji|Noto Color Emoji|(^|,\s*)emoji\b/)
  })

  it('EMOJI_FALLBACK lists the major platform emoji fonts', () => {
    expect(EMOJI_FALLBACK).toContain('Apple Color Emoji')
    expect(EMOJI_FALLBACK).toContain('Segoe UI Emoji')
    expect(EMOJI_FALLBACK).toContain('Noto Color Emoji')
  })
})

import { contrastRatio } from './color'
import { nousTheme } from './presets'

// K1 design-upgrade guard: the canonical Nous theme must keep WCAG AA contrast
// (>= 4.5:1) on the load-bearing text/surface pairs in BOTH modes.
describe('nousTheme WCAG AA contrast (K1)', () => {
  const pairs: Array<[string, string, string]> = [
    ['light foreground/background', nousTheme.colors.foreground, nousTheme.colors.background],
    ['light mutedForeground/background', nousTheme.colors.mutedForeground, nousTheme.colors.background],
    ['light mutedForeground/card', nousTheme.colors.mutedForeground, nousTheme.colors.card],
    ['light destructive/destructiveForeground', nousTheme.colors.destructiveForeground, nousTheme.colors.destructive],
    ['dark foreground/background', nousTheme.darkColors!.foreground, nousTheme.darkColors!.background],
    ['dark cardForeground/card', nousTheme.darkColors!.cardForeground, nousTheme.darkColors!.card],
    ['dark mutedForeground/card', nousTheme.darkColors!.mutedForeground, nousTheme.darkColors!.card],
    ['dark secondaryForeground/secondary', nousTheme.darkColors!.secondaryForeground, nousTheme.darkColors!.secondary],
    ['dark accentForeground/accent', nousTheme.darkColors!.accentForeground, nousTheme.darkColors!.accent],
    ['dark destructive/destructiveForeground', nousTheme.darkColors!.destructiveForeground, nousTheme.darkColors!.destructive]
  ]

  it.each(pairs)('%s meets AA (>= 4.5:1)', (_label, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5)
  })

  // Primary is a UI-component accent (buttons/focus/rings), not body text:
  // teal-target-map 2026-08-14 pins it at #10a37f with a documented 3.20:1 vs
  // white, and the §5 hard constraint is 对白 >= 3.0 for UI 主强调 (text
  // >= 4.5 is served by the deep #0d6b50 link/title color). So the primary
  // pair clears the 3.0 UI bar rather than the 4.5 text bar.
  const uiPairs: Array<[string, string, string]> = [
    ['light primary/primaryForeground', nousTheme.colors.primaryForeground, nousTheme.colors.primary],
    ['dark primary/primaryForeground', nousTheme.darkColors!.primaryForeground, nousTheme.darkColors!.primary]
  ]

  it.each(uiPairs)('%s meets UI-component contrast (>= 3.0:1)', (_label, fg, bg) => {
    expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(3.0)
  })

  it('keeps the Bosimao teal brand accent as the primary identity', () => {
    expect(nousTheme.colors.primary).toBe('#10A37F')
    expect(nousTheme.darkColors!.midground).toBe('#2BD4A8')
  })
})