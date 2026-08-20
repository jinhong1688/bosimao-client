import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { getGlobalModelOptions } from '@/hermes'
import { openAdminWindow } from '@/lib/admin-window'
import { cn } from '@/lib/utils'
import { $gateway } from '@/store/gateway'
import type { ModelOptionProvider } from '@/types/hermes'

import { MainModelSelector } from '../settings/main-model-selector'

import { type EmployeeModelConfig, loadEmployeeModelConfig, saveEmployeeModelConfig } from './employee-config-bridge'
import { openEmployeeConfigInPlace } from './employee-config-dialog'
import { EMPLOYEE_ROLE_COPY as ROLE_COPY } from './employee-role-copy'
import { startEmployeeInPlace } from './employee-start-bridge'
import { EmployeeWorkspaceBindingPanel } from './employee-workspace-binding'

interface EmployeeDirectoryEntry {
  employee_id: string
  name: string
  state: 'created' | 'starting' | 'running' | 'stopped' | 'error'
  created_at?: number
  bundle_id?: string | null
  registry_version?: number | null
  business_capability?: BusinessCapability | null
  error?: string
}

interface BusinessCapability {
  job_code: string
  job_name: string
  version: number
  work_object: string
  required_materials: string[]
  default_allowed: string[]
  confirmation_required: string[]
  default_denied: string[]
  deliverables: string[]
  delivery_proof: string[]
  safety_note: string
}

interface InstalledEmployeeBundle {
  bundle_id: string
  role_name: string
  version: number
  business_capability: BusinessCapability
}

interface EmployeeBundleCatalog {
  registry_version: number
  bundles: InstalledEmployeeBundle[]
}

