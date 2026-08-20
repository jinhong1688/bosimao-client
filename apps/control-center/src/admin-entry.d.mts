/**
 * Type declarations for apps/control-center/src/admin-entry.mjs.
 * The implementation is JSDoc-typed ESM; this sibling declaration lets
 * TypeScript consumers (the desktop renderer) import it without allowJs.
 */

/** Bridge event source contract (C1, contract side). */
export interface ControlCenterEventSource {
  on: (type: string, handler: (event: unknown) => void) => (() => void) | void
  onLineageReset?: (handler: (identity: unknown) => void) => (() => void) | void
  dispose?: () => void
}

/** Injected Bosimao employee service contract (A1/A2). */
export interface ControlCenterEmployeeService {
  createEmployee: (input: { name: string }) => Promise<{ id: string; name: string; status: string }>
  issueConnectionCode: (input: { employeeId: string }) => Promise<{ code: string; employeeId: string; expiresAt: string; scopes: string[] }>
  revokeConnectionCode: (input: { employeeId: string; code: string }) => Promise<void>
}

/** Injected Phase C commercial service contract (G2). */
export interface ControlCenterCommercialService {
  listCustomers: () => Promise<Array<{ id: string; name: string; phone: string; createdAt?: number }>>
  createCustomer: (input: { name: string; phone: string; password: string }) => Promise<{ id: string; name: string; phone: string; createdAt?: number }>
  listInstances: () => Promise<Array<{ id: string; customerId: string; name: string; employeeId: string; state: string; createdAt?: number }>>
  createInstance: (input: { customerId: string; name: string; employeeId: string }) => Promise<{ id: string; customerId: string; name: string; employeeId: string; state: string; createdAt?: number }>
  listApprovals: (input?: { instanceId?: string }) => Promise<Array<{ id: string; instanceId: string; taskRef: string; makerId: string; checkerId: string; status: string; evidenceRef?: string }>>
  decideApproval: (input: { approvalId: string; decision: 'approved' | 'rejected'; evidenceRef: string; checkerEvidenceRef?: string; decidedBy: string }) => Promise<{ id: string; instanceId: string; taskRef: string; makerId: string; checkerId: string; status: string; evidenceRef?: string; checkerEvidenceRef?: string; decidedBy?: string }>
  listReports: (input?: { instanceId?: string }) => Promise<Array<{ id: string; instanceId: string; date: string; summary: string; status: string; evidenceRefs: string[] }>>
}
/** Injected PM-Board kanban service contract (W1). */
export interface ControlCenterKanbanService {
  list: () => Promise<{ tasks: Array<{ id: string; title: string; body: string | null; status: string; assignee: string | null; priority: number; createdAt: number | null }> }>
  create: (input: { title: string; body?: string; assignee?: string }) => Promise<{ id: string; status: string }>
  complete: (input: { id: string }) => Promise<{ id: string; status: string }>
  audit: (input: { id: string; verdict: 'pass' | 'fail' }) => Promise<{ id: string; status: string }>
  archive: (input: { id: string }) => Promise<{ id: string; status: string }>
  assign: (input: { id: string; assignee: string }) => Promise<{ id: string; assignee: string }>
  copy: (input: { id: string }) => Promise<{ id: string; text: string }>
  nextAction: () => Promise<{ window: string | null; next: string | null; progress: string | null; updated: string | null } | null>
}

/** C-1 TaskMessage shape (Contract §6). */
export interface ControlCenterTaskMessage {
  from: string
  to: string | null
  taskId: string | null
  kind: 'request' | 'handoff' | 'evidence' | 'decision'
  body: string
  evidenceRef: string[]
  sentAt: number
}

/** Injected project-room service contract (C-1). */
export interface ControlCenterRoomService {
  board: ControlCenterKanbanService
  send: (input: {
    from: string
    to?: string | null
    taskId?: string | null
    kind: 'request' | 'handoff' | 'evidence' | 'decision'
    body: string
    evidenceRef?: string[]
  }) => Promise<{ ok: boolean; message: ControlCenterTaskMessage }>
  listMessages: (input?: { inbox?: string | null; taskId?: string | null; limit?: number }) => Promise<{
    messages: ControlCenterTaskMessage[]
    count: number
  }>
  transfer: (input: { from: string; to: string; taskId?: string | null; kind?: 'request' | 'handoff' | 'evidence' | 'decision'; body: string }) => Promise<{
    ok: boolean
    message: ControlCenterTaskMessage
    handoff: boolean
  }>
  listMembers: () => Promise<{ members: Array<{ id: string; status: string }> }>
}


/** Handle returned by mountControlCenterEntry for snapshot routes. */
export interface ControlCenterMountHandle {
  dispose: () => void
  consumers: Record<string, unknown>
}

export function resolveControlCenterEventSource(): ControlCenterEventSource | null

export function resolveWindowEmployeeService(): ControlCenterEmployeeService | null

export function resolveWindowKanbanService(): ControlCenterKanbanService | null

export function mountControlCenterEntry(options: {
  document: Document
  pathname: string
  eventSource?: ControlCenterEventSource | null
  employeeService?: ControlCenterEmployeeService | null
  commercialService?: ControlCenterCommercialService | null
  kanbanService?: ControlCenterKanbanService | null
  roomService?: ControlCenterRoomService | null
}): ControlCenterMountHandle
