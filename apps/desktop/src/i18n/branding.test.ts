import { describe, expect, it } from 'vitest'

import { TRANSLATIONS } from './catalog'
import { DEFAULT_LOCALE, normalizeLocale } from './languages'
import { getRuntimeI18nLocale, setRuntimeI18nLocale, translateNow } from './runtime'

function collectStrings(value: unknown, out: string[] = []): string[] {
  if (typeof value === 'string') {
    out.push(value)
  } else if (typeof value === 'function') {
    // Function translations: sample a handful of common arities.
    try {
      out.push(value('1', '2', '3') as string)
    } catch {
      // Signature mismatch — skip; string leaves are the primary surface.
    }
  } else if (Array.isArray(value)) {
    value.forEach(item => collectStrings(item, out))
  } else if (value && typeof value === 'object') {
    Object.values(value).forEach(item => collectStrings(item, out))
  }

  return out
}

// T1: the customer desktop must not expose the Hermes brand; the default UI
// language is Simplified Chinese, and the translations that ship must not
// contain the old brand name in user-visible copy.
describe('branding + Chinese default (T1)', () => {
  it('defaults the UI locale to Simplified Chinese (zh-CN)', () => {
    expect(DEFAULT_LOCALE).toBe('zh')
    expect(normalizeLocale(null)).toBe('zh')
    expect(normalizeLocale('')).toBe('zh')
    expect(normalizeLocale('zh-CN')).toBe('zh')
  })

  it('ships zh + en translations without user-visible Hermes branding', () => {
    for (const locale of ['zh', 'en'] as const) {
      const strings = collectStrings(TRANSLATIONS[locale])
      const branded = strings.filter(text => /\bHermes\b/.test(text))
      expect(branded, `${locale} translations still contain Hermes`).toEqual([])
    }
  })

  it('shows the Bosimao name in the status-bar version copy', () => {
    expect(translateNow('shell.statusbar.desktopVersion', '0.1.0')).toContain('Bosimao')
    expect(translateNow('shell.statusbar.desktopVersion', '0.1.0')).not.toContain('Hermes')
  })

  it('keeps the default-locale boot copy in Chinese', () => {
    // A-spec 附录 A 键表：boot.ready -> 波斯猫 AI 桌面版已就绪（E1 文案升级）
    expect(translateNow('boot.ready')).toBe('波斯猫 AI 桌面版已就绪')
    expect(translateNow('boot.ready')).not.toContain('Hermes')
  })
})
