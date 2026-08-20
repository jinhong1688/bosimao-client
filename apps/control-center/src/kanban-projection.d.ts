export const KANBAN_PROJECTION_SCHEMA_VERSION: 'control-center.kanban-projection.v1'

export type KanbanStatus = 'triage' | 'todo' | 'scheduled' | 'ready' | 'running' | 'blocked' | 'review' | 'done' | 'archived'

export interface KanbanTask {
  id: string
  title: string
  body: string | null
  status: KanbanStatus
  assignee: string | null
  priority: number
  createdAt: number | null
  startedAt: number | null
  completedAt: number | null
}

export interface KanbanNextAction {
  window: string | null
  next: string | null
  progress: string | null
  updated: string | null
}

export interface KanbanBoardProjection {
  schemaVersion: typeof KANBAN_PROJECTION_SCHEMA_VERSION
  tasks: KanbanTask[]
  nextAction: KanbanNextAction | null
}

export type KanbanProjectionResult =
  | { ok: true; value: KanbanBoardProjection }
  | { ok: false; error: { code: string } }

export function normalizeKanbanTask(raw: unknown): KanbanTask
export function normalizeKanbanNextAction(raw: unknown): KanbanNextAction | null
export function applyKanbanBoardProjection(candidate: unknown): KanbanProjectionResult