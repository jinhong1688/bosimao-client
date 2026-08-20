import { describe, expect, it, vi } from 'vitest'

import { startEmployeeInPlace } from './employee-start-bridge'

describe('startEmployeeInPlace', () => {
  it('uses only the narrow desktop bridge and never opens a new window', async () => {
    const open = vi.spyOn(window, 'open')
    const employeeStart = vi.fn().mockResolvedValue({ ok: true, employee_id: 'employee-123', state: 'running' })

    const result = await startEmployeeInPlace({ employeeStart }, 'employee-123')

    expect(result.state).toBe('running')
    expect(employeeStart).toHaveBeenCalledTimes(1)
    expect(employeeStart).toHaveBeenCalledWith('employee-123')
    expect(open).not.toHaveBeenCalled()
    open.mockRestore()
  })

  it('rejects an empty employee id before invoking the bridge', async () => {
    const employeeStart = vi.fn()
    await expect(startEmployeeInPlace({ employeeStart }, '   ')).rejects.toThrow('员工标识不能为空')
    expect(employeeStart).not.toHaveBeenCalled()
  })
})
