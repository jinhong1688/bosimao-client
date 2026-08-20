// @ts-check

/**
 * A1 JSON-RPC employee-service adapter for the Control Center employee page.
 *
 * Maps the A1 methods (bosimao.employee.create/list/status/stop,
 * bosimao.connectionCode.issue/revoke) onto the injected EmployeeService
 * contract the employee-manager controller consumes. `requestGateway` is the
 * host's JSON-RPC call surface (the desktop gateway); the control center
 * itself does not open sockets or invent wire protocols. Admin identity is the
 * desktop host's responsibility (see the desktop employee-service adapter).
 */

/** @param {string} state @returns {'provisioning' | 'ready' | 'stopped' | 'error'} */
export function normalizeEmployeeStatus(state) {
  if (state === 'running') return 'ready'
  if (state === 'created') return 'provisioning'
  if (state === 'stopped') return 'stopped'
  return 'error'
}

/** @param {unknown} raw @returns {{ id: string, name: string, status: import('./employee-manager.mjs').EmployeeStatus, port?: number | null, createdAt?: number }} */
export function normalizeEmployee(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.employee_id !== 'string' || typeof value.state !== 'string') throw { code: 'invalid_payload' }
  return {
    id: value.employee_id,
    name: typeof value.name === 'string' ? value.name : value.employee_id,
    status: normalizeEmployeeStatus(value.state),
    ...(typeof value.port === 'number' ? { port: value.port } : {}),
    ...(typeof value.created_at === 'number' ? { createdAt: value.created_at } : {})
  }
}

/** @param {unknown} raw @returns {ReturnType<typeof normalizeEmployee>[]} */
export function normalizeEmployeeList(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (!Array.isArray(value.employees)) throw { code: 'invalid_payload' }
  return value.employees.map(normalizeEmployee)
}

/** @param {unknown} raw @returns {{ employeeId: string, state: string }} */
export function normalizeStopResult(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (typeof value.employee_id !== 'string' || typeof value.state !== 'string') throw { code: 'invalid_payload' }
  return { employeeId: value.employee_id, state: value.state }
}

/** @param {unknown} raw @returns {{ code: string, employeeId: string, expiresAt: string, scopes: string[] }} */
export function normalizeIssuedCode(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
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
    expiresAt: new Date((/** @type {number} */ (value.expires_at)) * 1000).toISOString(),
    scopes: [...(/** @type {string[]} */ (value.scopes))]
  }
}

/**
 * @param {(method: string, params: unknown) => Promise<unknown>} requestGateway
 * @returns {import('./employee-manager.mjs').EmployeeService}
 */
export function createJsonRpcEmployeeService(requestGateway) {
  return {
    async createEmployee({ name }) {
      const raw = await requestGateway('bosimao.employee.create', name && name.trim() ? { name } : {})
      return normalizeEmployee(raw)
    },
    async listEmployees() {
      const raw = await requestGateway('bosimao.employee.list', {})
      return normalizeEmployeeList(raw)
    },
    async employeeStatus({ employeeId }) {
      const raw = await requestGateway('bosimao.employee.status', { employee_id: employeeId })
      return normalizeEmployee(raw)
    },
    async stopEmployee({ employeeId }) {
      const raw = await requestGateway('bosimao.employee.stop', { employee_id: employeeId })
      return normalizeStopResult(raw)
    },
    async issueConnectionCode({ employeeId }) {
      const raw = await requestGateway('bosimao.connectionCode.issue', { employee_id: employeeId })
      return normalizeIssuedCode(raw)
    },
    async revokeConnectionCode({ employeeId, code }) {
      await requestGateway('bosimao.connectionCode.revoke', { code })
      return undefined
    },
    /** 员工档案编辑 (R3): bosimao.employee.rename, admin-gated server-side. */
    async renameEmployee({ employeeId, name }) {
      const raw = await requestGateway('bosimao.employee.rename', { employee_id: employeeId, name })
      return normalizeEmployee(raw)
    }
  }
}
