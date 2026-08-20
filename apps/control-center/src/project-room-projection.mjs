/**
 * C-1 project room: TaskMessage / room state projection (pure normalize).
 *
 * RE-EXPORT of the single source of truth in apps/shared
 * (apps/shared/src/project-room-projection.ts). Both project-room adapter
 * chains (control-center mjs and desktop ts) now share one implementation —
 * stable identity fields, dedupe and sequence ordering are identical on
 * every surface (P2 统一结构与共享投影实现).
 *
 * No DOM, no network — unit-testable in isolation.
 */
export {
  normalizeMemberList,
  normalizeMessageList,
  normalizeTaskMessage,
  ROOM_STATUS_LABELS
} from '../../shared/src/project-room-projection.ts'