function adminToken(): string | null {
  const value = (window as unknown as { __BOSIMAO_ADMIN_TOKEN__?: unknown }).__BOSIMAO_ADMIN_TOKEN__

  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 波斯猫员工页：员工列表 + 每员工独立知识库（话术/产品/规则）+ 专家档案模板导入。
 * 员工 = 隔离的 AI 档案，知识库是员工聊天时自动加载的"大脑"。
 */
export function BosimaoEmployeesPage() {
  const gateway = useStore($gateway)
  const [status, setStatus] = useState('')
  const [installedBundles, setInstalledBundles] = useState<InstalledEmployeeBundle[]>([])
  const [myEmployees, setMyEmployees] = useState<EmployeeDirectoryEntry[]>([])
  const [pendingStart, setPendingStart] = useState<EmployeeDirectoryEntry | null>(null)
  const [configuringEmployee, setConfiguringEmployee] = useState<EmployeeDirectoryEntry | null>(null)
  const [employeeConfig, setEmployeeConfig] = useState<EmployeeModelConfig>({ provider: 'deepseek', model: '', fallback: { mode: 'auto' } })
  const [modelProviders, setModelProviders] = useState<readonly ModelOptionProvider[]>([])
  const [configSaving, setConfigSaving] = useState(false)
  const [configLoaded, setConfigLoaded] = useState(false)
  const [previewBundle, setPreviewBundle] = useState<InstalledEmployeeBundle | null>(null)
  const [creatingBundle, setCreatingBundle] = useState<InstalledEmployeeBundle | null>(null)
  const [employeeName, setEmployeeName] = useState('')
  const [creating, setCreating] = useState(false)
  const [renamingEmployee, setRenamingEmployee] = useState<EmployeeDirectoryEntry | null>(null)
  const [renameName, setRenameName] = useState('')
  const [renameSaving, setRenameSaving] = useState(false)
  const [renameError, setRenameError] = useState('')

  const call = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      const token = adminToken()

      return gateway?.request(method, token ? { ...params, admin_token: token } : params)
    },
    [gateway]
  )

  const refreshEmployeeDirectory = useCallback(async () => {
    if (!gateway) {return}

    try {
      const value = (await call('bosimao.employee.directory')) as { employees?: EmployeeDirectoryEntry[] }
      setMyEmployees(value.employees ?? [])
    } catch {
      setMyEmployees([])
    }
  }, [gateway, call])

  useEffect(() => {
    if (!gateway) {return}
    void call('bosimao.employee.bundle_catalog')
      .then(value => setInstalledBundles((value as Partial<EmployeeBundleCatalog>).bundles ?? []))
      .catch(() => setInstalledBundles([]))
    void refreshEmployeeDirectory()
  }, [gateway, call, refreshEmployeeDirectory])


  async function prepareBundle() {
    const bundle = creatingBundle

    if (!gateway || !bundle) {return}
    const name = employeeName.trim()

    if (!name) {
      setStatus('请先给这名员工取一个名字')

      return
    }

    if (!adminToken()) {
      setStatus('当前页面需要管理授权，请从管理员入口完成授权后重试')

      return
    }

    setCreating(true)
    setStatus('')

    try {
      const created = (await call('bosimao.employee.create', {
        name,
        bundle_id: bundle.bundle_id,
        prepare_only: true,
      })) as { state?: string; employee_id?: string; profile?: string }

      await refreshEmployeeDirectory()
      setStatus(`✅ 已为「${name}」建立独立档案，请继续配置模型，再点启动。`)
      setCreatingBundle(null)
      setPreviewBundle(null)
      setEmployeeName('')

    } catch (error) {
      setStatus(`建立档案失败：${String(error)}`)
    } finally {
      setCreating(false)
    }
  }


  async function startEmployee(employee: EmployeeDirectoryEntry) {
    setStatus(`正在启动「${employee.name}」…`)

    try {
      const result = await startEmployeeInPlace(window.hermesDesktop, employee.employee_id)
      setStatus(result.state === 'running' ? `✅ 「${employee.name}」已开始工作。` : `「${employee.name}」当前状态：${result.state ?? '未知'}`)
      void refreshEmployeeDirectory()
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error)

      // 启动前置校验：员工必须先有一个「已连接」的工作区绑定，后端 fail-closed
      // 返回 needs_setup。这里翻译成可操作的引导，而不是把英文错误码甩给用户。
      if (/needs_setup|workspace binding|binding/i.test(message)) {
        setStatus(`⚠️ 无法启动：请先在「${employee.name}」卡片上方的「工作对象」里绑定一个工作区，并点「连接」使其变为「已连接」，再点启动。`)
      } else {
        setStatus(`启动失败：${message}`)
      }
    }
  }

  function configureEmployee(employee: EmployeeDirectoryEntry) {
    setModelProviders([])
    // 拉取完整模型目录（含未配置服务商），让服务商下拉能看到后端全部
    // provider（而非只显示已配置的少数几个）；未配置的服务商在模型下拉里
    // 给出「需先配置」引导，并可从弹窗跳转到完整设置页填 Key / 接口地址。
    void getGlobalModelOptions({ includeUnconfigured: true })
      .then(value => setModelProviders(value.providers ?? []))
      .catch(() => setModelProviders([]))
    void openEmployeeConfigInPlace({ employeeId: employee.employee_id, employee, setEmployee: setConfiguringEmployee, setLoaded: setConfigLoaded, load: id => loadEmployeeModelConfig(window.hermesDesktop, id), setConfig: setEmployeeConfig })
  }


  async function loadEmployeeConfig(employee: EmployeeDirectoryEntry) {
    setConfigLoaded(false)

    try {
      const config = await loadEmployeeModelConfig(window.hermesDesktop, employee.employee_id)
      setEmployeeConfig(config)
    } catch (error) {
      setEmployeeConfig({ provider: 'deepseek', model: '', fallback: { mode: 'auto' } })
    } finally {
      setConfigLoaded(true)
    }
  }

  async function saveEmployeeConfig() {
    const employee = configuringEmployee

    if (!employee) {return}
    setConfigSaving(true)

    try {
      await saveEmployeeModelConfig(window.hermesDesktop, employee.employee_id, employeeConfig)
      setStatus(`✅ 已保存「${employee.name}」的模型配置。`)
      setConfiguringEmployee(null)
    } catch (error) {
      setStatus(`保存配置失败：${String(error)}`)
    } finally {
      setConfigSaving(false)
    }
  }

  function openRenameDialog(employee: EmployeeDirectoryEntry) {
    setRenamingEmployee(employee)
    setRenameName(employee.name)
    setRenameError('')
  }

  function closeRenameDialog() {
    setRenamingEmployee(null)
    setRenameError('')
  }

  async function renameEmployee() {
    const employee = renamingEmployee

    if (!employee) {return}
    const name = renameName.trim()

    if (!name || name.length > 80) {return}
    setRenameSaving(true)
    setRenameError('')

    try {
      await call('bosimao.employee.rename', { employee_id: employee.employee_id, name })
      setMyEmployees(current => current.map(item => item.employee_id === employee.employee_id ? { ...item, name } : item))
      setStatus(`✅ 已将员工改名为「${name}」。`)
      closeRenameDialog()
    } catch (error) {
      setRenameError(`修改姓名失败：${error instanceof Error ? error.message : String(error)}`)
    } finally {
      setRenameSaving(false)
    }
  }

  return (
    <div className="mx-auto flex h-full w-full max-w-5xl flex-col gap-4 overflow-y-auto p-6">
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <Codicon name="organization" />
          <h1 className="text-lg font-semibold">波斯猫员工</h1>
        </div>
        <Button onClick={openAdminWindow} size="sm" type="button" variant="outline">
          打开管理后台
        </Button>
      </div>
      <p className="text-xs text-muted-foreground">
        先选择岗位模板了解工作内容，再给员工命名、配置并启动。同一个岗位可以新建多名员工。
      </p>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-medium text-foreground">岗位模板</h2>
          <span className="text-[11px] text-muted-foreground">点击卡片查看介绍，再新建员工</span>
        </div>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
          {installedBundles.map(bundle => {
            const copy = ROLE_COPY[bundle.bundle_id]
            const title = bundle.role_name || copy?.title || bundle.bundle_id
            const description = bundle.business_capability?.work_object || copy?.summary
            const tags = (bundle.business_capability?.default_allowed ?? []).slice(0, 3)

            return (
              <button
                className="group flex flex-col gap-2 rounded-2xl border border-black/[0.08] bg-white p-4 text-left shadow-[0_1px_2px_rgba(16,24,40,0.04),0_6px_18px_rgba(16,24,40,0.05)] transition-all duration-150 ease-out hover:-translate-y-0.5 hover:border-black/[0.16] hover:shadow-[0_2px_4px_rgba(16,24,40,0.06),0_10px_24px_rgba(16,24,40,0.09)] focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-600/30 dark:border-white/[0.1] dark:bg-zinc-900"
                key={bundle.bundle_id}
                onClick={() => setPreviewBundle(bundle)}
                type="button"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[15px] font-semibold tracking-tight text-foreground">{title}</span>
                  {bundle.business_capability ? (
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">业务能力已登记</span>
                  ) : copy ? (
                    <span className="rounded-full bg-zinc-100 px-2 py-0.5 text-[10px] text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">{copy.category}</span>
                  ) : null}
                </div>
                {description ? <p className="text-[12px] leading-5 text-zinc-600 dark:text-zinc-400">{description}</p> : null}
                {tags.length ? (
                  <div className="mt-1 flex flex-wrap gap-1.5">
                    {tags.map(tag => (
                      <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400" key={tag}>{tag}</span>
                    ))}
                  </div>
                ) : null}
              </button>
            )
          })}
          {installedBundles.length === 0 && <div className="text-xs text-muted-foreground">当前运行时没有可用的岗位模板</div>}
        </div>
      </section>

      <section>
        <div className="mb-3 flex items-baseline justify-between">
          <h2 className="text-sm font-medium text-foreground">我的员工</h2>
          <span className="text-[11px] text-muted-foreground">{myEmployees.length} 名员工</span>
        </div>
        {myEmployees.length === 0 ? (
          <div className="rounded-xl border border-dashed px-4 py-6 text-center text-sm text-muted-foreground">
            还没有员工。请先从上方选择一个岗位模板。
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-2">
            {myEmployees.map(employee => {
              const serverRole = employee.bundle_id
                ? installedBundles.find(bundle => bundle.bundle_id === employee.bundle_id)?.role_name
                : undefined

              const roleTitle = serverRole || (employee.bundle_id ? ROLE_COPY[employee.bundle_id]?.title : undefined)

              const stateLabel = employee.state === 'running'
                ? '工作中'
                : employee.state === 'stopped'
                  ? '待配置或待启动'
                  : employee.state === 'starting'
                    ? '正在启动'
                    : employee.state === 'error'
                      ? '需要处理'
                      : '正在建立'

              return (
                <div className="rounded-2xl border border-black/[0.08] bg-white p-4 shadow-[0_1px_2px_rgba(16,24,40,0.04),0_6px_18px_rgba(16,24,40,0.05)] dark:border-white/[0.1] dark:bg-zinc-900" key={employee.employee_id}>
                  <div className="flex items-start justify-between gap-3">
                    <div>
                      <h3 className="text-[15px] font-semibold text-foreground">{employee.name || '未命名员工'}</h3>
                      <p className="mt-0.5 text-[12px] text-muted-foreground">{roleTitle ?? '自定义岗位'}</p>
                    </div>
                    <span className={cn(
                      'rounded-full px-2 py-0.5 text-[10px]',
                      employee.state === 'running' ? 'bg-success/10 text-success' :
                        employee.state === 'error' ? 'bg-red-500/10 text-red-700 dark:text-red-400' :
                          'bg-amber-500/10 text-amber-700 dark:text-amber-400'
                    )}>{stateLabel}</span>
                  </div>
                  {employee.error ? <p className="mt-2 text-[11px] text-red-600">{employee.error}</p> : null}
                  <EmployeeWorkspaceBindingPanel
                    call={call}
                    employeeId={employee.employee_id}
                    employeeName={employee.name || '未命名员工'}
                  />
                  <div className="mt-4 flex gap-2 border-t border-black/[0.06] pt-3 dark:border-white/[0.08]">
                    <Button onClick={() => openRenameDialog(employee)} size="sm" type="button" variant="outline">
                      修改姓名
                    </Button>
                    <Button onClick={() => configureEmployee(employee)} size="sm" type="button" variant="outline">
                      设置配置
                    </Button>
                    {employee.state !== 'running' ? (
                      <Button disabled={employee.state === 'starting'} onClick={() => setPendingStart(employee)} size="sm" type="button">
                        启动员工
                      </Button>
                    ) : (
                      <Button onClick={() => setStatus(`「${employee.name}」已在当前页面准备就绪，请从这里调整设置。`)} size="sm" type="button">
                        进入员工
                      </Button>
                    )}
                  </div>
                </div>
              )
            })}
          </div>
        )}
      </section>

      {status && <div className={cn('rounded-md px-3 py-2 text-xs', status.startsWith('✅') ? 'bg-accent/40' : 'bg-destructive/10')}>{status}</div>}


      <Dialog onOpenChange={open => !open && setConfiguringEmployee(null)} open={configuringEmployee !== null}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>员工模型配置</DialogTitle>
            <DialogDescription>
              {configuringEmployee ? `为「${configuringEmployee.name}」设置主模型和备用模型。` : ''}
            </DialogDescription>
          </DialogHeader>
          {configuringEmployee && !configLoaded ? (
            <div className="py-4 text-center text-xs text-muted-foreground">正在读取当前配置…</div>
          ) : configuringEmployee ? (
            <div className="grid gap-3 text-sm">
              <MainModelSelector
                model={employeeConfig.model}
                onModelChange={model => setEmployeeConfig(prev => ({ ...prev, model }))}
                onProviderChange={provider => setEmployeeConfig(prev => ({ ...prev, provider }))}
                onProvidersRefresh={setModelProviders}
                provider={employeeConfig.provider}
                providers={modelProviders}
              />
              <fieldset className="grid gap-2">
                <legend className="text-xs text-muted-foreground">备用模型方式</legend>
                <div className="grid grid-cols-3 gap-2">
                  {([
                    ['auto', '自动选择'],
                    ['off', '关闭备用'],
                    ['manual', '手动设置'],
                  ] as const).map(([mode, label]) => (
                    <Button
                      aria-pressed={employeeConfig.fallback.mode === mode}
                      key={mode}
                      onClick={() => setEmployeeConfig(prev => ({
                        ...prev,
                        fallback: mode === 'manual'
                          ? prev.fallback.mode === 'manual' ? prev.fallback : { mode: 'manual', models: [{ providerId: '', modelId: '' }] }
                          : { mode },
                      }))}
                      size="sm"
                      type="button"
                      variant={employeeConfig.fallback.mode === mode ? 'default' : 'outline'}
                    >
                      {label}
                    </Button>
                  ))}
                </div>
              </fieldset>
              {employeeConfig.fallback.mode === 'manual' ? (
                <div className="grid gap-2">
                  {employeeConfig.fallback.models.map((fallbackModel, index) => (
                    <div className="grid grid-cols-[1fr_1fr_auto] gap-2" key={index}>
                      <MainModelSelector
                        className="col-span-2"
                        model={fallbackModel.modelId}
                        modelLabel={`备用模型 ${index + 1}`}
                        onModelChange={modelId => setEmployeeConfig(prev => prev.fallback.mode === 'manual' ? {
                          ...prev,
                          fallback: { ...prev.fallback, models: prev.fallback.models.map((item, itemIndex) => itemIndex === index ? { ...item, modelId } : item) },
                        } : prev)}
                        onProviderChange={providerId => setEmployeeConfig(prev => prev.fallback.mode === 'manual' ? {
                          ...prev,
                          fallback: { ...prev.fallback, models: prev.fallback.models.map((item, itemIndex) => itemIndex === index ? { ...item, providerId } : item) },
                        } : prev)}
                        onProvidersRefresh={setModelProviders}
                        provider={fallbackModel.providerId}
                        providerLabel={`备用服务商 ${index + 1}`}
                        providers={modelProviders}
                      />
                      <Button
                        aria-label={`删除备用模型 ${index + 1}`}
                        disabled={
                          employeeConfig.fallback.mode !== 'manual' || employeeConfig.fallback.models.length === 1
                        }
                        onClick={() => setEmployeeConfig(prev => prev.fallback.mode === 'manual' ? {
                          ...prev,
                          fallback: { ...prev.fallback, models: prev.fallback.models.filter((_, itemIndex) => itemIndex !== index) },
                        } : prev)}
                        size="sm"
                        type="button"
                        variant="ghost"
                      >
                        删除
                      </Button>
                    </div>
                  ))}
                  <Button onClick={() => setEmployeeConfig(prev => prev.fallback.mode === 'manual' ? {
                    ...prev,
                    fallback: { ...prev.fallback, models: [...prev.fallback.models, { providerId: '', modelId: '' }] },
                  } : prev)} size="sm" type="button" variant="outline">
                    添加备用模型
                  </Button>
                </div>
              ) : null}
              <p className="text-[11px] text-muted-foreground">
                保存后会在启动员工时生效。若留空主模型名称，将沿用你当前的模型设置。
              </p>
            </div>
          ) : null}
          <DialogFooter className="gap-2">
            <Button onClick={() => setConfiguringEmployee(null)} type="button" variant="outline">
              取消
            </Button>
            <Button disabled={configSaving} onClick={() => void saveEmployeeConfig()} type="button">
              {configSaving ? '保存中…' : '保存配置'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={open => !open && closeRenameDialog()} open={renamingEmployee !== null}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>修改员工姓名</DialogTitle>
            <DialogDescription>
              {renamingEmployee ? `修改「${renamingEmployee.name}」的姓名。岗位保持不变。` : ''}
            </DialogDescription>
          </DialogHeader>
          <Input
            aria-label="员工姓名"
            autoFocus
            maxLength={80}
            onChange={event => setRenameName(event.target.value)}
            placeholder="请输入员工姓名"
            value={renameName}
          />
          {renameName.trim().length > 80 ? <p className="text-xs text-destructive">姓名不能超过 80 个字符</p> : null}
          {renameError ? <p className="text-xs text-destructive" role="alert">{renameError}</p> : null}
          <DialogFooter className="gap-2">
            <Button onClick={closeRenameDialog} type="button" variant="outline">取消</Button>
            <Button disabled={renameSaving || !renameName.trim() || renameName.trim().length > 80} onClick={() => void renameEmployee()} type="button">
              {renameSaving ? '保存中…' : '保存姓名'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={open => {
        if (!open) {
          setPendingStart(null)
        }
      }} open={pendingStart !== null}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>确认启动员工</DialogTitle>
            <DialogDescription>
              将启动「{pendingStart?.name ?? ''}」。启动后会按已保存的模型和工作设置持续运行。
            </DialogDescription>
          </DialogHeader>
          <div className="rounded-xl border bg-muted/30 px-4 py-3 text-sm">
            <div className="font-medium">{pendingStart?.name}</div>
            <div className="mt-1 text-xs text-muted-foreground">
              {pendingStart
                ? installedBundles.find(bundle => bundle.bundle_id === pendingStart.bundle_id)?.role_name ||
                  ROLE_COPY[pendingStart.bundle_id ?? '']?.title ||
                  '员工'
                : ''}{' '}
              · 当前状态：待启动
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button onClick={() => {
              setPendingStart(null)
            }} type="button" variant="outline">
              暂不启动
            </Button>
            <Button onClick={() => {
              if (!pendingStart) {return}
              const employee = pendingStart
              setPendingStart(null)
              void startEmployee(employee)
            }} type="button">
              确认启动
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={open => !open && setPreviewBundle(null)} open={previewBundle !== null}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{previewBundle ? previewBundle.role_name || ROLE_COPY[previewBundle.bundle_id]?.title || previewBundle.bundle_id : ''}</DialogTitle>
            {previewBundle ? (
              <DialogDescription className="text-[13px] leading-6">
                {previewBundle.business_capability?.work_object ||
                  ROLE_COPY[previewBundle.bundle_id]?.summary ||
                  '这个岗位模板可以新建为独立员工。'}
              </DialogDescription>
            ) : null}
          </DialogHeader>
          {previewBundle ? (
            <div className="grid gap-3 rounded-xl bg-zinc-50 p-3 text-[12px] dark:bg-zinc-900">
              <CapabilityList items={previewBundle.business_capability?.work_object ? [previewBundle.business_capability.work_object] : []} label="岗位工作" />
              <CapabilityList items={previewBundle.business_capability?.default_allowed ?? []} label="允许" />
              <CapabilityList items={previewBundle.business_capability?.confirmation_required ?? []} label="需确认" />
              <CapabilityList items={previewBundle.business_capability?.default_denied ?? []} label="默认关闭" />
              <div>
                <div className="mb-1 font-medium text-foreground">交付物</div>
                <div className="flex flex-wrap gap-1.5">
                  {(previewBundle.business_capability?.deliverables ?? []).map(item => (
                    <span className="rounded-md border bg-white px-2 py-1 text-muted-foreground dark:bg-zinc-950" key={item}>{item}</span>
                  ))}
                </div>
              </div>
              <div>
                <div className="mb-1 font-medium text-foreground">安全说明</div>
                <div className="text-muted-foreground">{previewBundle.business_capability?.safety_note ?? '—'}</div>
              </div>
            </div>
          ) : null}
          {previewBundle ? (
            <div className="flex flex-wrap gap-1.5">
              {(previewBundle.business_capability?.default_allowed ?? []).slice(0, 3).map(tag => (
                <span className="rounded-md bg-zinc-100 px-2 py-0.5 text-[11px] text-zinc-600 dark:bg-zinc-800 dark:text-zinc-400" key={tag}>{tag}</span>
              ))}
            </div>
          ) : null}
          <DialogFooter className="gap-2 sm:justify-between">
            <Button onClick={() => setPreviewBundle(null)} type="button" variant="ghost">
              再看看
            </Button>
            <Button
              onClick={() => {
                setCreatingBundle(previewBundle)
                setPreviewBundle(null)
              }}
              type="button"
            >
              新建员工
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog onOpenChange={open => !open && setCreatingBundle(null)} open={creatingBundle !== null}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>新建{creatingBundle ? creatingBundle.role_name || ROLE_COPY[creatingBundle.bundle_id]?.title || '' : ''}</DialogTitle>
            <DialogDescription>
              给这名员工取一个名字，方便以后区分。同一个岗位可以建多名员工，比如「前端开发·小林」「前端开发·小周」。
            </DialogDescription>
          </DialogHeader>
          <Input
            autoFocus
            onChange={event => setEmployeeName(event.target.value)}
            placeholder="员工名字，例如：小林"
            value={employeeName}
          />
          <DialogFooter className="gap-2">
            <Button onClick={() => setCreatingBundle(null)} type="button" variant="ghost">
              取消
            </Button>
            <Button disabled={creating} onClick={() => void prepareBundle()} type="button">
              {creating ? '正在建立档案…' : '下一步：配置模型'}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  )
}

function CapabilityList({ label, items }: { label: string; items: readonly string[] }) {
  return (
    <div>
      <div className="mb-1 font-medium text-foreground">{label}</div>
      <ul className="list-inside list-disc space-y-1 text-muted-foreground">
        {items.map(item => <li key={item}>{item}</li>)}
      </ul>
    </div>
  )
}
