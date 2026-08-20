import { describe, expect, it, vi } from 'vitest'

import { openEmployeeConfigInPlace } from './employee-config-dialog'

describe('openEmployeeConfigInPlace', () => {
  it('opens and loads config in the current page without profile or window actions', async () => {
    const selectProfile = vi.fn()
    const navigate = vi.fn()
    const openWindow = vi.fn()
    const setEmployee = vi.fn()
    const setLoaded = vi.fn()
    const load = vi.fn().mockResolvedValue({ provider: 'deepseek', model: 'm1', fallback: { mode: 'off' } })
    const setConfig = vi.fn()

    await openEmployeeConfigInPlace({ employeeId: 'emp-1', employee: { employee_id: 'emp-1' }, setEmployee, setLoaded, load, setConfig })

    expect(setEmployee).toHaveBeenCalledWith({ employee_id: 'emp-1' })
    expect(setLoaded).toHaveBeenNthCalledWith(1, false)
    expect(load).toHaveBeenCalledWith('emp-1')
    expect(setConfig).toHaveBeenCalledWith({ provider: 'deepseek', model: 'm1', fallback: { mode: 'off' } })
    expect(setLoaded).toHaveBeenLastCalledWith(true)
    expect(selectProfile).not.toHaveBeenCalled()
    expect(navigate).not.toHaveBeenCalled()
    expect(openWindow).not.toHaveBeenCalled()
  })
})
