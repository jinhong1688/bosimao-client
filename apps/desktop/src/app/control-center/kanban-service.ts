import type { GatewayRequest } from '@/app/connect/connect-gate'

import { AdminUnauthorizedError, isAdminUnauthorizedError, resolveAdminToken } from './employee-service'

/**
 * Desktop JSON-RPC kanban-service adapter (PM-Board W1).
 *
 * Wraps the bosimao.kanban.* admin methods into the injected KanbanService
 * contract the control-center kanban board consumes. It reuses the desktop's
 * existing requestGateway — no new socket, transport, or wire protocol.
 *
 * B2b (admin identity): management methods require the process-local admin
 * token on the server (-32003 otherwise). The token is NEVER hardcoded in the
 * renderer; it is read from the injected provider that by default resolves
 * `window.__BOSIMAO_ADMIN_TOKEN__`, which the trusted runtime/main process
 * installs over its admin channel. When no token is available the server
 * refuses the call and the adapter surfaces a typed AdminUnauthorizedError —
 * it never fabricates success.
 */

export interface DesktopKanbanTask {
  id: string
  title: string
  body: string | null
  status: 'triage' | 'todo' | 'scheduled' | 'ready' | 'running' | 'blocked' | 'review' | 'done' | 'archived'
  assignee: string | null
  priority: number
  createdAt: number | null
  startedAt: number | null
  completedAt: number | null
}

export interface DesktopKanbanNextAction {
  window: string | null
  next: string | null
  progress: string | null
  updated: string | null
}

export interface DesktopKanbanService {
  list: () => Promise<{ tasks: DesktopKanbanTask[] }>
  create: (input: { title: string; body?: string; assignee?: string }) => Promise<{ id: string; status: string }>
  complete: (input: { id: string }) => Promise<{ id: string; status: string }>
  audit: (input: { id: string; verdict: 'pass' | 'fail' }) => Promise<{ id: string; status: string }>
  archive: (input: { id: string }) => Promise<{ id: string; status: string }>
  assign: (input: { id: string; assignee: string }) => Promise<{ id: string; assignee: string }>
  copy: (input: { id: string }) => Promise<{ id: string; text: string }>
  nextAction: () => Promise<DesktopKanbanNextAction | null>
}

function throwIfAdminUnauthorized(error: unknown): never {
  if (isAdminUnauthorizedError(error)) throw new AdminUnauthorizedError()
  throw error
}

function normalizeTask(raw: unknown): DesktopKanbanTask {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.title !== 'string' || typeof value.status !== 'string') {
    throw { code: 'invalid_payload' }
  }
  return {
    id: value.id,
    title: value.title,
    body: typeof value.body === 'string' ? value.body : null,
    status: value.status as DesktopKanbanTask['status'],
    assignee: typeof value.assignee === 'string' ? value.assignee : null,
    priority: typeof value.priority === 'number' ? value.priority : 0,
    createdAt: typeof value.created_at === 'number' ? value.created_at : null,
    startedAt: typeof value.started_at === 'number' ? value.started_at : null,
    completedAt: typeof value.completed_at === 'number' ? value.completed_at : null
  }
}

function normalizeBoard(raw: unknown): { tasks: DesktopKanbanTask[] } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (!Array.isArray(value.tasks)) throw { code: 'invalid_payload' }
  return { tasks: value.tasks.map(normalizeTask) }
}

function normalizeChange(raw: unknown): { id: string; status: string } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.status !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, status: value.status }
}

function normalizeAssign(raw: unknown): { id: string; assignee: string } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.assignee !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, assignee: value.assignee }
}

function normalizeCopy(raw: unknown): { id: string; text: string } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.id !== 'string' || typeof value.text !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, text: value.text }
}

function normalizeNextAction(raw: unknown): DesktopKanbanNextAction | null {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  const next = value.next_action
  if (next === null || next === undefined) return null
  if (typeof next !== 'object') throw { code: 'invalid_payload' }
  const nextValue = next as Record<string, unknown>
  const pick = (key: string): string | null => (typeof nextValue[key] === 'string' ? (nextValue[key] as string) : null)
  return { window: pick('window'), next: pick('next'), progress: pick('progress'), updated: pick('updated') }
}

export function createDesktopKanbanService(
  requestGateway: GatewayRequest,
  adminTokenProvider: () => string | null = resolveAdminToken
): DesktopKanbanService {
  async function call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const token = adminTokenProvider()
    try {
      return (await requestGateway(method, token ? { ...params, admin_token: token } : params)) as T
    } catch (error) {
      throwIfAdminUnauthorized(error)
    }
  }

  return {
    async list() {
      try {
        return normalizeBoard(await call('bosimao.kanban.list', {}))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async create(input) {
      try {
        return normalizeChange(await call('bosimao.kanban.create', { ...input }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async complete(input) {
      try {
        return normalizeChange(await call('bosimao.kanban.complete', { id: input.id }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async audit(input) {
      try {
        return normalizeChange(await call('bosimao.kanban.audit', { id: input.id, verdict: input.verdict }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async archive(input) {
      try {
        return normalizeChange(await call('bosimao.kanban.archive', { id: input.id }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async assign(input) {
      try {
        return normalizeAssign(await call('bosimao.kanban.assign', { id: input.id, assignee: input.assignee }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async copy(input) {
      try {
        return normalizeCopy(await call('bosimao.kanban.copy', { id: input.id }))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    },
    async nextAction() {
      try {
        return normalizeNextAction(await call('bosimao.kanban.next_action', {}))
      } catch (error) {
        throwIfAdminUnauthorized(error)
      }
    }
  }
}