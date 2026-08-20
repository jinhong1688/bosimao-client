/**
 * C-1 project room: RPC service adapter (TaskMessage + members + board).
 *
 * `requestGateway` is the JSON-RPC transport (same shape as kanban-service):
 *   requestGateway(method: string, params: object) -> raw payload
 * The board adapter is REUSED from kanban-service (read-only import, W1 file
 * untouched): the room's 看板 Tab reads the real kanban ledger (验收 D).
 */
import { createJsonRpcKanbanService } from './kanban-service.mjs'
import { normalizeMessageList, normalizeMemberList } from './project-room-projection.mjs'

/**
 * @param {(method: string, params: Record<string, unknown>) => Promise<unknown>} requestGateway
 */
export function createProjectRoomService(requestGateway) {
  const board = createJsonRpcKanbanService(requestGateway)
  return {
    board,
    /** @param {{ from: string, to?: string|null, taskId?: string|null, kind: string, body: string, evidenceRef?: string[] }} input */
    async send(input) {
      const params = {
        from: input.from,
        kind: input.kind,
        body: input.body
      }
      if (input.to != null && input.to !== '') params.to = input.to
      if (input.taskId != null && input.taskId !== '') params.taskId = input.taskId
      if (Array.isArray(input.evidenceRef) && input.evidenceRef.length > 0) {
        params.evidenceRef = input.evidenceRef
      }
      return requestGateway('bosimao.task_message.send', params)
    },
    /** @param {{ inbox?: string|null, taskId?: string|null, limit?: number }} input */
    async listMessages(input = {}) {
      const params = {}
      if (input.inbox != null && input.inbox !== '') params.inbox = input.inbox
      if (input.taskId != null && input.taskId !== '') params.taskId = input.taskId
      if (typeof input.limit === 'number') params.limit = input.limit
      return normalizeMessageList(await requestGateway('bosimao.task_message.list', params))
    },
    /** @param {{ from: string, to: string, taskId?: string|null, kind?: string, body: string }} input */
    async transfer(input) {
      const params = {
        from: input.from,
        to: input.to,
        kind: input.kind ?? 'handoff',
        body: input.body
      }
      if (input.taskId != null && input.taskId !== '') params.taskId = input.taskId
      return requestGateway('bosimao.task_message.transfer', params)
    },
    /** @param {{ taskId?: string|null }} [input] */
    async listMessagesForTask(input = {}) {
      return this.listMessages({ taskId: input.taskId ?? null })
    },
    /** Member status comes from the real employee RPC (验收 E: 不伪造状态). */
    async listMembers() {
      const raw = await requestGateway('bosimao.employee.list', {})
      return normalizeMemberList(raw)
    }
  }
}

/**
 * @typedef {ReturnType<typeof createProjectRoomService>} ProjectRoomService
 */
