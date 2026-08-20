// Per-tool MCP gating. A server's optional `tools.include` (whitelist) /
// `tools.exclude` (denylist) decide which discovered tools the agent registers
// — `include` wins, no filter means all. Mirrors `_register_server_tools` in
// `tools/mcp_tool.py`.

export interface McpToolsFilter {
  exclude?: string[]
  include?: string[]
}

type ServerConfig = Record<string, unknown>

const asNames = (value: unknown): string[] | undefined =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === 'string') : undefined

const toolsObject = (server: ServerConfig | null | undefined): Record<string, unknown> => {
  const tools = server?.tools

  return tools && typeof tools === 'object' && !Array.isArray(tools) ? (tools as Record<string, unknown>) : {}
}

export function readToolsFilter(server: ServerConfig | null | undefined): McpToolsFilter {
  const tools = toolsObject(server)

  return { exclude: asNames(tools.exclude), include: asNames(tools.include) }
}

export function isToolEnabled(server: ServerConfig | null | undefined, name: string): boolean {
  const { exclude, include } = readToolsFilter(server)

  return include?.length ? include.includes(name) : !exclude?.includes(name)
}

// Toggle one tool, preserving the config's mode (include if present, else an
// exclude denylist). Empty lists — and an emptied `tools` — are dropped.
export function toggleToolInServer(server: ServerConfig, name: string): ServerConfig {
  const { exclude, include } = readToolsFilter(server)
  const key = include?.length ? 'include' : 'exclude'
  const current = (key === 'include' ? include : exclude) ?? []
  const names = current.includes(name) ? current.filter(n => n !== name) : [...current, name]
  const tools = { ...toolsObject(server) }

  if (names.length) {
    tools[key] = names
  } else {
    delete tools[key]
  }

  const next = { ...server }

  if (Object.keys(tools).length) {
    next.tools = tools
  } else {
    delete next.tools
  }

  return next
}

export const countEnabledTools = (server: ServerConfig | null | undefined, names: string[]): number =>
  names.filter(name => isToolEnabled(server, name)).length

// ---------------------------------------------------------------------------
// E2 权限分级（任务卡 §4 E）：readonly 下过滤写工具（大小写/前缀变体防御）。
// ---------------------------------------------------------------------------

/** 写工具特征前缀（大小写不敏感）。匹配即视为写操作，readonly 下应过滤。 */
const WRITE_PREFIXES = [
  'set_',
  'put_',
  'post_',
  'create_',
  'update_',
  'delete_',
  'remove_',
  'write_',
  'send_',
  'reply_',
  'toggle_',
  'enable_',
  'disable_',
  'revoke_',
  'approve_',
  'reject_'
]

/**
 * 判定工具名是否为写操作（大小写不敏感 + 前缀匹配）。
 * 同时覆盖 snake_case（update_）与 camelCase（UpdateItem→updateitem→update 前缀词）。
 * 供 readonly 权限分级过滤使用。
 */
export function isWriteTool(name: string): boolean {
  const lower = name.toLowerCase()

  return WRITE_PREFIXES.some(prefix => {
    // snake 前缀（带下划线）：update_ / send_
    if (lower.startsWith(prefix)) {
      return true
    }

    // camel 前缀词（去下划线）：update / send / delete 等
    const stem = prefix.replace(/_$/, '')

    return lower.startsWith(stem)
  })
}

/**
 * 按权限分级过滤工具列表：
 * - authMode='read'：过滤所有写工具（isWriteTool）
 * - authMode='readwrite'：保留全部
 * - 组合已有 isToolEnabled（include/exclude 白名单/黑名单），两者叠加
 */
export function filterToolsByAuthMode(
  server: ServerConfig | null | undefined,
  names: string[],
  authMode: 'read' | 'readwrite'
): string[] {
  return names.filter(name => {
    if (authMode === 'read' && isWriteTool(name)) {
      return false
    }

    return isToolEnabled(server, name)
  })
}

/** 计算 readonly 下被过滤的写工具数量（测试断言用）。 */
export function countFilteredWriteTools(names: string[], authMode: 'read' | 'readwrite'): number {
  if (authMode === 'readwrite') {
    return 0
  }

  return names.filter(name => isWriteTool(name)).length
}
