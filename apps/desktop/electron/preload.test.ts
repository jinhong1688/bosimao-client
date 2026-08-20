import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => {
  const exposed: Array<[string, unknown]> = []
  const sendSync = vi.fn()

  return { exposed, sendSync }
})

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, value: unknown) => {
      mocks.exposed.push([key, value])
    }
  },
  ipcRenderer: {
    sendSync: (...args: unknown[]) => mocks.sendSync(...args)
  },
  webUtils: {}
}))

// P2-2: the admin token is ONLY injected into the admin window. The main
// process marks that window by appending --bosimao-admin-window to
// additionalArguments, which the sandboxed preload reads from process.argv.
// Client windows (main/session/instance) never carry the flag, so the preload
// must not even request the token for them.
const ADMIN_ARG = '--bosimao-admin-window'

function setAdminWindowFlag(present: boolean) {
  const index = process.argv.indexOf(ADMIN_ARG)

  if (present && index === -1) {
    process.argv.push(ADMIN_ARG)
  }

  if (!present && index !== -1) {
    process.argv.splice(index, 1)
  }
}

describe('preload B3 admin-token injection (P2-2)', () => {
  beforeEach(() => {
    mocks.exposed.length = 0
    mocks.sendSync.mockReset()
    vi.resetModules()
    setAdminWindowFlag(false)
  })

  it('installs window.__BOSIMAO_ADMIN_TOKEN__ only in the admin window', async () => {
    mocks.sendSync.mockReturnValue('tok-abc-123')
    setAdminWindowFlag(true)
    await import('./preload')

    expect(mocks.exposed).toContainEqual(['__BOSIMAO_ADMIN_TOKEN__', 'tok-abc-123'])
  })

  it('leaves client windows clean: no token request and no injection even when main holds one', async () => {
    mocks.sendSync.mockReturnValue('tok-abc-123')
    await import('./preload')

    expect(mocks.exposed.some(([key]) => key === '__BOSIMAO_ADMIN_TOKEN__')).toBe(false)
    expect(mocks.sendSync).not.toHaveBeenCalled()
  })

  it('leaves the window clean when the main process returns no token', async () => {
    mocks.sendSync.mockReturnValue('')
    setAdminWindowFlag(true)
    await import('./preload')

    expect(mocks.exposed.some(([key]) => key === '__BOSIMAO_ADMIN_TOKEN__')).toBe(false)
  })

  it('leaves the window clean when the IPC channel throws', async () => {
    mocks.sendSync.mockImplementation(() => {
      throw new Error('no such channel')
    })
    setAdminWindowFlag(true)
    await import('./preload')

    expect(mocks.exposed.some(([key]) => key === '__BOSIMAO_ADMIN_TOKEN__')).toBe(false)
  })

  it('never logs the token or writes it into the error path', async () => {
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => {})
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {})
    mocks.sendSync.mockReturnValue('tok-secret-xyz')
    setAdminWindowFlag(true)
    await import('./preload')

    expect(logSpy).not.toHaveBeenCalled()
    expect(errorSpy).not.toHaveBeenCalled()
    logSpy.mockRestore()
    errorSpy.mockRestore()
  })
})
