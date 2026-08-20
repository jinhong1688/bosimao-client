import { useCallback, useEffect, useState } from 'react'

import { useStore } from '@nanostores/react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { cn } from '@/lib/utils'
import { $gateway } from '@/store/gateway'

interface IntegrationField {
  key: string
  label: string
  secret: boolean
  optional: boolean
  hasValue?: boolean
  value?: string
  masked?: string
}

interface IntegrationInfo {
  platform: string
  label: string
  enabled: boolean
  configured: boolean
  missingRequired: string[]
  fields: IntegrationField[]
}

/**
 * 波斯猫客户页 - 连接社交平台（飞书/微信/企业微信/钉钉/Telegram/Discord）
 * 客户填自己平台的凭证，保存后员工可通过平台收发消息、推送日报。
 */
export function IntegrationSettings() {
  const gateway = useStore($gateway)
  const [platforms, setPlatforms] = useState<IntegrationInfo[]>([])
  const [expanded, setExpanded] = useState('')
  const [formValues, setFormValues] = useState<Record<string, string>>({})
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
      const info = (await call('bosimao.integration.get')) as { platforms?: IntegrationInfo[] }
      setPlatforms(info.platforms ?? [])
    } catch (error) {
      setStatus('平台服务暂不可用，请稍后重试')
    }
  }, [gateway, call])

  useEffect(() => {
    void load()
  }, [load])

  function openPlatform(p: IntegrationInfo) {
    if (expanded === p.platform) {
      setExpanded('')
      return
    }
    setExpanded(p.platform)
    const values: Record<string, string> = {}
    for (const f of p.fields) {
      values[f.key] = f.secret ? '' : (f.value ?? '')
    }
    setFormValues(values)
    setStatus('')
  }

  async function save(p: IntegrationInfo) {
    if (!gateway) {
      return
    }
    setBusy(true)
    setStatus('')
    try {
      await call('bosimao.integration.set', {
        platform: p.platform,
        enabled: p.enabled,
        fields: formValues
      })
      setStatus(`✅ ${p.label} 配置已保存`)
      void load()
    } catch (error) {
      setStatus(`保存失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function toggleEnabled(p: IntegrationInfo, enabled: boolean) {
    if (!gateway) {
      return
    }
    setBusy(true)
    try {
      await call('bosimao.integration.set', { platform: p.platform, enabled })
      setStatus(`✅ ${p.label} 已${enabled ? '启用' : '停用'}`)
      void load()
    } catch (error) {
      setStatus(`操作失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function testConnection(p: IntegrationInfo) {
    if (!gateway) {
      return
    }
    setBusy(true)
    setStatus('')
    try {
      const result = (await call('bosimao.integration.test', { platform: p.platform })) as {
        ok?: boolean
        error?: string
        detail?: string
      }
      if (result.ok) {
        setStatus(`✅ ${p.label}：${result.detail ?? '连接正常'}`)
      } else {
        setStatus(`❌ ${p.label}：${result.error ?? '连接失败'}`)
      }
    } catch (error) {
      setStatus(`测试失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="flex flex-col gap-3">
      {platforms.length === 0 && !busy && (
        <div className="text-xs text-muted-foreground">正在读取平台状态…</div>
      )}
      {platforms.map(p => {
        const open = expanded === p.platform
        return (
          <div key={p.platform} className="rounded-md border">
            <div className="flex items-center justify-between px-3 py-2">
              <button
                type="button"
                onClick={() => openPlatform(p)}
                className="flex items-center gap-2 text-sm"
              >
                <span>{p.label}</span>
                <span
                  className={cn(
                    'rounded-full px-2 py-0.5 text-[10px]',
                    p.enabled ? 'bg-success/20 text-success' : p.configured ? 'bg-accent text-muted-foreground' : 'bg-muted text-muted-foreground'
                  )}
                >
                  {p.enabled ? '已启用' : p.configured ? '已配置' : '未配置'}
                </span>
              </button>
              <div className="flex items-center gap-2">
                <span className="text-[11px] text-muted-foreground">启用</span>
                <Switch checked={p.enabled} onCheckedChange={checked => void toggleEnabled(p, checked)} disabled={busy} />
              </div>
            </div>

            {open && (
              <div className="flex flex-col gap-3 border-t px-3 py-3">
                {p.missingRequired.length > 0 && (
                  <div className="text-xs text-muted-foreground">缺少：{p.missingRequired.join('、')}</div>
                )}
                {p.fields.map(f => (
                  <div key={f.key} className="flex flex-col gap-1">
                    <label className="text-xs font-medium text-muted-foreground">{f.label}</label>
                    <Input
                      type={f.secret ? 'password' : 'text'}
                      value={formValues[f.key] ?? ''}
                      onChange={event => setFormValues(prev => ({ ...prev, [f.key]: event.target.value }))}
                      placeholder={f.secret && f.hasValue ? `已配置：${f.masked}（留空不修改）` : f.optional ? '（可选）' : ''}
                    />
                  </div>
                ))}
                <div className="flex items-center gap-2">
                  <Button onClick={() => void save(p)} disabled={busy} size="sm" type="button">
                    保存
                  </Button>
                  <Button onClick={() => void testConnection(p)} disabled={busy} size="sm" type="button" variant="outline">
                    测试连接
                  </Button>
                </div>
              </div>
            )}
          </div>
        )
      })}

      {status && (
        <div className={cn('rounded-md px-3 py-2 text-xs', status.startsWith('✅') ? 'bg-accent/40' : 'bg-destructive/10')}>
          {status}
        </div>
      )}
    </div>
  )
}
