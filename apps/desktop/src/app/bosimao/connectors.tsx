import './connectors.css'

import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useRef, useState } from 'react'

import { PlatformIcon } from '@/components/connector-platform-icon'
// E2.4（v0.2）：MCP 市场卡片组件（市场区块渲染单元；安装闭环 v0.3 接入）
import { McpMarketCard, type McpMarketCardI18n } from '@/components/mcp-market-card'
import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Input } from '@/components/ui/input'
import { Switch } from '@/components/ui/switch'
import { useI18n } from '@/i18n/context'
import {
  activateSkillBinding,
  CONNECTOR_MANIFESTS,
  CONNECTOR_NAMESPACE_PREFIX,
  mockPlatformTools,
  mockShopName,
  UPCOMING_ICON_SOURCES,
  UPCOMING_PLATFORMS
} from '@/lib/mcp-connector-registry'
import {
  type ConnectorTokenSet,
  defaultTokenCipher,
  persistConnectorToken,
  readConnectorToken
} from '@/lib/mcp-dashboard-oauth'
// E2.4（v0.2）：MCP 市场目录数据源（静态 25 项；搜索客户端过滤——技术面 §3.4 口径）
import {
  filterMcpCatalog,
  getMcpCatalogItem,
  loadInstalledMarketItems,
  markMarketItemInstalled,
  mcpCatalogStats
} from '@/lib/mcp-market-catalog'
// E2.3（P0-1）：装配层唯一生产消费点——接入/重连走 createPlatformAssembly 真实链路，
// mockAuthorizePlatform 降级为测试夹具/演示模式（mock 数据仅经装配层 demo 路径流出）
import {
  createMarketAssembly,
  createPlatformAssembly,
  type MarketAssembly,
  type PlatformAssembly
} from '@/lib/mcp-platform-assembly'
import { type ConnectorRuntimeStatus, createRuntimeStatusMachine } from '@/lib/mcp-runtime-status'
import { cn } from '@/lib/utils'
import { addMcpServer, testMcpServer } from '@/hermes'
import { $gateway } from '@/store/gateway'
import { $gatewayState, setGatewayState } from '@/store/session'

// E2.3（v0.5，e2e F1）：断线信号注入钩子——驱动真实信号链
// （setGatewayState → $gatewayState 变更 → 状态机 disconnected → 徽标），非 mock 直调。
// 审计 F1-B 推荐方案；信号仍经 $gatewayState 进入 UI，仅来源由测试钩子驱动。
if (typeof window !== 'undefined') {
  ;(window as { __bosimaoGatewayTestHooks?: { setGatewayState: (next: string) => void } }).__bosimaoGatewayTestHooks = {
    setGatewayState: next => setGatewayState(next as never)
  }
}

interface McpTemplate {
  id: string
  label: string
  description: string
  category: string
  fields: TemplateField[]
}

interface TemplateField {
  key: string
  label: string
  secret: boolean
  hintUrl?: string
}

interface McpServer {
  name: string
  enabled: boolean
  command: string
  args: string[]
  url: string
  transport: string
}

type WebviewElement = React.DetailedHTMLProps<React.HTMLAttributes<HTMLElement>, HTMLElement> & {
  src?: string
  partition?: string
  allowpopups?: string
}
const WebView = 'webview' as unknown as React.ComponentType<WebviewElement>

// ---------------------------------------------------------------------------
// Clipboard key auto-fill + in-app browser (keep from previous iterations)
// ---------------------------------------------------------------------------
interface PasteWatch {
  key: string
  baseline: string
  timer: number
}

function readClipboardText(): Promise<string> {
  const desktop = (window as { hermesDesktop?: { readClipboard?: () => Promise<string> } }).hermesDesktop

  if (!desktop?.readClipboard) {
    return Promise.resolve('')
  }

  return desktop.readClipboard().catch(() => '')
}

// E2.2 v0.1：platformBrandLetter（自创首字母）已删除——v1.3 Owner 批评修正点，
// 图标改用 PlatformIcon 组件（Simple Icons 官方字形 / 官方资源 / monogram 受控降级）。

/**
 * 波斯猫店铺接入中心：默认展示完整开店接入（分类卡片），客户一眼看到全部可用接入。
 * 点击卡片即可添加（填名称 + 需要的凭证）。已接入列表单独展示。
 */
