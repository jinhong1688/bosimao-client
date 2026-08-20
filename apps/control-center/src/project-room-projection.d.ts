/**
 * C-1 project room: type declarations for the vanilla projection module.
 * Mirrors the runtime shapes produced by project-room-projection.mjs.
 */

export type TaskMessageKind = 'request' | 'handoff' | 'evidence' | 'decision'

export interface TaskMessage {
  from: string
  to: string | null
  taskId: string | null
  kind: TaskMessageKind
  body: string
  evidenceRef: string[]
  sentAt: number
  messageId: string | null
  roomId: string | null
  sequence: number | null
  clientMessageId: string | null
}

export interface MessageList {
  messages: TaskMessage[]
}

export interface RoomMember {
  id: string
  status: string
}

export interface MemberList {
  members: RoomMember[]
}

export declare function normalizeTaskMessage(raw: unknown): TaskMessage
export declare function normalizeMessageList(raw: unknown): MessageList
export declare function normalizeMemberList(raw: unknown): MemberList
export declare const ROOM_STATUS_LABELS: Record<string, string>
