import { useMemo } from 'react'

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select'
import { cn } from '@/lib/utils'
import type { ModelOptionProvider } from '@/types/hermes'

import { buildMainProviderOptions, isProviderReady, withActive } from './model-select-helpers'

/**
 * 受控服务商 + 模型选择器（员工配置复用正式模型目录）。
 *
 * 这是正式模型设置页主模型选择器的可复用部分：它只负责"从正式模型目录里选
 * 服务商、再从该服务商的模型清单里选模型"，并把选择结果通过受控回调交回调用
 * 方。它不保存任何配置、不写凭据、不切换实例、不打开高级设置或新窗口——保存
 * 由调用方通过员工专属桥（或正式设置页的 apply 流程）完成。
 *
 * 与正式模型设置页保持一致的语义：
 * - 目录外既有值可显示：受控 provider/model 不在目录里时，仍作为选项注入，
 *   避免 Radix Select 因 value 无匹配项而渲染空白（withActive + 注入逻辑）；
 * - 切换服务商清空旧模型：更换服务商后模型选项来自新服务商，旧模型不再适用。
 */

export interface ProviderModelSelectProps {
  providers: readonly ModelOptionProvider[]
  provider: string
  model: string
  onProviderChange: (provider: string) => void
  onModelChange: (model: string) => void
  disabled?: boolean
  className?: string
  providerLabel?: string
  modelLabel?: string
}

export function ProviderModelSelect({
  providers,
  provider,
  model,
  onProviderChange,
  onModelChange,
  disabled = false,
  className,
  providerLabel = '主模型服务商',
  modelLabel = '主模型名称'
}: ProviderModelSelectProps) {
  const mainProviderOptions = useMemo(
    () => buildMainProviderOptions(providers, provider),
    [providers, provider]
  )

  const selectedProviderRow = useMemo(
    () => providers.find(row => row.slug === provider),
    [providers, provider]
  )

  const selectedProviderModels = selectedProviderRow?.models ?? []
  const needsSetup = !!selectedProviderRow && !isProviderReady(selectedProviderRow)
  const modelOptions = withActive(selectedProviderModels, model)

  const handleProviderChange = (nextProvider: string) => {
    // 切换服务商清空旧模型：新服务商目录里可能没有旧模型名。
    if (nextProvider !== provider && model) {
      onModelChange('')
    }

    onProviderChange(nextProvider)
  }

  return (
    <div className={cn('grid grid-cols-2 gap-2', className)}>
      <div className="flex flex-col gap-1">
        <label className="text-xs text-muted-foreground">{providerLabel}</label>
        <Select disabled={disabled} onValueChange={handleProviderChange} value={provider}>
          <SelectTrigger aria-label={providerLabel} className="min-w-0">
            <SelectValue placeholder="选择服务商" />
          </SelectTrigger>
          <SelectContent>
            {mainProviderOptions.map(row => (
              <SelectItem key={row.slug || 'none'} value={row.slug || 'none'}>
                {row.name}{isProviderReady(row) ? '' : '（未配置）'}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <div className="flex flex-col gap-1">
        <label className="text-xs text-muted-foreground">{modelLabel}</label>
        <Select disabled={disabled} onValueChange={onModelChange} value={model}>
          <SelectTrigger aria-label={modelLabel} className="min-w-0">
            <SelectValue placeholder="选择模型" />
          </SelectTrigger>
          <SelectContent>
            {needsSetup ? (
              <SelectItem disabled value="__setup_required__">
                需先在「完整设置」配置该服务商
              </SelectItem>
            ) : modelOptions.map(row => (
              <SelectItem key={row} value={row}>
                {row}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
    </div>
  )
}