export function BosimaoConnectorsPage() {
  const gateway = useStore($gateway)
  const { t } = useI18n()
  const [templates, setTemplates] = useState<McpTemplate[]>([])
  const [servers, setServers] = useState<McpServer[]>([])
  const [adding, setAdding] = useState(false)
  const [template, setTemplate] = useState('')
  const [name, setName] = useState('')
  const [fields, setFields] = useState<Record<string, string>>({})
  const [status, setStatus] = useState('')
  const [busy, setBusy] = useState(false)
  const [awaitingKey, setAwaitingKey] = useState<string | null>(null)
  const [pasteStatus, setPasteStatus] = useState('')
  const pasteWatchRef = useRef<PasteWatch | null>(null)
  const [browserUrl, setBrowserUrl] = useState<string | null>(null)
  // E2.4（v0.2）：MCP 市场搜索关键字（客户端过滤；安装闭环 v0.3 接入）
  const [marketQuery, setMarketQuery] = useState('')
  // E2.4（v0.3）：已安装目录项 id 列表（localStorage 持久化——复用 SkillBinding store 模式）
  const [installedMarketIds, setInstalledMarketIds] = useState<string[]>(() => loadInstalledMarketItems())
  // E2.4（v0.3）：正在安装/授权中的目录项 id（安装按钮 disabled + 「授权中…」）
  const [installingMarketId, setInstallingMarketId] = useState<string | null>(null)
  // T-FIX-001：安装/连接失败文案（真实接线诚实报错——不假装授权、不假装已装）
  const [installError, setInstallError] = useState<{ id: string; message: string } | null>(null)

  // 零术语呈现层（任务卡 §4 B）：connector.* 键区可选读取，test 无 I18nProvider 时兜底。
  const shopPage = t.connector?.page
  const shopScene = t.connector?.scene
  const shopBadge = t.connector?.badge
  const shopStatus = t.connector?.status
  const shopOauth = t.connector?.oauth
  const shopSkill = t.connector?.skill
  const shopError = t.connector?.error
  const shopSafety = t.connector?.safety
  // E2.4（v0.2）：MCP 市场键区（浏览/搜索/安装/已安装/授权中/来源/官方/社区）
  const shopMarket = t.connector?.market

  // ── E2 连接状态（QA 修复：运行态 UI 接线）───────────────────────────────
  // 每平台：已连接 token（经 secrets 桥解密）+ 运行态快照（createRuntimeStatusMachine）
  const [connectors, setConnectors] = useState<
    Record<string, { token: ConnectorTokenSet | null; runtime: ConnectorRuntimeStatus }>
  >({})

  const [connecting, setConnecting] = useState<string | null>(null)
  const [lastError, setLastError] = useState<{ platform: string; code: 'timeout' | 'expired' | 'risk' } | null>(null)
  const runtimeMachinesRef = useRef<Map<string, ReturnType<typeof createRuntimeStatusMachine>>>(new Map())
  // E2.3（P0-1）：每平台生产装配实例（唯一消费点；装配层接线 unauthorized/throttled/network → 状态机）
  const assembliesRef = useRef<Map<string, PlatformAssembly>>(new Map())
  // E2.4（v0.3）：已安装目录项装配实例（mock 闭环——callTool 走 demo 链路，不连接外部 server）
  const marketAssembliesRef = useRef<Map<string, MarketAssembly>>(new Map())
  const [toolResults, setToolResults] = useState<Record<string, { tool: string; text: string }>>({})

  const cipherRef = useRef(defaultTokenCipher())

  const updateConnectorRuntime = useCallback((platform: string, runtime: ConnectorRuntimeStatus) => {
    setConnectors(prev => {
      const current = prev[platform]

      return current ? { ...prev, [platform]: { ...current, runtime } } : prev
    })
  }, [])

  // 初始化运行态状态机（每个平台一个；E2=观测/上报+阈值判定，gateway=实际重连）
  useEffect(() => {
    const machines = runtimeMachinesRef.current
    const assemblies = assembliesRef.current

    for (const m of CONNECTOR_MANIFESTS) {
      if (machines.has(m.platform)) {
        continue
      }

      const machine = createRuntimeStatusMachine(
        snapshot => updateConnectorRuntime(m.platform, snapshot.status),
        () => {
          // 触发重连（E2.3：走装配层真实链路——真实 refresh 续期 / 演示模式演示 token；
          // 原 mockAuthorizePlatform 重连路径已由装配层接管，mock 降级为测试夹具）
          void assemblies
            .get(m.platform)
            ?.reconnect({ storeId: 'default' })
            .then(result => {
              if (!result.ok || !result.token) {
                // 重连失败：不在此再反馈 disconnected —— 状态机在 beginRetry 时已调度
                // 3 次/10s 自动重试判定（scheduleNextRetry），此处若再触发 disconnected
                // 会形成 catch→disconnected→beginRetry→triggerReconnect 同步死循环
                // （QA2 断线用例 mock 持续 reject 时 worker OOM 暴露）。
                // 职责边界不变：E2=观测/上报+阈值判定，gateway=实际重连。
                return
              }

              void persistConnectorToken(
                cipherRef.current,
                `${CONNECTOR_NAMESPACE_PREFIX}${m.platform}`,
                result.token
              )
              machine.handleEvent({ type: 'reconnected' })
            })
            .catch(() => {
              // 同上：重连失败由状态机 3 次/10s 判定兜底，此处不重复触发 disconnected
            })
        }
      )

      machines.set(m.platform, machine)
      // 装配层（P0-1）：真实凭据未配置时进入演示模式；token 读取走 secrets 桥（R4 namespace）
      assemblies.set(
        m.platform,
        createPlatformAssembly(m.platform, {
          runtime: machine,
          tokenReader: async storeId =>
            readConnectorToken(
              cipherRef.current,
              storeId && storeId !== 'default'
                ? `${CONNECTOR_NAMESPACE_PREFIX}${m.platform}.${storeId}`
                : `${CONNECTOR_NAMESPACE_PREFIX}${m.platform}`
            )
        })
      )
    }

    return () => {
      for (const machine of machines.values()) {
        machine.dispose()
      }

      machines.clear()
      assemblies.clear()
    }
  }, [updateConnectorRuntime])

  // ── gateway 断线事件源订阅（QA3 硬门：消化度 #7 真实信号源）──────────────
  // 职责边界（S5）：E2 状态机=观测/上报 + 阈值判定，gateway=实际连接/重连。
  // 信号源 = @/store/session 的 $gatewayState（真实 socket 状态链）：
  //   HermesGateway.onState → reportPrimaryGatewayState → setGatewayState → $gatewayState。
  //   （$gateway 原子仅 profile 切换/激活停用/卸载时 .set，不随 socket 变化，QA3 已确认。）
  // 断线（open→closed/error）驱动状态机 disconnected → 徽标「正在恢复连接…」；
  // 恢复（→open）驱动 reconnected → 徽标「连接正常」。idle/connecting 不动作。
  useEffect(() => {
    let prev = $gatewayState.get()

    const off = $gatewayState.listen(current => {
      if (current === prev) {
        return
      }

      const wasOpen = prev === 'open'
      prev = current

      if (current === 'open') {
        // 恢复：驱动全部平台进入 reconnected
        for (const m of CONNECTOR_MANIFESTS) {
          runtimeMachinesRef.current.get(m.platform)?.handleEvent({ type: 'reconnected' })
        }
      } else if (wasOpen && (current === 'closed' || current === 'error')) {
        // 主连接断开：驱动全部已连接平台进入断线状态（E2 只观测/上报，不触发重连动作）
        for (const m of CONNECTOR_MANIFESTS) {
          runtimeMachinesRef.current.get(m.platform)?.handleEvent({ type: 'disconnected' })
        }
      }
    })

    return off
  }, [])

  // 启动时读取已存 token（经 secrets 桥解密）
  useEffect(() => {
    let cancelled = false

    const loadTokens = async () => {
      for (const m of CONNECTOR_MANIFESTS) {
        if (cancelled) {
          return
        }

        const token = await readConnectorToken(cipherRef.current, `${CONNECTOR_NAMESPACE_PREFIX}${m.platform}`)

        if (cancelled) {
          return
        }

        if (token) {
          setConnectors(prev => ({ ...prev, [m.platform]: { token, runtime: 'connected' } }))
          runtimeMachinesRef.current.get(m.platform)?.handleEvent({ type: 'connected' })
        }
      }
    }

    void loadTokens()

    return () => {
      cancelled = true
    }
  }, [])

  /**
   * QA-1：场景卡「接入店铺」→ 装配层接入（真实 = 授权 URL；演示 = 演示 token）→
   * persistConnectorToken 走 secrets 桥 → 已连接徽标。（E2.3 P0-1：mockAuthorizePlatform
   * 已降级为测试夹具，生产接入路径统一经装配层。）
   */
  const connectPlatform = useCallback(async (platform: string) => {
    setConnecting(platform)
    setLastError(null)

    try {
      const assembly = assembliesRef.current.get(platform)
      const result = assembly ? await assembly.connect({ storeId: 'default' }) : null

      if (!result || !result.ok) {
        // 接入失败（如真实凭据未配置/平台侧拒绝）——记录为 risk 型错误（平台风控语义），
        // 中文四要素展示于卡片（S17 消费链）
        setLastError({ platform, code: 'risk' })

        return
      }

      if (result.mode === 'real' && result.url) {
        // 真实授权 URL 已构建（code 兜底主路径）；完整 OAuth 回跳/粘贴 code 流程
        // 留 08-15 集成节点（凭据配置就绪后启用）。此处不静默宣称已连接。
        setStatus(`真实授权链接已生成（${result.flowId}），授权回跳流程集成节点启用`)

        return
      }

      if (!result.token) {
        setLastError({ platform, code: 'risk' })

        return
      }

      const ok = await persistConnectorToken(cipherRef.current, `${CONNECTOR_NAMESPACE_PREFIX}${platform}`, result.token)

      if (!ok) {
        // persist 失败（如 secrets 桥不可用）——记录为 risk 型错误（平台风控语义），
        // 中文四要素展示于卡片（S17 消费链）
        setLastError({ platform, code: 'risk' })

        return
      }

      setConnectors(prev => ({ ...prev, [platform]: { token: result.token!, runtime: 'connected' } }))
      runtimeMachinesRef.current.get(platform)?.handleEvent({ type: 'connected' })
      activateSkillBinding(platform)
    } catch (error) {
      setLastError({ platform, code: 'timeout' })
      void error
    } finally {
      setConnecting(null)
    }
  }, [])

  /** E2.3（P0-1）：「能干什么」工具真实调用（装配层 callTool → client→错误映射→状态机回调）。 */
  const callPlatformTool = useCallback(async (platform: string, tool: string) => {
    const assembly = assembliesRef.current.get(platform)

    if (!assembly) {
      return
    }

    const result = await assembly.callTool({ storeId: 'default', tool, args: {} })

    const text = result.ok
      ? '✅ 调用成功'
      : result.demoMode
        ? '演示模式：未接真实 API（平台接入真实化排期跟进）'
        : result.error?.kind === 'unauthorized'
          ? '需要重新授权'
          : result.error?.kind === 'throttled'
            ? '平台繁忙，稍后重试'
            : '调用失败，请稍后重试'

    setToolResults(prev => ({ ...prev, [platform]: { tool, text } }))
  }, [])

  /** QA-3：一键重连（消费 connector.status.reconnect）。 */
  const reconnectPlatform = useCallback((platform: string) => {
    runtimeMachinesRef.current.get(platform)?.reconnectNow()
  }, [])

  /**
   * T-FIX-001：市场一键安装真实接线（真装→真连→真读回；失败诚实报错）。
   * 安装 = 目录项 server 定义 → POST /api/mcp/servers 真写 profile mcp_servers
   * （与 hermes mcp list 同一数据层）→ test 真连（后端真实 spawn/握手/listTools，
   * 60s 超时）→ 成功才持久化「已安装」（localStorage 仅缓存展示，真源 = profile）。
   * 无 server 定义的条目：诚实提示「待配置凭据」，不假装授权、不假装已装。
   */
  const installMarketItem = useCallback(async (id: string) => {
    const item = getMcpCatalogItem(id)

    if (!item || installedMarketIds.includes(id)) {
      return
    }

    setInstallingMarketId(id)
    setInstallError(null)

    try {
      if (!item.server) {
        setInstallError({
          id,
          message: '该连接器需先配置平台凭据（OAuth/API Key）后开通安装，暂不支持一键安装'
        })

        return
      }

      // 真装：写 profile mcp_servers（后端 409 = 重名已存在；4xx = 配置被安全策略拒绝）
      const serverName = item.server.name ?? `mcp-market.${id}`
      await addMcpServer({
        name: serverName,
        url: item.server.url,
        command: item.server.command,
        args: item.server.args,
        env: item.server.env,
        auth: item.server.auth
      })

      // 真连：后端真实 spawn/握手/listTools——工具清单为真实返回，非 mock 回显
      const test = await testMcpServer(serverName)

      if (!test.ok) {
        setInstallError({
          id,
          message: `连接失败：${test.error ?? '服务无响应，请检查配置后重试'}`
        })

        return
      }

      // 成功才持久化「已安装」
      setInstalledMarketIds(markMarketItemInstalled(id))
    } catch (err) {
      setInstallError({
        id,
        message: `安装失败：${err instanceof Error ? err.message : '网络错误，请稍后重试'}`
      })
    } finally {
      setInstallingMarketId(null)
    }
  }, [installedMarketIds])

  /** E2.4（v0.4）：已安装项装配层恢复注册（持久化恢复场景——刷新后未走 installMarketItem，
   *  装配实例从目录重建；L2 只读过滤随之生效）。 */
  useEffect(() => {
    for (const id of installedMarketIds) {
      if (marketAssembliesRef.current.has(id)) {
        continue
      }

      const item = getMcpCatalogItem(id)

      if (item) {
        marketAssembliesRef.current.set(id, createMarketAssembly(item))
      }
    }
  }, [installedMarketIds])

  /** E2.4（v0.4）：待确认的 L2 社区写工具（confirm 对话框 mock——任务卡 §3.3）。 */
  const [pendingWriteConfirm, setPendingWriteConfirm] = useState<{ id: string; tool: string; name: string } | null>(null)

  /** E2.4（v0.3）：已安装目录项工具调用（装配层 callTool demo 链路；技能列表消费）。
   *  v0.4 安全分级：L2 社区项写工具先过 confirm 对话框（确认后才放行 callTool）。 */
  const callMarketTool = useCallback(async (id: string, tool: string) => {
    const item = getMcpCatalogItem(id)
    const assembly = marketAssembliesRef.current.get(id)

    if (!assembly || !item) {
      return
    }

    // 只读默认（任务卡 §3.3）：L2 社区项写工具 → 先 confirm（写操作不可静默放行）
    if (item.securityTier === 'L2' && !assembly.listTools().includes(tool)) {
      setPendingWriteConfirm({ id, tool, name: item.name })

      return
    }

    const result = await assembly.callTool({ tool, args: {} })

    setToolResults(prev => ({
      ...prev,
      [`mcp-market:${id}`]: {
        tool,
        text: result.ok
          ? '✅ 调用成功'
          : result.demoMode
            ? '演示模式：未接真实 API（工具真实化排期跟进）'
            : '调用失败，请稍后重试'
      }
    }))
  }, [])

  /** E2.4（v0.4）：confirm 确认 → 放行 L2 写工具调用（mock：授权后仍 demo 模式）。 */
  const confirmWriteTool = useCallback(async () => {
    const pending = pendingWriteConfirm

    if (!pending) {
      return
    }

    setPendingWriteConfirm(null)

    const result = await marketAssembliesRef.current
      .get(pending.id)
      ?.callTool({ tool: pending.tool, args: {} })

    setToolResults(prev => ({
      ...prev,
      [`mcp-market:${pending.id}`]: {
        tool: pending.tool,
        text: result?.ok
          ? '✅ 调用成功'
          : result?.demoMode
            ? '演示模式：未接真实 API（工具真实化排期跟进）'
            : '调用失败，请稍后重试'
      }
    }))
  }, [pendingWriteConfirm])

  const cancelWriteConfirm = useCallback(() => {
    setPendingWriteConfirm(null)
  }, [])

  const call = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      return gateway?.request(method, params)
    },
    [gateway]
  )

  const stopPasteWatch = useCallback(() => {
    if (pasteWatchRef.current?.timer) {
      window.clearInterval(pasteWatchRef.current.timer)
    }

    pasteWatchRef.current = null
  }, [])

  const startPasteWatch = useCallback(
    async (fieldKey: string) => {
      stopPasteWatch()
      const baseline = await readClipboardText()
      setAwaitingKey(fieldKey)
      setPasteStatus('等待粘贴凭证…（复制后自动填入）')

      const timer = window.setInterval(() => {
        void readClipboardText().then(text => {
          if (!text || text === baseline || text === fields[fieldKey]) {
            return
          }

          setFields(prev => ({ ...prev, [fieldKey]: text }))
          setAwaitingKey(null)
          setPasteStatus('✅ 已自动回填，可保存接入')
          stopPasteWatch()
        })
      }, 1000)

      pasteWatchRef.current = { key: fieldKey, baseline, timer }
    },
    [fields, stopPasteWatch]
  )

  const closeInAppBrowser = useCallback(() => {
    setBrowserUrl(null)
    setAwaitingKey(null)
    setPasteStatus('')
    stopPasteWatch()
  }, [stopPasteWatch])

  const openInAppBrowser = useCallback(
    (url: string, fieldKey: string) => {
      setBrowserUrl(url)
      void startPasteWatch(fieldKey)
    },
    [startPasteWatch]
  )

  useEffect(() => {
    return () => stopPasteWatch()
  }, [stopPasteWatch])

  const load = useCallback(async () => {
    if (!gateway) {
      return
    }

    try {
      const info = (await call('bosimao.mcp.list')) as { templates?: McpTemplate[]; servers?: McpServer[] }
      setTemplates(info.templates ?? [])
      setServers(info.servers ?? [])
    } catch (error) {
      setStatus('接入服务暂不可用，请稍后重试')
    }
  }, [gateway, call])

  useEffect(() => {
    void load()
  }, [load])

  function startAdd(templateId: string) {
    setTemplate(templateId)
    setName('')
    setFields({})
    setStatus('')
    setAwaitingKey(null)
    setPasteStatus('')
    setAdding(true)
  }

  async function addServer() {
    if (!gateway || !name.trim()) {
      setStatus('请填写店铺名称')

      return
    }

    setBusy(true)
    setStatus('')

    try {
      await call('bosimao.mcp.set', { name: name.trim(), template, fields })
      setStatus(`✅ 店铺「${name.trim()}」已接入`)
      setAdding(false)
      void load()
    } catch (error) {
      setStatus(`接入失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function toggleEnabled(s: McpServer, enabled: boolean) {
    if (!gateway) {return}
    setBusy(true)

    try {
      await call('bosimao.mcp.set', { name: s.name, enabled })
      setStatus(`✅ 「${s.name}」已${enabled ? '启用' : '停用'}`)
      void load()
    } catch (error) {
      setStatus(`操作失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function testServer(s: McpServer) {
    if (!gateway) {return}
    setBusy(true)
    setStatus('')

    try {
      const result = (await call('bosimao.mcp.test', { name: s.name })) as { ok?: boolean; detail?: string; error?: string }
      setStatus(result.ok ? `✅ 「${s.name}」：${result.detail ?? '正常'}` : `❌ 「${s.name}」：${result.error ?? '失败'}`)
    } catch (error) {
      setStatus(`测试失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  async function removeServer(s: McpServer) {
    if (!gateway) {return}
    setBusy(true)

    try {
      const result = (await call('bosimao.mcp.remove', { name: s.name })) as { removed?: boolean }
      setStatus(result.removed ? `🗑️ 「${s.name}」已删除` : '删除失败：该接入不存在')
      void load()
    } catch (error) {
      setStatus(`删除失败：${String(error)}`)
    } finally {
      setBusy(false)
    }
  }

  const activeTemplate = templates.find(t => t.id === template)
  const activeFields = activeTemplate?.fields ?? []
  const categories = Array.from(new Map(templates.map(t => [t.category, t.category])).keys())
  const connectedNames = new Set(servers.map(s => s.name))

  // ── E2.4（v0.2）：MCP 市场数据与 i18n 组装（与自研场景卡同页分区不混层）──────
  const marketStats = mcpCatalogStats()

  const marketResults = filterMcpCatalog(marketQuery)

  const marketI18n: McpMarketCardI18n = {
    official: shopMarket?.official ?? '官方',
    community: shopMarket?.community ?? '社区',
    installed: shopMarket?.installed ?? '已安装',
    install: shopMarket?.install ?? '安装',
    authorizing: shopMarket?.authorizing ?? '授权中…',
    source: shopMarket?.source ?? '查看来源',
    authOauth: shopMarket?.authOauth ?? '账号授权',
    authApikey: shopMarket?.authApikey ?? 'API 密钥',
    authNone: shopMarket?.authNone ?? '无需授权',
    tierL0: shopMarket?.tierL0 ?? '官方全门',
    tierL1: shopMarket?.tierL1 ?? '官方本地',
    tierL2: shopMarket?.tierL2 ?? '社区只读',
    tierL3: shopMarket?.tierL3 ?? '手工接入',
    category: shopMarket?.category ?? {}
  }

  return (
    <div className="flex h-full w-full gap-4 overflow-y-auto p-6">
      <div className="mx-auto flex w-full max-w-4xl flex-col gap-4">
        <div className="flex items-center gap-2">
          <Codicon name="store" />
          <h1 className="text-lg font-semibold">{shopPage?.title ?? '我的店铺'}</h1>
        </div>
        <p className="text-xs text-muted-foreground">
          {shopPage?.subtitle ?? '连接我的店铺，AI 员工马上会干这家店的活。'}
        </p>

        {/* 场景连接器卡（零术语：接入店铺叙事；方案 A manifest 声明 + 一键启用） */}
        <div className="e2-shop-scene">
          <h2 className="mb-1 text-sm font-semibold">{shopPage?.connected ?? '我的店铺'}</h2>
          <div className="e2-shop-scene__grid">
            {CONNECTOR_MANIFESTS.map(m => {
              const platformName = shopScene?.platform?.[m.platform] ?? m.platform
              const authModeCopy = m.authMode === 'read' ? (shopScene?.authReadonly ?? '只查不改，放心') : (shopScene?.authReadwrite ?? '可以查也可以改，每次重要操作你确认')
              const connector = connectors[m.platform]
              const isConnected = !!connector?.token
              const runtime = connector?.runtime ?? 'disconnected'
              // E2.3（P0-3）：权限分级挂载——工具白名单经装配层 listTools()（readonly 过滤写工具）
              const allowedTools = assembliesRef.current.get(m.platform)?.listTools?.()

              const tools =
                allowedTools && allowedTools.length > 0
                  ? mockPlatformTools(m.platform).filter(t => allowedTools.includes(t.name))
                  : mockPlatformTools(m.platform)

              const shopName = connector?.token?.shopName ?? mockShopName(m.platform)
              const cardError = lastError?.platform === m.platform ? lastError : null

              const runtimeBadge = (() => {
                if (runtime === 'connected') {
                  return { cls: 'e2-shop-scene__badge--connected', text: shopStatus?.connected ?? '连接正常' }
                }

                if (runtime === 'reconnecting') {
                  return { cls: 'e2-shop-scene__badge--reconnecting', text: shopStatus?.reconnecting ?? '正在恢复连接…' }
                }

                // E2.3（P1-2）：徽标第 4 态 unauthorized（401/403/缺 token → 需要重新授权）
                if (runtime === 'unauthorized') {
                  return { cls: 'e2-shop-scene__badge--unauthorized', text: shopStatus?.unauthorized ?? '需要重新授权' }
                }

                return { cls: 'e2-shop-scene__badge--disconnected', text: shopStatus?.disconnected ?? '已断开' }
              })()

              return (
                <div className="e2-shop-scene__card" key={m.platform}>
                  <div className="e2-shop-scene__card-header">
                    <div className="e2-shop-scene__brand">
                      {/* E2.2 v0.1：PlatformIcon（Simple Icons 官方字形/官方资源/monogram 受控降级） */}
                      {m.iconSource ? (
                        <PlatformIcon
                          connected={isConnected}
                          iconSource={m.iconSource}
                          platform={m.platform}
                        />
                      ) : (
                        <span aria-hidden="true" className="e2-shop-scene__icon" data-connected={isConnected} data-platform={m.platform} />
                      )}
                      <span className="e2-shop-scene__platform">{platformName}</span>
                      {/* E2.3（图标审计收口 ②）：monogram 卡片级 UI 明示——字母代示 + 原因（title 悬停） */}
                      {m.iconSource?.source === 'monogram' && (
                        <span
                          className="e2-shop-scene__monogram-hint"
                          title={`${shopScene?.monogramReason ?? '官方图标不可得'}: ${m.iconSource.reason}`}
                        >
                          {shopScene?.monogramHint ?? '字母代示'}
                        </span>
                      )}
                    </div>
                    <span className="e2-shop-scene__auth-mode">{authModeCopy}</span>
                  </div>
                  <div className="e2-shop-scene__scene">{m.scene}</div>
                  <div className="e2-shop-scene__capability">
                    {shopScene?.capability ?? '能干什么'}：{m.toolsInclude.length} 项
                  </div>

                  {/* v0.5 场景包：跨境 5 场景声明可点（选品/Listing/客服/订单/利润；深度归 E2.2/E3） */}
                  {m.scenes?.length ? (
                    <div className="flex flex-wrap gap-1">
                      {m.scenes.map(sceneKey => {
                        const sceneName = shopScene?.sceneNames?.[sceneKey] ?? sceneKey

                        return (
                          <button
                            aria-label={`场景：${sceneName}`}
                            className="e2-shop-scene__scene-chip"
                            key={sceneKey}
                            type="button"
                          >
                            {sceneName}
                          </button>
                        )
                      })}
                    </div>
                  ) : null}

                  {/* S16：能干什么（会干的活）列表可点——E2.3 起点击真实调用装配层 callTool */}
                  {isConnected && (
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] font-medium text-muted-foreground">{shopSkill?.title ?? '会干的活'}</span>
                      <div className="flex flex-wrap gap-1">
                        {tools.map(tool => (
                          <button
                            aria-label={shopSkill?.itemAria?.(tool.name) ?? `查看「${tool.name}」能干什么`}
                            className="rounded-full bg-accent/60 px-2 py-0.5 text-[10px] text-foreground transition-colors hover:bg-accent"
                            key={tool.name}
                            onClick={() => void callPlatformTool(m.platform, tool.name)}
                            title={tool.description}
                            type="button"
                          >
                            {tool.description}
                          </button>
                        ))}
                      </div>
                      {toolResults[m.platform] && (
                        <span className="text-[10px] text-muted-foreground">{toolResults[m.platform].text}</span>
                      )}
                    </div>
                  )}

                  {/* 运行态徽标 + 已连接店铺名 */}
                  <div className="flex items-center gap-2">
                    <span className={cn('e2-shop-scene__badge', runtimeBadge.cls)}>{runtimeBadge.text}</span>
                    {isConnected && shopBadge?.connected && (
                      <span className="e2-shop-scene__badge e2-shop-scene__badge--connected">
                        {shopBadge.connected(shopName)}
                      </span>
                    )}
                  </div>

                  {/* QA-3：断线/过期/风控 → 中文四要素 + 一键重连；E2.3（P1-2）unauthorized 态 → 重新授权 */}
                  {(runtime === 'unauthorized' || (!isConnected && runtime === 'disconnected')) && (
                    <div className="rounded-md bg-accent/40 px-2 py-1.5 text-[10px] leading-snug text-muted-foreground">
                      {runtime === 'unauthorized'
                        ? `${shopError?.expiredWhen ?? '授权已过期'}，${shopError?.expiredFix ?? '重新授权即可继续干活'}`
                        : cardError?.code === 'expired'
                          ? `${shopError?.expiredWhen ?? '授权已过期'}，${shopError?.expiredFix ?? '重新授权即可继续干活'}`
                          : cardError?.code === 'risk'
                            ? shopError?.riskControlWhy ?? '平台检测到异常操作，暂时限制了授权'
                            : (shopError?.timeoutWhy ?? '网络不稳定或服务暂时繁忙')}
                      <Button
                        className="ml-1 h-5 px-2 text-[10px]"
                        onClick={() => (runtime === 'unauthorized' ? void connectPlatform(m.platform) : reconnectPlatform(m.platform))}
                        size="sm"
                        type="button"
                        variant="outline"
                      >
                        {runtime === 'unauthorized' ? (shopOauth?.retry ?? '重新授权') : (shopStatus?.reconnect ?? '重新连接')}
                      </Button>
                    </div>
                  )}

                  {/* QA-1：接入店铺按钮 → mock 授权 → secrets 桥加密落盘 */}
                  {!isConnected && (
                    <Button
                      disabled={connecting === m.platform}
                      onClick={() => void connectPlatform(m.platform)}
                      size="sm"
                      type="button"
                    >
                      {connecting === m.platform ? (shopOauth?.opening ?? '正在接入…') : (shopPage?.connectCta ?? '接入店铺')}
                    </Button>
                  )}
                  {isConnected && (
                    <span className="text-[10px] text-muted-foreground">
                      {shopSafety?.noUpload ?? '店铺数据不上传云端'}
                    </span>
                  )}
                </div>
              )
            })}
          </div>
        </div>

        {/* E2.4（v0.2）：MCP 市场区块（与自研场景卡同页分区不混层——同一渲染引擎双数据源；
            官方/社区徽标 + 来源链接可回查 + 搜索过滤；安装闭环 v0.3 接入） */}
        <section aria-label={shopMarket?.title ?? '应用市场'} className="e2-mcp-market">
          <div className="e2-mcp-market__header">
            <div>
              <h2 className="mb-1 text-sm font-semibold">{shopMarket?.title ?? '应用市场'}</h2>
              <p className="text-xs text-muted-foreground">
                {shopMarket?.subtitle ?? '官方与社区电商工具，安装后 AI 员工就能用。'}
              </p>
            </div>
            <span className="text-xs text-muted-foreground">
              {shopMarket?.availableCount?.(marketStats.total) ?? `可安装 ${marketStats.total} 项`}
            </span>
          </div>
          <Input
            aria-label={shopMarket?.searchPlaceholder ?? '搜索工具名称或分类…'}
            className="e2-mcp-market__search"
            onChange={e => setMarketQuery(e.target.value)}
            placeholder={shopMarket?.searchPlaceholder ?? '搜索工具名称或分类…'}
            type="text"
            value={marketQuery}
          />
          {marketResults.length === 0 ? (
            <div className="e2-mcp-market__empty">{shopMarket?.emptySearch ?? '没有找到匹配的工具'}</div>
          ) : (
            <div className="e2-mcp-market__grid">
              {marketResults.map(item => (
                <McpMarketCard
                  authorizing={installingMarketId === item.id}
                  error={installError?.id === item.id ? installError.message : null}
                  i18n={marketI18n}
                  installed={installedMarketIds.includes(item.id)}
                  item={item}
                  key={item.id}
                  onInstall={() => void installMarketItem(item.id)}
                />
              ))}
            </div>
          )}
          {/* E2.4（v0.3）：已安装工具技能列表（安装后出现在员工技能列表——装配层 callTool demo 链路） */}
          {installedMarketIds.length > 0 && (
            <div className="e2-mcp-market__installed">
              <h3 className="e2-mcp-market__installed-title">
                {shopMarket?.installedTools ?? '已安装工具'}
              </h3>
              <div className="flex flex-col gap-2">
                {installedMarketIds.map(id => {
                  const installedItem = getMcpCatalogItem(id)
                  const assembly = marketAssembliesRef.current.get(id)
                  // v0.4 安全分级：技能列表渲染 toolsInclude 全量（装配层白名单只读过滤后，
                  // L2 写工具单独标注「需确认」——点击先弹 confirm 对话框）
                  const readTools = assembly?.listTools() ?? installedItem?.toolsInclude ?? []

                  const writeTools =
                    installedItem?.securityTier === 'L2'
                      ? installedItem.toolsInclude.filter(tool => !readTools.includes(tool))
                      : []

                  const installedResult = toolResults[`mcp-market:${id}`]

                  return (
                    <div className="e2-mcp-market__installed-row" data-id={id} key={id}>
                      <span className="e2-mcp-market__installed-name">
                        {installedItem?.name ?? id}
                      </span>
                      <div className="flex flex-wrap gap-1">
                        {readTools.map(tool => (
                          <button
                            aria-label={`${shopMarket?.toolAria?.(installedItem?.name ?? id, tool) ?? `调用「${tool}」`}`}
                            className="e2-mcp-market__installed-tool"
                            key={tool}
                            onClick={() => void callMarketTool(id, tool)}
                            type="button"
                          >
                            {tool}
                          </button>
                        ))}
                        {/* v0.4 安全分级（任务卡 §3.3）：L2 社区项写工具 → 需确认徽标 + confirm 对话框 */}
                        {writeTools.map(tool => (
                          <button
                            aria-label={`${shopMarket?.writeConfirmAria?.(installedItem?.name ?? id, tool) ?? `确认后调用「${tool}」`}`}
                            className="e2-mcp-market__installed-tool e2-mcp-market__installed-tool--write"
                            data-write-confirm="true"
                            key={tool}
                            onClick={() => void callMarketTool(id, tool)}
                            type="button"
                          >
                            {tool}{shopMarket?.needConfirm ?? '·需确认'}
                          </button>
                        ))}
                      </div>
                      {installedResult && (
                        <span className="text-[10px] text-muted-foreground">
                          {installedResult.text}
                        </span>
                      )}
                    </div>
                  )
                })}
              </div>
            </div>
          )}
          {/* E2.4（v0.4）：L2 社区项写工具 confirm 对话框（mock——授权即放行，仍走 demo 链路） */}
          {pendingWriteConfirm && (
            <div aria-label="写工具确认" className="e2-mcp-market__confirm" role="dialog">
              <p>
                {shopMarket?.writeConfirmText?.(pendingWriteConfirm.name, pendingWriteConfirm.tool) ??
                  `「${pendingWriteConfirm.name}」的「${pendingWriteConfirm.tool}」会修改平台数据，确认执行？`}
              </p>
              <div className="flex gap-2">
                <Button onClick={() => void confirmWriteTool()} size="sm" type="button">
                  {shopMarket?.confirmYes ?? '确认执行'}
                </Button>
                <Button onClick={cancelWriteConfirm} size="sm" type="button" variant="outline">
                  {shopMarket?.confirmNo ?? '取消'}
                </Button>
              </div>
            </div>
          )}
          {/* 话术分层三区（竞标质疑 #7 落地）：凭证本地加密 / 店铺数据本地 / 工具数据在授权范围——
              对远程 MCP 不承诺「数据不上传」（需求面 §三.3 校准口径） */}
          <div className="e2-mcp-market__safety">
            <span>{shopMarket?.safetyCredential ?? '账号凭证本地加密保存'}</span>
            <span>{shopMarket?.safetyShopData ?? '店铺数据留在本机'}</span>
            <span>{shopMarket?.safetyToolScope ?? '工具按你授权的范围访问平台数据'}</span>
          </div>
        </section>

        {/* v0.5 未接平台灰占位（接入点亮/未接灰占位；后续批次接入时移除） */}
        <div>
          <h2 className="mb-1 text-sm font-semibold">{shopScene?.comingSoon ?? '即将接入'}</h2>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {UPCOMING_PLATFORMS.map(p => (
              <div className="e2-shop-scene__upcoming" key={p}>
                {/* E2.2 v0.1：灰占位图标走 PlatformIcon（Simple Icons 字形灰态 / monogram 受控降级） */}
                {UPCOMING_ICON_SOURCES[p] ? (
                  <PlatformIcon iconSource={UPCOMING_ICON_SOURCES[p]} platform={p} size={18} upcoming />
                ) : (
                  <span aria-hidden="true" className="e2-shop-scene__icon e2-shop-scene__icon--upcoming" />
                )}
                <span className="text-xs text-muted-foreground">{shopScene?.upcoming?.[p] ?? p}</span>
              </div>
            ))}
          </div>
          {/* E2.2 v0.1：商标归属明示（AC B-4——官方字形/官方资源 + 商标归各平台所有） */}
          <p className="mt-2 text-[10px] text-muted-foreground">{shopScene?.brandNote ?? '平台图标为官方品牌字形或官方资源，图形数据 CC0/官方条款，商标归各平台所有'}</p>
        </div>

        {/* 已接入列表 */}
        <div>
          <h2 className="mb-2 text-sm font-semibold">已接入（{servers.length}）</h2>
          {servers.length === 0 ? (
            <div className="rounded-md bg-accent/30 px-3 py-2 text-xs text-muted-foreground">还没有接入的店铺，从下方选择一家开始。</div>
          ) : (
            <div className="flex flex-col gap-2">
              {servers.map(s => (
                <div className="rounded-md border px-3 py-2" key={s.name}>
                  <div className="flex items-center justify-between">
                    <div className="flex items-center gap-2">
                      <span className="text-sm font-medium">{s.name}</span>
                      <span className={cn('rounded-full px-2 py-0.5 text-[10px]', s.enabled ? 'bg-primary/20 text-primary' : 'bg-muted text-muted-foreground')}>
                        {s.enabled ? '已启用' : '已停用'}
                      </span>
                    </div>
                    <div className="flex items-center gap-2">
                      <Switch checked={s.enabled} disabled={busy} onCheckedChange={checked => void toggleEnabled(s, checked)} />
                      <Button onClick={() => void testServer(s)} size="sm" type="button" variant="outline">测试</Button>
                      <Button onClick={() => void removeServer(s)} size="sm" type="button" variant="outline">删除</Button>
                    </div>
                  </div>
                  <div className="mt-1 truncate font-mono text-[11px] text-muted-foreground">
                    {s.url ? s.url : `${s.command} ${s.args.join(' ')}`}
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* 开店接入（按分类分组） */}
        <div>
          <h2 className="mb-2 text-sm font-semibold">开店接入（{templates.length}）</h2>
          {categories.map(category => (
            <div className="mb-4" key={category}>
              <h3 className="mb-2 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{category}</h3>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
                {templates
                  .filter(t => t.category === category)
                  .map(t => (
                    <button
                      className="group flex flex-col gap-1 rounded-md border p-3 text-left transition-colors hover:border-primary/50 hover:bg-primary/5"
                      key={t.id}
                      onClick={() => startAdd(t.id)}
                      type="button"
                    >
                      <span className="text-sm font-medium">{t.label}</span>
                      <span className="text-[11px] leading-snug text-muted-foreground">{t.description}</span>
                      {t.fields.some(f => f.secret) && <span className="text-[10px] text-primary/70">需要凭证 · 一键获取</span>}
                    </button>
                  ))}
              </div>
            </div>
          ))}
        </div>

        {/* 接入表单 */}
        {adding && activeTemplate && (
          <div className="rounded-md border p-4">
            <h3 className="mb-3 text-sm font-semibold">接入店铺：{activeTemplate.label}</h3>
            <p className="mb-3 text-xs text-muted-foreground">{activeTemplate.description}</p>
            <div className="flex flex-col gap-3">
              <div className="flex flex-col gap-1">
                <label className="text-xs font-medium text-muted-foreground">店铺名称</label>
                <Input onChange={e => setName(e.target.value)} placeholder="如 我的搜索工具" value={name} />
              </div>
              {activeFields.map(f => (
                <div className="flex flex-col gap-1" key={f.key}>
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-medium text-muted-foreground">{f.label}</label>
                    {f.hintUrl && (
                      <button className="text-[11px] text-primary underline-offset-2 hover:underline" onClick={() => openInAppBrowser(f.hintUrl as string, f.key)} type="button">
                        去获取 ↗
                      </button>
                    )}
                    {awaitingKey === f.key && (
                      <button className="text-[11px] text-muted-foreground underline-offset-2 hover:underline" onClick={() => { setAwaitingKey(null); setPasteStatus(''); stopPasteWatch() }} type="button">
                        取消
                      </button>
                    )}
                  </div>
                  <Input
                    onChange={e => setFields(prev => ({ ...prev, [f.key]: e.target.value }))}
                    type={f.secret ? 'password' : 'text'}
                    value={fields[f.key] ?? ''}
                  />
                </div>
              ))}
              {pasteStatus && <div className={cn('rounded-md px-3 py-2 text-xs', pasteStatus.startsWith('✅') ? 'bg-accent/40' : 'bg-primary/10 text-primary')}>{pasteStatus}</div>}
              <div className="flex items-center gap-2">
                <Button disabled={busy} onClick={() => void addServer()} size="sm" type="button">保存</Button>
                <Button disabled={busy} onClick={() => setAdding(false)} size="sm" type="button" variant="outline">取消</Button>
              </div>
            </div>
          </div>
        )}

        {status && (
          <div className={cn('rounded-md px-3 py-2 text-xs', status.startsWith('✅') || status.startsWith('🗑️') ? 'bg-accent/40' : 'bg-destructive/10')}>
            {status}
          </div>
        )}
      </div>

      {browserUrl && (
        <div className="flex h-full w-[440px] shrink-0 flex-col overflow-hidden rounded-md border bg-background">
          <div className="flex items-center gap-1 border-b px-2 py-1">
            <Codicon name="globe" />
            <span className="flex-1 truncate font-mono text-[11px] text-muted-foreground">{browserUrl}</span>
            <button className="rounded px-1 text-muted-foreground hover:bg-accent hover:text-foreground" onClick={closeInAppBrowser} title="关闭内部浏览器" type="button">✕</button>
          </div>
          <div className="min-h-0 flex-1">
            <WebView allowpopups="false" className="h-full w-full" partition="persist:bosimao-connector" src={browserUrl} />
          </div>
        </div>
      )}
    </div>
  )
}
