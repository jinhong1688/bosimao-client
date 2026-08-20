export interface TerminalSessionOwner {
  profile: string
  webContentsId: number
}

export interface TerminalSessionRecord extends TerminalSessionOwner {
  pty: {
    kill: () => void
  }
}

export interface TerminalSessionRequest {
  profile: string | null | undefined
  senderId: number | null | undefined
}

// The single gate shared by every terminal read/mutation/dispose handler. A
// session id is usable ONLY by the same webContents that created it, under the
// profile it was created for. Another window reusing the id, a profile switch,
// or missing identity is refused outright, so a stale session id can neither
// write, resize, read cwd, nor kill another window's PTY.
export function isTerminalSessionRequestAuthorized(
  owner: TerminalSessionOwner | null | undefined,
  request: TerminalSessionRequest
): boolean {
  const profile = typeof request.profile === 'string' ? request.profile.trim() : ''

  return (
    Boolean(owner) &&
    Number.isInteger(request.senderId) &&
    Boolean(profile) &&
    owner.webContentsId === request.senderId &&
    owner.profile === profile
  )
}

// Profile-switch cleanup, by profile dimension. Every session whose bound
// profile no longer matches the profile being activated is dropped: its PTY is
// killed once and the map entry is removed, so the old session id can neither
// mutate nor emit afterwards. A missing/empty target profile matches nothing,
// so it drops every session rather than orphaning PTYs with an unknown binding.
// Returns the disposed ids in map order.
export function disposeTerminalSessionsForProfile(
  sessions: Map<string, TerminalSessionRecord>,
  nextProfile: string | null | undefined
): string[] {
  const keep = typeof nextProfile === 'string' ? nextProfile.trim() : ''

  const disposed: string[] = []

  for (const [id, session] of [...sessions.entries()]) {
    if (keep && session.profile === keep) {
      continue
    }

    sessions.delete(id)
    disposed.push(id)

    try {
      session.pty.kill()
    } catch {
      // Process may already be gone.
    }
  }

  return disposed
}

// Guards every queued terminal callback (onData / onExit) against sessions
// that were revoked by dispose: the callback only runs while the session is
// still the live map entry, so a stale session object cannot emit to a window
// that no longer owns it, and a replacement record under the same id does not
// re-enable the stale object.
export function runLiveTerminalSessionCallback(
  sessions: Map<string, TerminalSessionRecord>,
  id: string,
  session: TerminalSessionRecord | null | undefined,
  callback: () => void
): boolean {
  if (!session || sessions.get(id) !== session) {
    return false
  }

  callback()

  return true
}
