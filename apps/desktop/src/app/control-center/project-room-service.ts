import type { GatewayRequest } from '@/app/connect/connect-gate'

import { AdminUnauthorizedError, isAdminUnauthorizedError, resolveAdminToken } from './employee-service'
import { createDesktopKanbanService, type DesktopKanbanService } from './kanban-service'
import {
  normalizeMemberList,
  normalizeMessageList,
  normalizeTaskMessage,
  type TaskMessage,
  type TaskMessageKind
} from '../../../../shared/src/project-room-projection'

function throwIfAdminUnauthorized(error: unknown): never {
  if (isAdminUnauthorizedError(error)) {throw new AdminUnauthorizedError()}
  throw error as Error
}

/**
 * Desktop JSON-RPC project-room service adapter (C-1).
 *
 * Wraps bosimao.task_message.* (+ member reads via bosimao.employee.*) into
 * the injected room-service contract the control-center room consumes. It
 * reuses the desktop's existing requestGateway and the same admin-token
 * pattern as kanban-service/employee-service: the token is never hardcoded
 * in the renderer; it comes from window.__BOSIMAO_ADMIN_TOKEN__ installed by
 * the trusted main process. Without a token the server refuses (-32003) and
 * the adapter surfaces AdminUnauthorizedError — it never fabricates success.
 *
 * Message normalization is the SHARED project-room projection
 * (apps/shared/src/project-room-projection.ts): stable identity fields,
 * dedupe and sequence ordering behave exactly like the control-center chain
 * (P2 统一结构与共享投影实现).
 */

export type { TaskMessageKind }

export interface DesktopTaskMessage extends TaskMessage {
  roomId: string | null
}

export interface DesktopRoomMember {
  id: string
  status: string
}

export interface DesktopRoomService {
  board: DesktopKanbanService
  send(input: { from: string; to?: string | null; taskId?: string | null; kind: TaskMessageKind; body: string; evidenceRef?: string[]; roomId?: string; clientMessageId?: string }): Promise<{ ok: boolean; message: DesktopTaskMessage }>
  listMessages(input?: { inbox?: string | null; taskId?: string | null; limit?: number; roomId?: string; afterSequence?: number }): Promise<{ messages: DesktopTaskMessage[]; count: number }>
  transfer(input: { from: string; to: string; taskId?: string | null; kind?: TaskMessageKind; body: string; roomId?: string; clientMessageId?: string }): Promise<{ ok: boolean; message: DesktopTaskMessage; handoff: boolean }>
  listMembers(): Promise<{ members: DesktopRoomMember[] }>
}

export function createDesktopRoomService(
  requestGateway: GatewayRequest,
  adminTokenProvider: () => string | null = resolveAdminToken
): DesktopRoomService {
  async function call<T>(method: string, params: Record<string, unknown>): Promise<T> {
    const token = adminTokenProvider()

    try {
      return (await requestGateway(method, token ? { ...params, admin_token: token } : params)) as T
    } catch (error) {
      throwIfAdminUnauthorized(error)
    }
  }

  return {
    board: createDesktopKanbanService(requestGateway, adminTokenProvider),
    async send(input) {
      const params: Record<string, unknown> = { from: input.from, kind: input.kind, body: input.body }

      if (input.to) {params.to = input.to}

      if (input.taskId) {params.taskId = input.taskId}

      if (input.evidenceRef && input.evidenceRef.length > 0) {params.evidenceRef = input.evidenceRef}
      if (input.roomId) {params.roomId = input.roomId}
      if (input.clientMessageId) {params.clientMessageId = input.clientMessageId}
      const raw = await call<{ ok: boolean; message: unknown }>('bosimao.task_message.send', params)

      return { ok: raw.ok, message: normalizeTaskMessage(raw.message) }
    },
    async listMessages(input = {}) {
      const params: Record<string, unknown> = {}

      if (input.inbox) {params.inbox = input.inbox}

      if (input.taskId) {params.taskId = input.taskId}

      if (typeof input.limit === 'number') {params.limit = input.limit}
      if (input.roomId) {params.roomId = input.roomId}
      if (typeof input.afterSequence === 'number') {params.afterSequence = input.afterSequence}
      const raw = await call<{ messages: unknown[]; count: number }>('bosimao.task_message.list', params)
      const normalized = normalizeMessageList(raw)

      return { messages: normalized.messages, count: normalized.messages.length }
    },
    async transfer(input) {
      const raw = await call<{ ok: boolean; message: unknown; handoff: boolean }>('bosimao.task_message.transfer', {
        from: input.from,
        to: input.to,
        kind: input.kind ?? 'handoff',
        body: input.body,
        ...(input.taskId ? { taskId: input.taskId } : {})
        ,...(input.roomId ? { roomId: input.roomId } : {})
        ,...(input.clientMessageId ? { clientMessageId: input.clientMessageId } : {})
      })

      return { ok: raw.ok, message: normalizeTaskMessage(raw.message), handoff: raw.handoff }
    },
    async listMembers() {
      const raw = await call<{ employees: unknown[] }>('bosimao.employee.list', {})
      return normalizeMemberList(raw)
    }
  }
}
