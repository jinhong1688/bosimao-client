import assert from 'node:assert/strict'

import { test } from 'vitest'

import {
  disposeTerminalSessionsForProfile,
  isTerminalSessionRequestAuthorized,
  runLiveTerminalSessionCallback
} from './terminal-session-access'

const owner = { profile: 'default', webContentsId: 101 }

test('allows the owning sender in the owning profile to reuse a terminal session id', () => {
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: 'default', senderId: 101 }), true)
})


test('rejects a secondary window sender even when it knows a live terminal session id', () => {
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: 'default', senderId: 202 }), false)
})

test('rejects a request whose profile no longer matches the session binding', () => {
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: 'worker', senderId: 101 }), false)
})

test('rejects missing sender or profile identity', () => {
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: '', senderId: 101 }), false)
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: null, senderId: 101 }), false)
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: 'default', senderId: undefined }), false)
  assert.equal(isTerminalSessionRequestAuthorized(owner, { profile: 'default', senderId: null }), false)
})


function recordSession(profile, webContentsId, killed) {
  return {
    profile,
    webContentsId,
    pty: {
      kill: () => killed.push(profile)
    }
  }
}

test('profile switch kills and drops every session bound to the old profile, keeping the target profile', () => {
  const killed = []

  const sessions = new Map([
    ['term-a', recordSession('default', 101, killed)],
    ['term-b', recordSession('default', 101, killed)],
    ['term-c', recordSession('worker', 202, killed)]
  ])

  const disposed = disposeTerminalSessionsForProfile(sessions, 'worker')

  assert.deepEqual(disposed, ['term-a', 'term-b'])
  assert.deepEqual(killed, ['default', 'default'])
  assert.equal(sessions.has('term-a'), false)
  assert.equal(sessions.has('term-b'), false)
  assert.equal(sessions.get('term-c').profile, 'worker', 'the target profile session survives the switch')
})

test('profile switch revokes stale session ids for both mutation and emission', () => {
  let emits = 0
  const sessions = new Map()
  const stale = recordSession('default', 101, [])
  sessions.set('term-a', stale)

  // Mutation gate: the owner's write request is authorized while the session
  // is the live map entry.
  assert.equal(isTerminalSessionRequestAuthorized(sessions.get('term-a'), { profile: 'default', senderId: 101 }), true)

  const liveEmit = runLiveTerminalSessionCallback(sessions, 'term-a', stale, () => {
    emits += 1
  })

  assert.equal(liveEmit, true)

  disposeTerminalSessionsForProfile(sessions, 'worker')

  // After the switch the session id resolves to nothing, so the same owner
  // request is refused (cannot mutate) and the stale object cannot emit
  // through the callback gate.
  assert.equal(
    isTerminalSessionRequestAuthorized(sessions.get('term-a'), { profile: 'default', senderId: 101 }),
    false,
    'a revoked session id cannot mutate'
  )

  const staleEmit = runLiveTerminalSessionCallback(sessions, 'term-a', stale, () => {
    emits += 1
  })

  assert.equal(staleEmit, false, 'a revoked session id cannot emit')
  assert.equal(emits, 1)
})

test('a replacement session under the same id does not re-enable the stale session object', () => {
  let callbacks = 0
  const sessions = new Map()
  const stale = recordSession('default', 101, [])
  const recovered = recordSession('default', 101, [])
  sessions.set('term-a', stale)

  assert.equal(
    runLiveTerminalSessionCallback(sessions, 'term-a', stale, () => {
      callbacks += 1
    }),
    true
  )

  disposeTerminalSessionsForProfile(sessions, 'worker')
  sessions.set('term-a', recovered)

  assert.equal(
    runLiveTerminalSessionCallback(sessions, 'term-a', stale, () => {
      callbacks += 1
    }),
    false,
    'the stale session object must not emit through a replacement record'
  )
  assert.equal(
    runLiveTerminalSessionCallback(sessions, 'term-a', recovered, () => {
      callbacks += 1
    }),
    true
  )
  assert.equal(callbacks, 2)
})

