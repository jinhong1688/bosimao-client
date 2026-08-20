import { useCallback, useEffect, useState } from 'react'

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'
import { $gateway } from '@/store/gateway'

interface ModelProviderInfo {
  name: string
  label?: string
  base_url?: string
  api_mode?: string
  key_env?: string
  hasApiKey?: boolean
  apiKeyMasked?: string
}

const PROVIDER_OPTIONS = [
  { value: 'deepseek', label: 'DeepSeek' },
  { value: 'openai', label: 'OpenAI' },
  { value: 'qwen', label: '通义千问（Qwen）' },
  { value: 'ollama', label: 'Ollama（本地）' },
  { value: 'custom', label: '自定义（OpenAI 兼容）' }
]

/**
 * 波斯猫客户页 - 模型设置
 * 客户配一次模型（提供商 + API key + 模型名），所有员工自动继承。
 */
export function ModelSettings() {
  const gateway = useStore($gateway)
  const [providers, setProviders] = useState<ModelProviderInfo[]>([])
  const [activeProvider, setActiveProvider] = useState('')
  const [provider, setProvider] = useState('deepseek')
  const [model, setModel] = useState('')
  const [baseUrl, setBaseUrl] = useState('')
  const [apiKey, setApiKey] = useState('')
  const [savedKeyMasked, setSavedKeyMasked] = useState('')
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)

  const call = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      return gateway?.request(method, params)
    },
    [gateway]
  )

  const load = useCallback(async () => {
    if (!gateway) {
      return
    }
    try {
      const info = (await call('bosimao.model.get')) as {
        model?: { default?: string; provider?: string }
        providers?: ModelProviderInfo[]
      }
      const list = info.providers ?? []
      setProviders(list)
      const current = info.model?.provider ?? ''
      setActiveProvider(current)
      if (current) {
        setProvider(current)
        const found = list.find(p => p.name === current)
        if (found) {
          setBaseUrl(found.base_url ?? '')
          setSavedKeyMasked(found.apiKeyMasked ?? '')
        }
      }
      if (info.model?.default) {
        setModel(info.model.default)
      }
    } catch (error) {
      setStatus('模型服务暂不可用，请稍后重试')
    }
  }, [gateway, call])

  useEffect(() => {
    void load()
  }, [load])

  async function save() {
    if (!gateway || !provider || !model) {
      setStatus('请选择模型商并填写模型名')
      return
    }
    setBusy(true)
    setStatus('')
    try {
      const result = (await call('bosimao.model.set', {
        provider,
        model,
        base_url: baseUrl || undefined,
        api_key: apiKey || undefined
      })) as { keyChanged?: boolean; hasApiKey?: boolean; keyEnv?: string }
      setStatus(
        result.keyChanged
          ? `✅ 已保存：${provider} / ${model}（API key 已更新）`
          : `✅ 已保存：${provider} / ${model}（保留原 key）`
      )
      setSavedKeyMasked(result.hasApiKey ? `${result.keyEnv ?? ''} 已配置` : '')
      setApiKey('')
      void load()
    } catch (error) {
      setStatus(`保存失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function testConnection() {
    if (!gateway || !provider || !model) {
      setStatus('请选择模型商并填写模型名')
      return
    }
    setBusy(true)
    setStatus('')
    try {
      const result = (await call('bosimao.model.test', {
        provider,
        model,
        base_url: baseUrl || undefined,
        api_key: apiKey || undefined
      })) as { ok?: boolean; error?: string; model?: string }
      if (result.ok) {
        setStatus(`✅ 连接成功：${result.model ?? model}`)
      } else {
        setStatus(`❌ 连接失败：${result.error ?? '未知错误'}`)
      }
    } catch (error) {
      setStatus(`测试失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">模型商</label>
          <select
            value={provider}
            onChange={event => setProvider(event.target.value)}
            className="rounded-md border bg-background px-2 py-1.5 text-sm"
          >
            {PROVIDER_OPTIONS.map(option => (
              <option key={option.value} value={option.value}>
                {option.label}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label className="text-xs font-medium text-muted-foreground">模型名</label>
          <Input
            value={model}
            onChange={event => setModel(event.target.value)}
            placeholder="如 deepseek-chat / gpt-4o-mini"
          />
        </div>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label className="text-xs font-medium text-muted-foreground">API Key</label>
          <Input
            type="password"
            value={apiKey}
            onChange={event => setApiKey(event.target.value)}
            placeholder={savedKeyMasked ? `已配置：${savedKeyMasked}（留空表示不修改）` : '输入您的 API Key'}
          />
        </div>
        <div className="flex flex-col gap-1 sm:col-span-2">
          <label className="text-xs font-medium text-muted-foreground">接口地址（可选，默认按模型商）</label>
          <Input
            value={baseUrl}
            onChange={event => setBaseUrl(event.target.value)}
            placeholder="如 https://api.deepseek.com/v1"
          />
        </div>
      </div>

      {activeProvider && activeProvider !== provider && (
        <div className="rounded-md bg-accent/40 px-3 py-2 text-xs text-muted-foreground">
          当前正在使用：{activeProvider}。保存后将切换到此配置。
        </div>
      )}

      <div className="flex items-center gap-2">
        <Button onClick={() => void save()} disabled={busy || !gateway} size="sm" type="button">
          保存
        </Button>
        <Button
          onClick={() => void testConnection()}
          disabled={busy || !gateway}
          size="sm"
          type="button"
          variant="outline"
        >
          测试连接
        </Button>
      </div>

      {status && (
        <div className={cn('rounded-md px-3 py-2 text-xs', status.startsWith('✅') ? 'bg-accent/40' : 'bg-destructive/10')}>
          {status}
        </div>
      )}

      {providers.length === 0 && !busy && (
        <div className="text-xs text-muted-foreground">
          尚未配置模型。选择模型商、填入 API Key 和模型名，点“保存”即可使用。
        </div>
      )}
    </div>
  )
}
