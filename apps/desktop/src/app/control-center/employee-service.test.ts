import { describe, expect, it, vi } from 'vitest'

import { AdminUnauthorizedError, createDesktopEmployeeService, isAdminUnauthorizedError, resolveAdminToken } from './employee-service'

describe('desktop employee-service adapter (B1, A1 contract)', () => {
  it('wraps the A1 methods and normalizes payloads', async () => {
    const requestGateway = vi.fn(async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      if (method === 'bosimao.employee.create') {
        return { employee_id: 'e1', profile: 'bosimao-emp-1', name: params.name ?? 'Unnamed', state: 'running', port: 4100, created_at: 1 }
      }
      if (method === 'bosimao.connectionCode.issue') {
        return { code: 'BSC-1', employee_id: 'e1', expires_at: 1754010300, scopes: ['gateway'] }
      }
      return { revoked: true }
    })
    const service = createDesktopEmployeeService(requestGateway)

    const employee = await service.createEmployee({ name: 'Alice' })
    expect(employee).toEqual({ id: 'e1', name: 'Alice', status: 'ready', port: 4100, createdAt: 1 })

    const code = await service.issueConnectionCode({ employeeId: 'e1' })
    expect(code).toMatchObject({ code: 'BSC-1', employeeId: 'e1', scopes: ['gateway'] })
    expect(code.expiresAt).toBe(new Date(1754010300 * 1000).toISOString())

    await service.revokeConnectionCode({ employeeId: 'e1', code: 'BSC-1' })

    expect(requestGateway.mock.calls.map(call => call[0])).toEqual([
      'bosimao.employee.create',
      'bosimao.connectionCode.issue',
      'bosimao.connectionCode.revoke'
    ])
    expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.issue', { employee_id: 'e1' })
    expect(requestGateway).toHaveBeenCalledWith('bosimao.connectionCode.revoke', { code: 'BSC-1' })
  })

  it('normalizes employee states and rejects malformed payloads', async () => {
    const requestGateway = vi.fn(async (): Promise<unknown> => ({ employee_id: 'e2', name: 'Bob', state: 'stopped', port: 0, created_at: 1 }))
    const service = createDesktopEmployeeService(requestGateway)

    expect(await service.createEmployee({ name: 'Bob' })).toEqual({ id: 'e2', name: 'Bob', status: 'stopped', port: 0, createdAt: 1 })

    requestGateway.mockResolvedValueOnce({ employee_id: 'e3' })
    await expect(service.createEmployee({ name: 'Bad' })).rejects.toMatchObject({ code: 'invalid_payload' })
  })
})

describe('desktop employee-service admin identity (B2b)', () => {
  it('carries the admin token on management calls from the injected provider', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.employee.create') {
        return { employee_id: 'e1', profile: 'bosimao-emp-1', name: 'Alice', state: 'running', port: 4100, created_at: 1 }
      }
      if (method === 'bosimao.connectionCode.issue') {
        return { code: 'BSC-1', employee_id: 'e1', expires_at: 1754010300, scopes: ['gateway'] }
      }
      return { revoked: true }
    }
    const service = createDesktopEmployeeService(requestGateway, () => 'secret-admin-token')

    await service.createEmployee({ name: 'Alice' })
    await service.issueConnectionCode({ employeeId: 'e1' })
    await service.revokeConnectionCode({ employeeId: 'e1', code: 'BSC-1' })

    expect(calls.map(call => call.params.admin_token)).toEqual(['secret-admin-token', 'secret-admin-token', 'secret-admin-token'])
    expect(calls[0].params).toEqual({ name: 'Alice', admin_token: 'secret-admin-token' })
    expect(calls[1].params).toEqual({ employee_id: 'e1', admin_token: 'secret-admin-token' })
    expect(calls[2].params).toEqual({ code: 'BSC-1', admin_token: 'secret-admin-token' })
  })

  it('resolves the admin token from window.__BOSIMAO_ADMIN_TOKEN__ by default', () => {
    const previous = (globalThis as { window?: unknown }).window
    ;(globalThis as { window?: unknown }).window = { __BOSIMAO_ADMIN_TOKEN__: 'injected-token' }
    try {
      expect(resolveAdminToken()).toBe('injected-token')
    } finally {
      if (previous === undefined) delete (globalThis as { window?: unknown }).window
      else (globalThis as { window?: unknown }).window = previous
    }
  })

  it('maps a -32003 rejection to an unauthorized error instead of success', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw { code: -32003, message: 'management methods require admin identity' }
    }
    const service = createDesktopEmployeeService(requestGateway, () => null)

    await expect(service.createEmployee({ name: 'Alice' })).rejects.toBeInstanceOf(AdminUnauthorizedError)
    await expect(service.issueConnectionCode({ employeeId: 'e1' })).rejects.toMatchObject({ kind: 'unauthorized', code: -32003 })
    await expect(service.revokeConnectionCode({ employeeId: 'e1', code: 'BSC-1' })).rejects.toBeInstanceOf(AdminUnauthorizedError)
  })

  it('recognizes the admin-identity message the shared gateway client surfaces as an Error', () => {
    expect(isAdminUnauthorizedError(new Error('management methods require admin identity'))).toBe(true)
    expect(isAdminUnauthorizedError({ code: -32003 })).toBe(true)
    expect(isAdminUnauthorizedError(new Error('employee unavailable'))).toBe(false)
  })

  it('never leaks the token into the unauthorized error message', async () => {
    const token = 'super-secret-admin-token'
    const requestGateway = async (): Promise<unknown> => {
      throw { code: -32003, message: 'management methods require admin identity' }
    }
    const service = createDesktopEmployeeService(requestGateway, () => token)

    await expect(service.createEmployee({ name: 'Alice' })).rejects.toMatchObject({
      message: expect.not.stringContaining(token)
    })
    try {
      await service.createEmployee({ name: 'Alice' })
      expect.unreachable('should have thrown')
    } catch (error) {
      expect(String(error)).not.toContain(token)
    }
  })
})

