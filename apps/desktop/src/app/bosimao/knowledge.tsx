import { useStore } from '@nanostores/react'
import { useCallback, useEffect, useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import { Textarea } from '@/components/ui/textarea'
import { cn } from '@/lib/utils'
import { $gateway } from '@/store/gateway'
import { $profiles } from '@/store/profile'

interface KnowledgeFile {
  path: string
  size: number
}

interface KnowledgeLogEntry {
  hash: string
  author: string
  date: string
  message: string
}

function adminToken(): string | null {
  const value = (window as unknown as { __BOSIMAO_ADMIN_TOKEN__?: unknown }).__BOSIMAO_ADMIN_TOKEN__
  return typeof value === 'string' && value.length > 0 ? value : null
}

/**
 * 员工知识库：每员工一个 git 版本管理的知识目录（档案/话术/产品/规则），
 * 员工聊天时自动加载。独立入口，与「员工」页打通。
 */
export function BosimaoKnowledgePage() {
  const profiles = useStore($profiles)
  const gateway = useStore($gateway)
  const [selected, setSelected] = useState('')
  const [files, setFiles] = useState<KnowledgeFile[]>([])
  const [log, setLog] = useState<KnowledgeLogEntry[]>([])
  const [currentPath, setCurrentPath] = useState('')
  const [content, setContent] = useState('')
  const [status, setStatus] = useState('')
  const [loading, setLoading] = useState(false)

  const call = useCallback(
    async (method: string, params: Record<string, unknown> = {}) => {
      const token = adminToken()
      return gateway?.request(method, token ? { ...params, admin_token: token } : params)
    },
    [gateway]
  )

  const refresh = useCallback(async () => {
    if (!gateway || !selected) return
    setLoading(true)
    setStatus('')
    try {
      const info = (await call('bosimao.knowledge.list', { profile: selected })) as { files: KnowledgeFile[] }
      setFiles(info.files ?? [])
      const logRes = (await call('bosimao.knowledge.log', { profile: selected })) as { log: KnowledgeLogEntry[] }
      setLog(logRes.log ?? [])
    } catch (error) {
      setStatus(`读取知识库失败：${String(error)}`)
    } finally {
      setLoading(false)
    }
  }, [gateway, call, selected])

  useEffect(() => {
    if (profiles.length > 0 && !selected) {
      const first = profiles.find(p => !p.is_default) ?? profiles[0]
      setSelected(first.name)
    }
  }, [profiles, selected])

  useEffect(() => {
    void refresh()
  }, [refresh])

  async function initKnowledge() {
    if (!gateway) return
    try {
      await call('bosimao.knowledge.init', { profile: selected })
      await call('bosimao.knowledge.setCwd', { profile: selected })
      setStatus(`✅ 员工「${selected}」知识库已初始化`)
      void refresh()
    } catch (error) {
      setStatus(`初始化失败：${String(error)}`)
    }
  }

  async function openFile(path: string) {
    if (!gateway) return
    try {
      const data = (await call('bosimao.knowledge.read', { profile: selected, path })) as { content: string }
      setCurrentPath(path)
      setContent(data.content ?? '')
    } catch (error) {
      setStatus(`读取失败：${String(error)}`)
    }
  }

  async function saveFile() {
    if (!gateway || !currentPath) return
    try {
      await call('bosimao.knowledge.write', { profile: selected, path: currentPath, content, message: `更新 ${currentPath}` })
      setStatus(`✅ 已保存并提交 git：${currentPath}`)
      void refresh()
    } catch (error) {
      setStatus(`保存失败：${String(error)}`)
    }
  }

  const allProfiles = profiles

  return (
    <div className="mx-auto flex h-full w-full max-w-4xl flex-col gap-4 overflow-y-auto p-6">
      <div className="flex items-center gap-2">
        <Codicon name="book" />
        <h1 className="text-lg font-semibold">员工知识库</h1>
      </div>
      <p className="text-xs text-muted-foreground">
        每个员工一个独立知识库（档案/话术/产品/规则），聊天时自动加载。选员工后编辑文件，保存即提交 git（可回滚）。
      </p>

      <div className="flex flex-wrap items-center gap-2">
        <select value={selected} onChange={e => setSelected(e.target.value)} className="h-8 rounded-md border bg-transparent px-2 text-sm">
          {allProfiles.map(p => (
            <option key={p.name} value={p.name}>
              {p.name}
              {p.is_default ? '（默认）' : ''}
            </option>
          ))}
        </select>
        <Button onClick={() => void initKnowledge()} size="sm" type="button">
          初始化知识库
        </Button>
      </div>

      {status && <div className={cn('rounded-md px-3 py-2 text-xs', status.startsWith('✅') ? 'bg-accent/40' : 'bg-destructive/10')}>{status}</div>}

      <div className="grid grid-cols-[240px_1fr] gap-4">
        <div className="flex flex-col gap-1">
          <div className="mb-1 text-xs font-medium text-muted-foreground">知识文件</div>
          <div className="flex max-h-80 flex-col gap-1 overflow-y-auto">
            {loading && <div className="text-xs text-muted-foreground">加载中…</div>}
            {!loading && files.length === 0 && <div className="text-xs text-muted-foreground">尚未初始化，点「初始化知识库」</div>}
            {files.map(file => (
              <button
                key={file.path}
                type="button"
                onClick={() => void openFile(file.path)}
                className={cn('rounded-md px-2 py-1 text-left text-xs transition-colors hover:bg-accent', currentPath === file.path && 'bg-accent text-foreground')}
              >
                {file.path}
              </button>
            ))}
          </div>
          <div className="mt-3 text-xs text-muted-foreground">
            <p>知识库结构：</p>
            <ul className="mt-1 list-inside list-disc space-y-0.5">
              <li>档案.md — 员工职责与准则（自动加载）</li>
              <li>话术.md — 常用话术</li>
              <li>产品.md — 产品知识</li>
              <li>规则.md — 红线规则</li>
            </ul>
          </div>
        </div>

        <div className="flex flex-col gap-3">
          <div className="mb-1 text-xs font-medium text-muted-foreground">更新记录（git log）</div>
          <div className="flex max-h-28 flex-col gap-1 overflow-y-auto">
            {log.length === 0 && <div className="text-xs text-muted-foreground">暂无更新记录</div>}
            {log.map(entry => (
              <div key={entry.hash} className="rounded-md bg-accent/30 px-2 py-1 text-[11px]">
                <span className="font-mono">{entry.hash}</span>
                <span className="ml-1 text-muted-foreground">{entry.date}</span>
                <div className="truncate">{entry.message}</div>
              </div>
            ))}
          </div>
          <div className="flex flex-col gap-2">
            <div className="text-xs font-medium text-muted-foreground">编辑：{currentPath || '（先选左侧知识文件）'}</div>
            <Textarea value={content} onChange={e => setContent(e.target.value)} disabled={!currentPath} className="min-h-48 font-mono text-xs" placeholder={currentPath ? '在这里编辑知识内容…' : '先选择知识文件'} />
            <Button onClick={() => void saveFile()} disabled={!currentPath} size="sm" type="button">
              保存并提交（git）
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
