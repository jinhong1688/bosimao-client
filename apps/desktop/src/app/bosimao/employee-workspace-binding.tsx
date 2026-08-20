import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/utils'

export type BindingKind = 'project' | 'store' | 'media'
type BindingStatus = 'not_connected' | 'connected' | 'revoked' | string

interface EmployeeWorkspaceBinding {
  binding_id: string
  kind: BindingKind
  display_name: string
  status: BindingStatus
  scope?: { allow_roots?: string[] }
  failure_reason?: string | null
  retryable?: boolean | null
  revocation_reason?: string | null
}

interface EmployeeWorkspaceBindingProps {
  employeeId: string
  employeeName: string
  call: (method: string, params?: Record<string, unknown>) => Promise<unknown>
}

const KIND_COPY: Record<BindingKind, string> = {
  project: '开发项目',
  store: '运营店铺',
  media: '视频素材库'
}

const STATUS_COPY: Record<string, string> = {
  not_connected: '未连接',
  connected: '已连接',
  revoked: '已撤销',
  connecting: '连接中',
  reconnecting: '重新连接中',
  auth_expired: '授权已过期',
  failed: '连接失败'
}

export function bindingKindLabel(kind: BindingKind): string {
  return KIND_COPY[kind]
}

export function bindingStatusLabel(status: BindingStatus): string {
  return STATUS_COPY[status] ?? '状态未知'
}

export function buildBindingCreateParams(employeeId: string, kind: BindingKind, displayName: string, scopeText: string) {
  return {
    employee_id: employeeId,
    kind,
    display_name: displayName.trim(),
    access: 'read',
    // 本地工作区绑定使用 filesystem 连接器（波斯猫 MCP connector 库内置），
    // 连接动作由 binding.connect 触发，员工启动前必须 connected。
    connector: kind === 'project' ? 'filesystem' : kind === 'media' ? 'filesystem' : undefined,
    scope: {
      allow_roots: scopeText.split(/\r?\n|，|,/).map(value => value.trim()).filter(Boolean),
      resource_ids: []
    }
  }
}

function errorMessage(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error)

  return text.replace(/^Error:\s*/i, '') || '请稍后重试'
}

