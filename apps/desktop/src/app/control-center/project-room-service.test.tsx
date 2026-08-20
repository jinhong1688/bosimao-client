import { describe, expect, it, vi } from 'vitest'

import { AdminUnauthorizedError } from './employee-service'
import { createDesktopRoomService } from './project-room-service'

const MSG = { messageId: 'm1', roomId: 'default', sequence: 1, clientMessageId: null, from: 'owner', to: 'pinduoduo', taskId: null, kind: 'request', body: '请处理', evidenceRef: [], sentAt: 1700000000 }

describe('desktop project-room service adapter (C-1)', () => {
  it('wraps bosimao.task_message.* and normalizes payloads', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === 'bosimao.task_message.send') {return { ok: true, message: MSG }}

      if (method === 'bosimao.task_message.list') {return { messages: [MSG], count: 1 }}

      if (method === 'bosimao.task_message.transfer') {return { ok: true, message: { ...MSG, kind: 'handoff' }, handoff: true }}

      if (method === 'bosimao.employee.list') {return { employees: [{ id: 'pinduoduo', status: 'running' }] }}

      if (method === 'bosimao.kanban.list') {return { tasks: [] }}
      throw new Error('unexpected method ' + method)
    })

    const service = createDesktopRoomService(requestGateway)

    const sent = await service.send({ from: 'owner', to: 'pinduoduo', kind: 'request', body: '请处理' })
    expect(sent.ok).toBe(true)
    expect(sent.message.to).toBe('pinduoduo')
    expect(requestGateway.mock.calls[0][0]).toBe('bosimao.task_message.send')

    const listed = await service.listMessages({ inbox: 'pinduoduo' })
    expect(listed.count).toBe(1)
    expect(listed.messages[0].kind).toBe('request')

    const transferred = await service.transfer({ from: 'owner', to: 'taobao', body: '转给你' })
    expect(transferred.handoff).toBe(true)
    expect(transferred.message.kind).toBe('handoff')
    const transferCall = requestGateway.mock.calls.find((c) => c[0] === 'bosimao.task_message.transfer')!
    expect(transferCall[1]).toMatchObject({ from: 'owner', to: 'taobao', kind: 'handoff' })

    const { members } = await service.listMembers()
    expect(members[0]).toEqual({ id: 'pinduoduo', status: 'running' })
  })

  it('injects the admin token into every room RPC (Owner-only, 验收 G)', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => ({ ok: true, message: MSG }))
    const service = createDesktopRoomService(requestGateway, () => 'secret-admin-token')
    await service.send({ from: 'owner', kind: 'request', body: 'x' })
    expect(requestGateway.mock.calls[0][1]).toMatchObject({ admin_token: 'secret-admin-token' })
  })

  it('surfaces AdminUnauthorizedError when the server refuses without token (-32003)', async () => {
    const requestGateway = vi.fn(async (): Promise<unknown> => {
      throw { code: -32003, message: 'admin token required' }
    })

    const service = createDesktopRoomService(requestGateway, () => null)
    await expect(service.listMessages({})).rejects.toBeInstanceOf(AdminUnauthorizedError)
  })

  it('rejects invalid message payloads from the server (no fabricated success)', async () => {
    const requestGateway = vi.fn(async (): Promise<unknown> => ({ ok: true, message: { from: 'o', kind: 'nope', body: 'x' } }))
    const service = createDesktopRoomService(requestGateway)
    await expect(service.send({ from: 'owner', kind: 'request', body: 'x' })).rejects.toMatchObject({ code: 'invalid_payload' })
  })

  it('dedupes and orders listMessages through the shared projection (P2 统一结构与共享投影实现)', async () => {
    const requestGateway = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'bosimao.task_message.list') {
        return {
          messages: [
            { messageId: 'm2', roomId: 'room-a', sequence: 2, from: 'o', kind: 'evidence', body: 'two' },
            { messageId: 'm1', roomId: 'room-a', sequence: 1, from: 'o', kind: 'request', body: 'one' },
            { messageId: 'm2', roomId: 'room-a', sequence: 2, from: 'o', kind: 'evidence', body: 'duplicate' }
          ],
          count: 3
        }
      }
      throw new Error('unexpected method ' + method)
    })
    const service = createDesktopRoomService(requestGateway)
    const { messages, count } = await service.listMessages({ roomId: 'room-a' })
    expect(count).toBe(2)
    expect(messages.map(({ messageId, body }) => ({ messageId, body }))).toEqual([
      { messageId: 'm1', body: 'one' },
      { messageId: 'm2', body: 'two' }
    ])
  })

  it('normalizes members through the shared projection (profile fallback + status)', async () => {
    const requestGateway = vi.fn(async (method: string): Promise<unknown> => {
      if (method === 'bosimao.employee.list') {
        return { employees: [{ id: 'pinduoduo', status: 'running' }, { profile: 'taobao' }, { status: 'broken' }] }
      }
      throw new Error('unexpected method ' + method)
    })
    const service = createDesktopRoomService(requestGateway)
    const { members } = await service.listMembers()
    expect(members).toEqual([
      { id: 'pinduoduo', status: 'running' },
      { id: 'taobao', status: 'unknown' }
    ])
  })
})