describe('desktop employee-service list/status/stop (B5)', () => {
  it('drives list/status/stop with the admin token attached', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.employee.list') {
        return { employees: [{ employee_id: 'e1', profile: 'bosimao-emp-1', name: 'Alice', state: 'running', port: 4100, created_at: 10 }] }
      }
      if (method === 'bosimao.employee.status') {
        return { employee_id: 'e1', profile: 'bosimao-emp-1', name: 'Alice', state: 'running', port: 4100, created_at: 10 }
      }
      if (method === 'bosimao.employee.stop') {
        return { employee_id: 'e1', state: 'stopped' }
      }
      if (method === 'bosimao.employee.start') {
        return { employee_id: 'e1', name: 'Researcher', state: 'running', port: 6123 }
      }
      return {}
    }
    const service = createDesktopEmployeeService(requestGateway, () => 'admin-token')

    const listed = await service.listEmployees()
    expect(listed).toEqual([{ id: 'e1', name: 'Alice', status: 'ready', port: 4100, createdAt: 10 }])
    expect(await service.employeeStatus({ employeeId: 'e1' })).toEqual({ id: 'e1', name: 'Alice', status: 'ready', port: 4100, createdAt: 10 })
    expect(await service.stopEmployee({ employeeId: 'e1' })).toEqual({ employeeId: 'e1', state: 'stopped' })
    expect(await service.startEmployee({ employeeId: 'e1' })).toMatchObject({ id: 'e1', status: 'ready', port: 6123 })

    expect(calls.map(call => [call.method, call.params.admin_token])).toEqual([
      ['bosimao.employee.list', 'admin-token'],
      ['bosimao.employee.status', 'admin-token'],
      ['bosimao.employee.stop', 'admin-token'],
      ['bosimao.employee.start', 'admin-token']
    ])
  })

  it('maps -32003 on list/status/stop to the unauthorized error', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw new Error('management methods require admin identity')
    }
    const service = createDesktopEmployeeService(requestGateway, () => null)

    await expect(service.listEmployees()).rejects.toBeInstanceOf(AdminUnauthorizedError)
    await expect(service.employeeStatus({ employeeId: 'e1' })).rejects.toBeInstanceOf(AdminUnauthorizedError)
    await expect(service.stopEmployee({ employeeId: 'e1' })).rejects.toMatchObject({ kind: 'unauthorized', code: -32003 })
  })
})
describe('desktop employee-service rename (员工档案编辑, R3)', () => {
  it('calls bosimao.employee.rename with the admin token and normalizes the payload', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.employee.rename') {
        return { employee_id: 'e1', profile: 'bosimao-emp-1', name: params.name, state: 'running', port: 4100, created_at: 1 }
      }
      return {}
    }
    const service = createDesktopEmployeeService(requestGateway, () => 'admin-token')

    const renamed = await service.renameEmployee({ employeeId: 'e1', name: '爱丽丝' })
    expect(renamed).toEqual({ id: 'e1', name: '爱丽丝', status: 'ready', port: 4100, createdAt: 1 })
    expect(calls[0].method).toBe('bosimao.employee.rename')
    expect(calls[0].params).toEqual({ employee_id: 'e1', name: '爱丽丝', admin_token: 'admin-token' })
  })

  it('maps -32003 on rename to the unauthorized error (fail-closed)', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw new Error('management methods require admin identity')
    }
    const service = createDesktopEmployeeService(requestGateway, () => null)

    await expect(service.renameEmployee({ employeeId: 'e1', name: 'x' })).rejects.toBeInstanceOf(AdminUnauthorizedError)
  })
})
