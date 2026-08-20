import { describe, expect, it } from 'vitest'

import type { ModelOptionProvider } from '@/types/hermes'

import { buildMainProviderOptions, isProviderReady, withActive } from './model-select-helpers'

describe('model-select-helpers', () => {
  describe('isProviderReady', () => {
    it('is false for undefined or empty provider', () => {
      expect(isProviderReady(undefined)).toBe(false)
      expect(isProviderReady(null as unknown as ModelOptionProvider)).toBe(false)
    })

    it('is true for a provider without explicit authenticated flag', () => {
      // Contract: only authenticated:false with no models marks a provider not
      // ready; a provider that did not declare the flag is treated as ready.
      expect(isProviderReady({ name: 'x', slug: 'x' })).toBe(true)
    })

    it('is true when authenticated is not explicitly false', () => {
      expect(isProviderReady({ name: 'x', slug: 'x', authenticated: true })).toBe(true)
    })

    it('is true for unauthenticated provider that still reports models', () => {
      expect(isProviderReady({ name: 'x', slug: 'x', authenticated: false, models: ['m1'] })).toBe(true)
    })

    it('is false for unauthenticated provider without models', () => {
      expect(isProviderReady({ name: 'x', slug: 'x', authenticated: false, models: [] })).toBe(false)
    })
  })

  describe('withActive', () => {
    it('returns the list unchanged when active model is already present', () => {
      const models = ['a', 'b']
      expect(withActive(models, 'b')).toEqual(['a', 'b'])
    })

    it('prepends the active model when it is outside the directory', () => {
      expect(withActive(['a', 'b'], 'custom-model')).toEqual(['custom-model', 'a', 'b'])
    })

    it('does not inject an empty active value', () => {
      expect(withActive(['a'], '')).toEqual(['a'])
    })
  })

  describe('buildMainProviderOptions', () => {
    const providers: ModelOptionProvider[] = [
      { name: 'Provider A', slug: 'a', models: ['a1'] },
      { name: 'Provider B', slug: 'b', models: ['b1'] }
    ]

    it('returns providers unchanged when selected provider is in directory', () => {
      expect(buildMainProviderOptions(providers, 'a')).toEqual(providers)
    })

    it('injects directory-external selected provider as placeholder row', () => {
      const options = buildMainProviderOptions(providers, 'custom')
      expect(options).toHaveLength(3)
      expect(options[0]).toMatchObject({ name: 'custom', slug: 'custom', models: [] })
      expect(options.slice(1)).toEqual(providers)
    })

    it('returns a placeholder row for empty directory so Select still renders', () => {
      const options = buildMainProviderOptions([], '')
      expect(options).toHaveLength(1)
      expect(options[0].slug).toBe('')
    })

    it('does not duplicate when directory-external value matches an injected row', () => {
      const options = buildMainProviderOptions([], 'custom')
      expect(options).toHaveLength(2)
      expect(options.filter(p => p.slug === 'custom')).toHaveLength(1)
    })
  })
})
