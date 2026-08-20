// @ts-check

import { normalizeKanbanNextAction, normalizeKanbanTask } from './kanban-projection.mjs'

/**
 * Contract-side JSON-RPC kanban-service adapter (PM-Board W1).
 *
 * Maps the bosimao.kanban.* methods to the injected KanbanService contract the
 * kanban manager consumes. Admin identity is the host's responsibility: the
 * desktop adapter attaches the admin_token; a standalone host without the
 * admin channel must not fabricate writes (the server refuses with -32003).
 */

/** @typedef {import('./kanban-projection.mjs').KanbanTask} KanbanTask */
/** @typedef {import('./kanban-projection.mjs').KanbanNextAction} KanbanNextAction */
/** @typedef {{ list: () => Promise<{ tasks: KanbanTask[] }>, create: (input: { title: string, body?: string, assignee?: string }) => Promise<{ id: string, status: string }>, complete: (input: { id: string }) => Promise<{ id: string, status: string }>, audit: (input: { id: string, verdict: 'pass' | 'fail' }) => Promise<{ id: string, status: string }>, archive: (input: { id: string }) => Promise<{ id: string, status: string }>, assign: (input: { id: string, assignee: string }) => Promise<{ id: string, assignee: string }>, copy: (input: { id: string }) => Promise<{ id: string, text: string }>, nextAction: () => Promise<KanbanNextAction | null> }} KanbanService */

/** @param {unknown} raw @returns {{ tasks: KanbanTask[] }} */
export function normalizeKanbanBoardList(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (!Array.isArray(value.tasks)) throw { code: 'invalid_payload' }
  return { tasks: value.tasks.map(normalizeKanbanTask) }
}

/** @param {unknown} raw @returns {{ id: string, status: string }} */
export function normalizeKanbanChange(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.id !== 'string' || typeof value.status !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, status: value.status }
}

/** @param {unknown} raw @returns {{ id: string, assignee: string }} */
export function normalizeKanbanAssign(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.id !== 'string' || typeof value.assignee !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, assignee: value.assignee }
}

/** @param {unknown} raw @returns {{ id: string, text: string }} */
export function normalizeKanbanCopy(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.id !== 'string' || typeof value.text !== 'string') throw { code: 'invalid_payload' }
  return { id: value.id, text: value.text }
}

/** @param {unknown} raw @returns {KanbanNextAction | null} */
export function normalizeNextActionResult(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  return normalizeKanbanNextAction(value.next_action ?? null)
}


/**
 * Read-only kanban service for standalone hosts without the admin channel
 * (裁决：standalone 本版只读)。只有 list/nextAction；写方法不存在，页面渲染只读。
 * @param {(method: string, params: unknown) => Promise<unknown>} requestGateway
 * @returns {Pick<KanbanService, 'list' | 'nextAction'>}
 */
export function createReadOnlyKanbanService(requestGateway) {
  return {
    async list() {
      return normalizeKanbanBoardList(await requestGateway('bosimao.kanban.list', {}))
    },
    async nextAction() {
      return normalizeNextActionResult(await requestGateway('bosimao.kanban.next_action', {}))
    }
  }
}
/**
 * @param {(method: string, params: unknown) => Promise<unknown>} requestGateway
 * @returns {KanbanService}
 */
export function createJsonRpcKanbanService(requestGateway) {
  return {
    async list() {
      return normalizeKanbanBoardList(await requestGateway('bosimao.kanban.list', {}))
    },
    async create(input) {
      return normalizeKanbanChange(await requestGateway('bosimao.kanban.create', input))
    },
    async complete(input) {
      return normalizeKanbanChange(await requestGateway('bosimao.kanban.complete', { id: input.id }))
    },
    async audit(input) {
      return normalizeKanbanChange(await requestGateway('bosimao.kanban.audit', { id: input.id, verdict: input.verdict }))
    },
    async archive(input) {
      return normalizeKanbanChange(await requestGateway('bosimao.kanban.archive', { id: input.id }))
    },
    async assign(input) {
      return normalizeKanbanAssign(await requestGateway('bosimao.kanban.assign', { id: input.id, assignee: input.assignee }))
    },
    async copy(input) {
      return normalizeKanbanCopy(await requestGateway('bosimao.kanban.copy', { id: input.id }))
    },
    async nextAction() {
      return normalizeNextActionResult(await requestGateway('bosimao.kanban.next_action', {}))
    }
  }
}