export function EmployeeWorkspaceBindingPanel({ employeeId, employeeName, call }: EmployeeWorkspaceBindingProps) {
  const [open, setOpen] = useState(false)
  const [bindings, setBindings] = useState<EmployeeWorkspaceBinding[]>([])
  const [loading, setLoading] = useState(false)
  const [submitting, setSubmitting] = useState(false)
  const [revokingId, setRevokingId] = useState<string | null>(null)
  const [connectingId, setConnectingId] = useState<string | null>(null)
  const [error, setError] = useState('')
  const [kind, setKind] = useState<BindingKind>('project')
  const [displayName, setDisplayName] = useState('')
  const [scopeText, setScopeText] = useState('')

  const loadBindings = useCallback(async () => {
    setLoading(true)
    setError('')

    try {
      const value = (await call('bosimao.employee.binding.list', { employee_id: employeeId })) as {
        bindings?: EmployeeWorkspaceBinding[]
      }

      setBindings(value.bindings ?? [])
    } catch (loadError) {
      setError(`读取工作对象失败：${errorMessage(loadError)}`)
    } finally {
      setLoading(false)
    }
  }, [call, employeeId])

  useEffect(() => {
    void loadBindings()
  }, [loadBindings])

  useEffect(() => {
    if (open) {
      void loadBindings()
    }
  }, [open, loadBindings])

  async function createBinding() {
    const params = buildBindingCreateParams(employeeId, kind, displayName, scopeText)

    if (!params.display_name) {
      setError('请填写工作对象名称。')

      return
    }

    if (params.scope.allow_roots.length === 0) {
      setError('请至少填写一个允许工作的路径或资源标识。')

      return
    }

    setSubmitting(true)
    setError('')

    try {
      await call('bosimao.employee.binding.create', params)
      setDisplayName('')
      setScopeText('')
      await loadBindings()
    } catch (createError) {
      setError(`绑定工作对象失败：${errorMessage(createError)}`)
    } finally {
      setSubmitting(false)
    }
  }

  async function connectBinding(binding: EmployeeWorkspaceBinding) {
    setConnectingId(binding.binding_id)
    setError('')

    try {
      await call('bosimao.employee.binding.connect', {
        employee_id: employeeId,
        binding_id: binding.binding_id
      })
      await loadBindings()
    } catch (connectError) {
      setError(`连接工作对象失败：${errorMessage(connectError)}`)
    } finally {
      setConnectingId(null)
    }
  }

  async function revokeBinding(binding: EmployeeWorkspaceBinding) {
    setRevokingId(binding.binding_id)
    setError('')

    try {
      await call('bosimao.employee.binding.revoke', {
        employee_id: employeeId,
        binding_id: binding.binding_id,
        reason: '用户在员工卡片中撤销绑定'
      })
      await loadBindings()
    } catch (revokeError) {
      setError(`撤销工作对象失败：${errorMessage(revokeError)}`)
    } finally {
      setRevokingId(null)
    }
  }

  const activeCount = bindings.filter(binding => binding.status !== 'revoked').length

  return (
    <>
      <div className="mt-3 rounded-xl border border-black/[0.06] bg-zinc-50/70 px-3 py-2.5 dark:border-white/[0.08] dark:bg-zinc-950/40">
        <div className="flex items-center justify-between gap-3">
          <div>
            <div className="text-[11px] font-medium text-foreground">工作对象</div>
            <div className="mt-0.5 text-[10px] text-muted-foreground">
              {loading
                ? '正在读取…'
                : activeCount > 0
                  ? `已绑定 ${activeCount} 个`
                  : '尚未绑定开发项目、运营店铺或视频素材库'}
            </div>
          </div>
          <Button onClick={() => setOpen(true)} size="sm" type="button" variant="outline">
            管理绑定
          </Button>
        </div>
        {!open && error ? <p className="mt-2 text-[11px] text-red-600">{error}</p> : null}
      </div>

      <Dialog onOpenChange={setOpen} open={open}>
        <DialogContent className="sm:max-w-lg">
          <DialogHeader>
            <DialogTitle>绑定工作对象</DialogTitle>
            <DialogDescription>
              为「{employeeName}」指定可读取的本地工作范围，无需填写租户、角色或策略信息。
            </DialogDescription>
          </DialogHeader>

          <div className="grid max-h-[60vh] gap-4 overflow-y-auto pr-1">
            <div className="grid gap-2 rounded-xl border bg-muted/20 p-3">
              <label className="text-xs font-medium text-foreground" htmlFor={`binding-kind-${employeeId}`}>
                对象类型
              </label>
              <select
                className="h-9 w-full rounded-md border border-input bg-background px-3 text-sm outline-none focus-visible:ring-2 focus-visible:ring-ring"
                id={`binding-kind-${employeeId}`}
                onChange={event => setKind(event.target.value as BindingKind)}
                value={kind}
              >
                {Object.entries(KIND_COPY).map(([value, label]) => (
                  <option key={value} value={value}>
                    {label}
                  </option>
                ))}
              </select>

              <label className="mt-1 text-xs font-medium text-foreground" htmlFor={`binding-name-${employeeId}`}>
                对象名称
              </label>
              <Input
                id={`binding-name-${employeeId}`}
                onChange={event => setDisplayName(event.target.value)}
                placeholder={
                  kind === 'project' ? '例如：官网重构项目' : kind === 'store' ? '例如：旗舰店' : '例如：新品视频素材'
                }
                value={displayName}
              />

              <label className="mt-1 text-xs font-medium text-foreground" htmlFor={`binding-scope-${employeeId}`}>
                允许工作范围
              </label>
              <textarea
                className="w-full resize-y rounded-md border border-input bg-background px-3 py-2 text-sm outline-none placeholder:text-muted-foreground focus-visible:ring-2 focus-visible:ring-ring"
                id={`binding-scope-${employeeId}`}
                onChange={event => setScopeText(event.target.value)}
                placeholder={'填写路径或资源标识，每行一个\n例如：D:\\work\\website'}
                rows={3}
                value={scopeText}
              />
              <p className="text-[11px] text-muted-foreground">仅授予只读权限；可用换行或逗号分隔多个范围。</p>
              <Button disabled={submitting} onClick={() => void createBinding()} type="button">
                {submitting ? '正在绑定…' : `绑定${KIND_COPY[kind]}`}
              </Button>
            </div>

            <div>
              <div className="mb-2 flex items-center justify-between">
                <h4 className="text-xs font-medium text-foreground">已有绑定</h4>
                <Button disabled={loading} onClick={() => void loadBindings()} size="sm" type="button" variant="ghost">
                  刷新
                </Button>
              </div>
              {loading && bindings.length === 0 ? (
                <div className="py-4 text-center text-xs text-muted-foreground">正在读取已有绑定…</div>
              ) : bindings.length === 0 ? (
                <div className="rounded-lg border border-dashed px-3 py-4 text-center text-xs text-muted-foreground">
                  暂无工作对象绑定
                </div>
              ) : (
                <div className="grid gap-2">
                  {bindings.map(binding => (
                    <div
                      className="flex items-start justify-between gap-3 rounded-lg border px-3 py-2.5"
                      key={binding.binding_id}
                    >
                      <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="truncate text-sm font-medium">{binding.display_name}</span>
                          <span className="rounded bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">
                            {KIND_COPY[binding.kind] ?? binding.kind}
                          </span>
                          <span
                            className={cn(
                              'rounded-full px-1.5 py-0.5 text-[10px]',
                              binding.status === 'connected'
                                ? 'bg-success/10 text-success'
                                : binding.status === 'revoked'
                                  ? 'bg-zinc-500/10 text-zinc-500'
                                  : 'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                            )}
                          >
                            {STATUS_COPY[binding.status] ?? '状态未知'}
                          </span>
                        </div>
                        {binding.scope?.allow_roots?.length ? (
                          <p className="mt-1 break-all text-[10px] text-muted-foreground">
                            范围：{binding.scope.allow_roots.join('、')}
                          </p>
                        ) : null}
                        {binding.status === 'revoked' && binding.revocation_reason ? (
                          <p className="mt-1 text-[10px] text-muted-foreground">原因：{binding.revocation_reason}</p>
                        ) : null}
                        {binding.status === 'failed' && binding.failure_reason ? (
                          <p className="mt-1 text-[10px] text-amber-700 dark:text-amber-400">连接未完成：{binding.failure_reason}</p>
                        ) : null}
                      </div>
                      {binding.status !== 'revoked' ? (
                        <div className="flex shrink-0 gap-1.5">
                          {binding.status !== 'connected' && binding.status !== 'revoked' ? (
                            <Button
                              disabled={connectingId === binding.binding_id}
                              onClick={() => void connectBinding(binding)}
                              size="sm"
                              type="button"
                              variant="outline"
                            >
                              {connectingId === binding.binding_id ? '连接中…' : '连接'}
                            </Button>
                          ) : null}
                          <Button
                            disabled={revokingId === binding.binding_id}
                            onClick={() => void revokeBinding(binding)}
                            size="sm"
                            type="button"
                            variant="outline"
                          >
                            {revokingId === binding.binding_id ? '撤销中…' : '撤销'}
                          </Button>
                        </div>
                      ) : null}
                    </div>
                  ))}
                </div>
              )}
            </div>
            {error ? (
              <div className="rounded-md bg-destructive/10 px-3 py-2 text-xs text-red-700 dark:text-red-400">
                {error}
              </div>
            ) : null}
          </div>

          <DialogFooter>
            <Button onClick={() => setOpen(false)} type="button" variant="outline">
              完成
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
