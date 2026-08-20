import type { GatewayRequest } from '@/app/connect/connect-gate'

/**
 * Desktop JSON-RPC employee-service adapter (B1 + B2b + B5).
 *
 * Wraps the A1 admin methods (bosimao.employee.create/list/status/stop,
 * bosimao.connectionCode.issue/revoke) into the injected EmployeeService
 * contract the control-center employee manager consumes. It reuses the
 * desktop's existing requestGateway — no new socket, transport, or wire
 * protocol.
 *
 * B2b (admin identity): management methods require the process-local admin
 * token on the server (-32003 otherwise). The token is NEVER hardcoded in the
 * renderer; it is read from an injected provider that by default resolves
 * `window.__BOSIMAO_ADMIN_TOKEN__`, which the trusted runtime/main process
 * installs over its admin channel. When no token is available the server
 * refuses the call and the adapter surfaces a typed AdminUnauthorizedError —
 * it never fabricates success. The token itself never enters error messages,
 * DOM, or logs.
 */
export interface DesktopEmployee {
  id: string
  name: string
  status: 'provisioning' | 'ready' | 'stopped' | 'error'
  port?: number | null
  createdAt?: number
}

export interface DesktopIssuedCode {
  code: string
  employeeId: string
  expiresAt: string
  scopes: string[]
}

export interface DesktopEmployeeService {
  createEmployee: (input: { name: string }) => Promise<DesktopEmployee>
  listEmployees: () => Promise<DesktopEmployee[]>
  employeeStatus: (input: { employeeId: string }) => Promise<DesktopEmployee>
  stopEmployee: (input: { employeeId: string }) => Promise<{ employeeId: string; state: string }>
  startEmployee: (input: { employeeId: string }) => Promise<DesktopEmployee>
  issueConnectionCode: (input: { employeeId: string }) => Promise<DesktopIssuedCode>
  revokeConnectionCode: (input: { employeeId: string; code: string }) => Promise<void>
  /** 员工档案编辑 (R3): control-center-only rename. */
  renameEmployee: (input: { employeeId: string; name: string }) => Promise<DesktopEmployee>
}

export type AdminTokenProvider = () => string | null

/** Server-side admin-gate failure (JSON-RPC -32003). */
export class AdminUnauthorizedError extends Error {
  readonly code = -32003 as const
  readonly kind = 'unauthorized' as const

  constructor(message = 'Management methods require admin identity.') {
    super(message)
    this.name = 'AdminUnauthorizedError'
  }
}

export function isAdminUnauthorizedError(error: unknown): error is AdminUnauthorizedError {
  const value = error as { code?: unknown; message?: unknown; name?: unknown } | null | undefined
  if (value?.code === -32003 || value?.name === 'AdminUnauthorizedError') return true
  const message = typeof value?.message === 'string' ? value.message : ''
  // The shared JsonRpcGatewayClient rejects with `new Error(frame.error.message)`,
  // so the JSON-RPC code is lost; the server's -32003 message is the signal.
  return /admin identity/i.test(message)
}

function throwIfAdminUnauthorized(error: unknown): never {
  if (isAdminUnauthorizedError(error)) throw new AdminUnauthorizedError()
  throw error
}

/**
 * Default admin-token provider: reads the renderer injection point installed
 * by the trusted runtime/main process. Returns null when absent (calls then
 * fail with an unauthorized error instead of fabricating success).
 */
export function resolveAdminToken(): string | null {
  const globalWindow = typeof window !== 'undefined' ? window : undefined
  const value = (globalWindow as { __BOSIMAO_ADMIN_TOKEN__?: unknown } | undefined)?.__BOSIMAO_ADMIN_TOKEN__
  return typeof value === 'string' && value.length > 0 ? value : null
}

function normalizeEmployeeStatus(state: string): DesktopEmployee['status'] {
  if (state === 'running') return 'ready'
  if (state === 'created') return 'provisioning'
  if (state === 'stopped') return 'stopped'
  return 'error'
}

function normalizeEmployee(raw: unknown): DesktopEmployee {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.employee_id !== 'string' || typeof value.state !== 'string') throw { code: 'invalid_payload' }
  return {
    id: value.employee_id,
    name: typeof value.name === 'string' ? value.name : value.employee_id,
    status: normalizeEmployeeStatus(value.state),
    ...(typeof value.port === 'number' ? { port: value.port } : {}),
    ...(typeof value.created_at === 'number' ? { createdAt: value.created_at } : {})
  }
}

function normalizeEmployeeList(raw: unknown): DesktopEmployee[] {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (!Array.isArray(value.employees)) throw { code: 'invalid_payload' }
  return (value.employees as unknown[]).map(normalizeEmployee)
}

function normalizeStopResult(raw: unknown): { employeeId: string; state: string } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (typeof value.employee_id !== 'string' || typeof value.state !== 'string') throw { code: 'invalid_payload' }
  return { employeeId: value.employee_id, state: value.state }
}

function normalizeIssuedCode(raw: unknown): DesktopIssuedCode {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  if (
    typeof value.code !== 'string' ||
    typeof value.employee_id !== 'string' ||
    typeof value.expires_at !== 'number' ||
    !Array.isArray(value.scopes)
  ) {
    throw { code: 'invalid_payload' }
  }
  return {
    code: value.code,
    employeeId: value.employee_id,
    expiresAt: new Date(value.expires_at * 1000).toISOString(),
    scopes: [...(value.scopes as string[])]
  }
}

export function createDesktopEmployeeService(
  requestGateway: GatewayRequest,
  adminTokenProvider: AdminTokenProvider = resolveAdminToken
): DesktopEmployeeService {
  /** Admin identity is attached per call, never cached in module state. */
  const adminParams = (): { admin_token?: string } => {
    const token = adminTokenProvider()
    return token ? { admin_token: token } : {}
  }

  return {
    async createEmployee({ name }) {
      try {
        const raw = await requestGateway('bosimao.employee.create', {
          ...(name && name.trim() ? { name } : {}),
          ...adminParams()
        })
        return normalizeEmployee(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async listEmployees() {
      try {
        const raw = await requestGateway('bosimao.employee.list', { ...adminParams() })
        return normalizeEmployeeList(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async employeeStatus({ employeeId }) {
      try {
        const raw = await requestGateway('bosimao.employee.status', { employee_id: employeeId, ...adminParams() })
        return normalizeEmployee(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async startEmployee({ employeeId }) {
      try {
        const raw = await requestGateway('bosimao.employee.start', { employee_id: employeeId, ...adminParams() })
        return normalizeEmployee(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async stopEmployee({ employeeId }) {
      try {
        const raw = await requestGateway('bosimao.employee.stop', { employee_id: employeeId, ...adminParams() })
        return normalizeStopResult(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async issueConnectionCode({ employeeId }) {
      try {
        const raw = await requestGateway('bosimao.connectionCode.issue', {
          employee_id: employeeId,
          ...adminParams()
        })
        return normalizeIssuedCode(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async revokeConnectionCode({ employeeId, code }) {
      try {
        await requestGateway('bosimao.connectionCode.revoke', { code, ...adminParams() })
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    },
    async renameEmployee({ employeeId, name }) {
      try {
        const raw = await requestGateway('bosimao.employee.rename', {
          employee_id: employeeId,
          name,
          ...adminParams()
        })
        return normalizeEmployee(raw)
      } catch (error) {
        return throwIfAdminUnauthorized(error)
      }
    }
  }
}