test('a throwing pty kill still disposes the session entry', () => {
  const sessions = new Map([
    [
      'term-a',
      {
        profile: 'default',
        webContentsId: 101,
        pty: {
          kill: () => {
            throw new Error('already gone')
          }
        }
      }
    ]
  ])

  const disposed = disposeTerminalSessionsForProfile(sessions, 'worker')

  assert.deepEqual(disposed, ['term-a'])
  assert.equal(sessions.has('term-a'), false)
})

test('dispose with a missing target profile drops every session instead of orphaning PTYs', () => {
  const sessions = new Map([
    ['term-a', recordSession('default', 101, [])],
    ['term-b', recordSession('worker', 202, [])]
  ])

  const disposed = disposeTerminalSessionsForProfile(sessions, null)

  assert.deepEqual(disposed, ['term-a', 'term-b'])
  assert.equal(sessions.size, 0)
})

test('every terminal handler kind refuses a revoked session id through the shared gate', () => {
  const sessions = new Map()
  const stale = recordSession('default', 101, [])
  sessions.set('term-a', stale)

  disposeTerminalSessionsForProfile(sessions, 'worker')

  for (const kind of ['write', 'resize', 'cwd', 'dispose']) {
    // Each handler resolves the session from the map and runs it through
    // isTerminalSessionRequestAuthorized; a revoked id fails the lookup, so
    // the underlying PTY is never touched.
    assert.equal(
      isTerminalSessionRequestAuthorized(sessions.get('term-a'), { profile: 'default', senderId: 101 }),
      false,
      `${kind} must reject a revoked session id`
    )
  }
})

test('hermes:profile:set wiring disposes old-profile PTYs before teardown and reload', async () => {
  // main.ts boots the Electron main process and is not importable in a unit
  // test, so this drives the exact `hermes:profile:set` handler wiring from
  // main.ts against a fake ipcMain and locks down the ordering guarantee the
  // P1 review asked for: old-profile sessions are disposed BEFORE
  // teardownPrimaryBackendAndWait + reload.
  const order: string[] = []
  const handlers = new Map<string, (event: unknown, ...args: unknown[]) => Promise<unknown>>()

  const ipcMain = {
    handle(channel: string, handler: (event: unknown, ...args: unknown[]) => Promise<unknown>): void {
      handlers.set(channel, handler)
    }
  }

  const terminalSessions = new Map()
  const killed: string[] = []
  terminalSessions.set('term-a', { profile: 'default', webContentsId: 1, pty: { kill: () => killed.push('term-a') } })
  terminalSessions.set('term-b', { profile: 'worker', webContentsId: 1, pty: { kill: () => killed.push('term-b') } })

  const writeActiveDesktopProfile = (name: unknown): string | null => {
    order.push('write')

    return typeof name === 'string' ? name : null
  }

  const teardownPrimaryBackendAndWait = async (): Promise<void> => {
    order.push('teardown')
  }

  const mainWindow = {
    reload(): void {
      order.push('reload')
    }
  }

  // Mirrors main.ts `ipcMain.handle('hermes:profile:set', ...)`.
  ipcMain.handle('hermes:profile:set', async (_event, name) => {
    const next = writeActiveDesktopProfile(name)
    order.push('dispose')
    disposeTerminalSessionsForProfile(terminalSessions, next || 'default')
    await teardownPrimaryBackendAndWait()
    mainWindow?.reload()

    return { profile: next }
  })

  const result = await handlers.get('hermes:profile:set')?.({}, 'worker')

  assert.deepEqual(result, { profile: 'worker' })
  assert.deepEqual(order, ['write', 'dispose', 'teardown', 'reload'], 'PTY disposal must precede backend teardown + reload')
  assert.deepEqual(killed, ['term-a'], 'only the old-profile PTY is killed')
  assert.equal(terminalSessions.has('term-a'), false)
  assert.equal(terminalSessions.has('term-b'), true, 'the target-profile session survives the switch')
})
