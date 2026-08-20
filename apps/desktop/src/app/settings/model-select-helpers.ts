import type { ModelOptionProvider } from '@/types/hermes'

/**
 * 模型选择共享纯函数（正式模型设置页与员工配置 Dialog 共用）。
 *
 * 这些函数只做纯计算，不依赖运行时状态、不保存配置、不写凭据、不切换实例，
 * 可安全地用于正式模型设置页和员工配置 Dialog。
 */

// A provider row is "ready" to pick a model from when it reports models. The
// backend now surfaces the full `hermes model` universe (every canonical
// provider), so unconfigured providers come back with `authenticated:false`
// and an empty `models` list — those need a setup step before a model exists.
export function isProviderReady(p?: ModelOptionProvider): boolean {
  return !!p && (p.authenticated !== false || (p.models?.length ?? 0) > 0)
}

export const NO_PROVIDERS: readonly ModelOptionProvider[] = [{ name: '—', slug: '', models: [] }]

// Radix <Select> renders a blank trigger when `value` matches no <SelectItem>.
// A custom model (e.g. one added via config that isn't in the provider's
// curated list) would vanish — surface the active value so it stays selectable.
export const withActive = (models: readonly string[], active: string): readonly string[] =>
  active && !models.includes(active) ? [active, ...models] : models

/**
 * 计算服务商选项列表。目录外既有值可显示：当受控 provider 不在正式目录中时，
 * 把它作为占位行注入（models 为空），保证 Select 始终能展示当前值。
 */
export function buildMainProviderOptions(
  providers: readonly ModelOptionProvider[],
  selectedProvider: string
): readonly ModelOptionProvider[] {
  const options = providers.length > 0 ? providers : NO_PROVIDERS

  return selectedProvider && !options.some(provider => provider.slug === selectedProvider)
    ? [{ name: selectedProvider, slug: selectedProvider, models: [] }, ...options]
    : options
}
