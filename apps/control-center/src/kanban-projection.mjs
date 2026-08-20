// @ts-check

/** Local UI schema, not a runtime wire version. */
export const KANBAN_PROJECTION_SCHEMA_VERSION = 'control-center.kanban-projection.v1'

/** @type {Set<string>} */
const SENSITIVE_FIELDS = new Set(['api_key', 'claim_expires', 'claim_lock', 'command', 'cookie', 'download', 'downloadPath', 'env', 'environment', 'filename', 'html', 'mime', 'mimeType', 'origin', 'path', 'raw_prompt', 'raw_tool_args', 'secret', 'soul', 'stack_trace', 'token', 'url', 'worker_pid', 'last_failure_error'])
/** @type {Set<string>} */
const TASK_FIELDS = new Set(['id', 'title', 'body', 'status', 'assignee', 'priority', 'created_at', 'started_at', 'completed_at'])
/** @type {Set<string>} */
const NEXT_FIELDS = new Set(['window', 'next', 'progress', 'updated'])
/** @type {Set<string>} */
const BOARD_FIELDS = new Set(['tasks', 'next_action', 'error'])
/** @type {Set<string>} */
const KANBAN_STATUSES = new Set(['triage', 'todo', 'scheduled', 'ready', 'running', 'blocked', 'review', 'done', 'archived'])

/** @typedef {'triage' | 'todo' | 'scheduled' | 'ready' | 'running' | 'blocked' | 'review' | 'done' | 'archived'} KanbanStatus */
/** @typedef {{ id: string, title: string, body: string | null, status: KanbanStatus, assignee: string | null, priority: number, createdAt: number | null, startedAt: number | null, completedAt: number | null }} KanbanTask */
/** @typedef {{ window: string | null, next: string | null, progress: string | null, updated: string | null }} KanbanNextAction */
/** @typedef {{ schemaVersion: string, tasks: KanbanTask[], nextAction: KanbanNextAction | null }} KanbanBoardProjection */
/** @typedef {{ ok: true, value: KanbanBoardProjection } | { ok: false, error: { code: string } }} KanbanProjectionResult */

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) { return value !== null && typeof value === 'object' && !Array.isArray(value) }

/** @param {Record<string, unknown>} value @param {Set<string>} allowed @returns {string | null} */
function checkFields(value, allowed) {
  for (const key of Object.keys(value)) {
    if (SENSITIVE_FIELDS.has(key)) return 'SENSITIVE_FIELD'
    if (!allowed.has(key)) return 'UNKNOWN_FIELD'
  }
  return null
}

/** @param {unknown} value @returns {value is string} */
function isText(value) { return typeof value === 'string' && value.trim().length > 0 }

/** @param {unknown} value @returns {value is number} */
function isIntOrNull(value) { return value === null || (typeof value === 'number' && Number.isInteger(value)) }

/** @param {unknown} raw @returns {KanbanTask} */
export function normalizeKanbanTask(raw) {
  if (!isObject(raw)) throw { code: 'INVALID_TASK' }
  const fields = checkFields(raw, TASK_FIELDS)
  if (fields) throw { code: fields }
  if (!isText(raw.id) || !isText(raw.title) || typeof raw.status !== 'string' || !KANBAN_STATUSES.has(raw.status)) throw { code: 'INVALID_TASK' }
  if (raw.body !== undefined && raw.body !== null && typeof raw.body !== 'string') throw { code: 'INVALID_TASK' }
  if (raw.assignee !== undefined && raw.assignee !== null && typeof raw.assignee !== 'string') throw { code: 'INVALID_TASK' }
  if (raw.priority !== undefined && typeof raw.priority !== 'number') throw { code: 'INVALID_TASK' }
  if (!isIntOrNull(raw.created_at ?? null) || !isIntOrNull(raw.started_at ?? null) || !isIntOrNull(raw.completed_at ?? null)) throw { code: 'INVALID_TASK' }
  return {
    id: raw.id,
    title: raw.title,
    body: typeof raw.body === 'string' ? raw.body : null,
    status: /** @type {KanbanStatus} */ (raw.status),
    assignee: typeof raw.assignee === 'string' ? raw.assignee : null,
    priority: typeof raw.priority === 'number' ? raw.priority : 0,
    createdAt: typeof raw.created_at === 'number' ? raw.created_at : null,
    startedAt: typeof raw.started_at === 'number' ? raw.started_at : null,
    completedAt: typeof raw.completed_at === 'number' ? raw.completed_at : null
  }
}

/** @param {unknown} raw @returns {KanbanNextAction | null} */
export function normalizeKanbanNextAction(raw) {
  if (raw === null || raw === undefined) return null
  if (!isObject(raw)) throw { code: 'INVALID_NEXT_ACTION' }
  const fields = checkFields(raw, NEXT_FIELDS)
  if (fields) throw { code: fields }
  for (const key of NEXT_FIELDS) {
    if (raw[key] !== undefined && raw[key] !== null && typeof raw[key] !== 'string') throw { code: 'INVALID_NEXT_ACTION' }
  }
  return {
    window: typeof raw.window === 'string' ? raw.window : null,
    next: typeof raw.next === 'string' ? raw.next : null,
    progress: typeof raw.progress === 'string' ? raw.progress : null,
    updated: typeof raw.updated === 'string' ? raw.updated : null
  }
}

/**
 * Project the RPC board payload (tasks + next_action) into the local UI shape.
 * Strict allowlist: unknown or sensitive fields reject the whole frame.
 * @param {unknown} candidate
 * @returns {KanbanProjectionResult}
 */
export function applyKanbanBoardProjection(candidate) {
  if (!isObject(candidate)) return { ok: false, error: { code: 'INVALID_FRAME' } }
  const fields = checkFields(candidate, BOARD_FIELDS)
  if (fields) return { ok: false, error: { code: fields } }
  if (!Array.isArray(candidate.tasks)) return { ok: false, error: { code: 'INVALID_TASKS' } }
  try {
    const tasks = candidate.tasks.map(normalizeKanbanTask)
    const nextAction = normalizeKanbanNextAction(candidate.next_action ?? null)
    return { ok: true, value: { schemaVersion: KANBAN_PROJECTION_SCHEMA_VERSION, tasks, nextAction } }
  } catch (error) {
    const code = isObject(error) && typeof error.code === 'string' ? error.code : 'INVALID_FRAME'
    return { ok: false, error: { code } }
  }
}