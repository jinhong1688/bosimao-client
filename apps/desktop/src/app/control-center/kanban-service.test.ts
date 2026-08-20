import { describe, expect, it, vi } from 'vitest'

import { AdminUnauthorizedError, isAdminUnauthorizedError } from './employee-service'
import { createDesktopKanbanService } from './kanban-service'

const TASK = { id: 't_1', title: '需求', body: '验收', status: 'ready', assignee: '拓全栈', priority: 1, created_at: 10, started_at: null, completed_at: null }

describe('desktop kanban-service adapter (W1)', () => {
  it('wraps bosimao.kanban.* methods and normalizes payloads', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === 'bosimao.kanban.list') return { tasks: [TASK] }
      if (method === 'bosimao.kanban.create') return { id: 't_2', status: 'ready' }
      if (method === 'bosimao.kanban.complete') return { id: 't_2', status: 'review' }
      if (method === 'bosimao.kanban.audit') return { id: 't_2', status: params.verdict === 'pass' ? 'done' : 'running' }
      if (method === 'bosimao.kanban.archive') return { id: 't_2', status: 'archived' }
      if (method === 'bosimao.kanban.assign') return { id: 't_2', assignee: '严过关' }
      if (method === 'bosimao.kanban.copy') return { id: 't_2', text: '# 需求' }
      if (method === 'bosimao.kanban.next_action') return { next_action: { window: 'W0', next: 'n', progress: 'p', updated: 'u' } }
      throw new Error('unexpected method ' + method)
    })
    const service = createDesktopKanbanService(requestGateway)

    const board = await service.list()
    expect(board.tasks[0]).toEqual({ id: 't_1', title: '需求', body: '验收', status: 'ready', assignee: '拓全栈', priority: 1, createdAt: 10, startedAt: null, completedAt: null })
    expect(await service.create({ title: 'x' })).toEqual({ id: 't_2', status: 'ready' })
    expect(await service.complete({ id: 't_2' })).toEqual({ id: 't_2', status: 'review' })
    expect(await service.audit({ id: 't_2', verdict: 'pass' })).toEqual({ id: 't_2', status: 'done' })
    expect(await service.audit({ id: 't_2', verdict: 'fail' })).toEqual({ id: 't_2', status: 'running' })
    expect(await service.archive({ id: 't_2' })).toEqual({ id: 't_2', status: 'archived' })
    expect(await service.assign({ id: 't_2', assignee: '严过关' })).toEqual({ id: 't_2', assignee: '严过关' })
    expect(await service.copy({ id: 't_2' })).toEqual({ id: 't_2', text: '# 需求' })
    expect(await service.nextAction()).toEqual({ window: 'W0', next: 'n', progress: 'p', updated: 'u' })

    expect(requestGateway.mock.calls.map(call => call[0])).toEqual([
      'bosimao.kanban.list',
      'bosimao.kanban.create',
      'bosimao.kanban.complete',
      'bosimao.kanban.audit',
      'bosimao.kanban.audit',
      'bosimao.kanban.archive',
      'bosimao.kanban.assign',
      'bosimao.kanban.copy',
      'bosimao.kanban.next_action'
    ])
  })

  it('carries the admin token on every call from the injected provider', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.kanban.list') return { tasks: [] }
      if (method === 'bosimao.kanban.next_action') return { next_action: null }
      return { id: 't_1', status: 'done' }
    }
    const service = createDesktopKanbanService(requestGateway, () => 'secret-admin-token')
    await service.list()
    await service.complete({ id: 't_1' })
    await service.audit({ id: 't_1', verdict: 'pass' })
    await service.nextAction()
    for (const call of calls) expect(call.params.admin_token).toBe('secret-admin-token')
  })

  it('surfaces a typed unauthorized error on -32003', async () => {
    const requestGateway = async (): Promise<never> => {
      throw new Error('management methods require admin identity')
    }
    const service = createDesktopKanbanService(requestGateway, () => null)
    await expect(service.list()).rejects.toBeInstanceOf(AdminUnauthorizedError)
    expect(isAdminUnauthorizedError(new AdminUnauthorizedError())).toBe(true)
  })

  it('rejects malformed payloads', async () => {
    const requestGateway = vi.fn(async (): Promise<unknown> => ({ tasks: 'bad' }))
    const service = createDesktopKanbanService(requestGateway)
    await expect(service.list()).rejects.toMatchObject({ code: 'invalid_payload' })
  })
})