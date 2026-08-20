import { afterEach, describe, expect, it, vi } from 'vitest'

import { ADMIN_WINDOW_TRIGGER_URL, openAdminWindow } from './admin-window'

describe('admin window trigger (T1)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('asks the main process for the standalone admin window via the sentinel URL', () => {
    const open = vi.fn()
    vi.stubGlobal('open', open)

    openAdminWindow()

    expect(open).toHaveBeenCalledWith(ADMIN_WINDOW_TRIGGER_URL, '_blank')
  })

  it('matches the sentinel host the electron main process recognizes', () => {
    // Keep this in lockstep with electron/main.ts's ADMIN_WINDOW_TRIGGER_HOST:
    // the renderer sentinel must always start with the host the main process
    // intercepts in setWindowOpenHandler.
    expect(ADMIN_WINDOW_TRIGGER_URL.startsWith('https://admin.bosimao.local/')).toBe(true)
  })
})
