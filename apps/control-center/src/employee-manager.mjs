// @ts-check

export const EMPLOYEE_MANAGER_SCHEMA_VERSION = 'control-center.employee-manager.v1'

/**
 * @typedef {'provisioning' | 'ready' | 'stopped' | 'error'} EmployeeStatus
 * @typedef {{ id: string, name: string, status: EmployeeStatus, port?: number | null, createdAt?: number }} Employee
 * @typedef {{ code: string, employeeId: string, expiresAt: string, scopes: string[] }} IssuedConnectionCode
 * @typedef {{ createEmployee: (input: { name: string }) => Promise<Employee>, listEmployees: () => Promise<Employee[]>, employeeStatus: (input: { employeeId: string }) => Promise<Employee>, stopEmployee: (input: { employeeId: string }) => Promise<{ employeeId: string, state: string }>, issueConnectionCode: (input: { employeeId: string }) => Promise<IssuedConnectionCode>, revokeConnectionCode: (input: { employeeId: string, code: string }) => Promise<void>, renameEmployee: (input: { employeeId: string, name: string }) => Promise<Employee> }} EmployeeService
 * @typedef {{ kind: 'unauthorized' | 'service', message: string }} EmployeeManagerError
 */

/**
 * Mask a connection code for display: only the last 4 characters stay visible.
 * @param {string} code
 */
export function maskConnectionCode(code) {
  if (typeof code !== 'string' || code.length <= 4) return code
  return `${'*'.repeat(code.length - 4)}${code.slice(-4)}`
}

/**
 * @param {{ revoked: boolean, expiresAt: string }} code
 * @param {string} nowIso
 * @returns {'active' | 'expired' | 'revoked'}
 */
export function connectionCodeStatus(code, nowIso) {
  if (code.revoked) return 'revoked'
  return Date.parse(code.expiresAt) <= Date.parse(nowIso) ? 'expired' : 'active'
}

/**
 * A revoked or expired code can never be redeemed again.
 * @param {{ revoked?: boolean, expiresAt: string }} code
 * @param {string} nowIso
 */
export function isConnectionCodeUsable(code, nowIso) {
  return !code.revoked && Date.parse(code.expiresAt) > Date.parse(nowIso)
}

/**
 * @param {unknown} error
 * @returns {EmployeeManagerError}
 */
function toEmployeeManagerError(error) {
  const value = /** @type {{ kind?: unknown, message?: unknown } | null | undefined} */ (error)
  const kind = value?.kind === 'unauthorized' ? 'unauthorized' : 'service'
  const message = value && typeof value.message === 'string' && value.message.trim().length > 0
    ? value.message
    : 'Employee service failed.'
  return { kind, message }
}

/**
 * Employee manager controller. The service is injected (A1 backend contract).
 * Action failures are recorded on the view model (and emitted) so the UI can
 * show an error state — e.g. an unauthorized admin-token failure — instead of
 * fabricating success.
 * @param {{ service: EmployeeService, now?: () => Date }} options
 */
export function createEmployeeManagerController({ service, now = () => new Date() }) {
  /** @type {Employee[]} */
  let employees = []
  /** @type {Map<string, { code: string, employeeId: string, expiresAt: string, scopes: string[], revoked: boolean }>} */
  const codes = new Map()
  /** @type {EmployeeManagerError | null} */
  let lastError = null
  /** @type {string | null} */
  let issuingEmployeeId = null
  /** @type {Set<(view: ReturnType<typeof buildEmployeeManagerViewModel>) => void>} */
  const listeners = new Set()

  const viewModel = () => buildEmployeeManagerViewModel({ employees, codes, lastError, issuingEmployeeId }, now().toISOString())

  function emit() {
    const next = viewModel()
    for (const listener of [...listeners]) listener(next)
  }

/** @param {unknown} error */
  function fail(error) {
    lastError = toEmployeeManagerError(error)
    emit()
  }

  function clearError() {
    if (lastError === null) return
    lastError = null
    emit()
  }

  return {
    /** @param {(view: ReturnType<typeof buildEmployeeManagerViewModel>) => void} listener */
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    viewModel,
    /** @param {string} name */
    async createEmployee(name) {
      try {
        const employee = await service.createEmployee({ name })
        employees = [...employees, employee]
        clearError()
        emit()
        return employee
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** Full list refresh (bosimao.employee.list). */
    async listEmployees() {
      try {
        employees = [...(await service.listEmployees())]
        clearError()
        emit()
        return employees
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** Per-row status refresh (bosimao.employee.status). */
    /** @param {string} employeeId */
    async refreshEmployeeStatus(employeeId) {
      try {
        const record = await service.employeeStatus({ employeeId })
        employees = employees.map(employee => (employee.id === employeeId ? record : employee))
        clearError()
        emit()
        return record
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** @param {string} employeeId */
    async stopEmployee(employeeId) {
      try {
        await service.stopEmployee({ employeeId })
        employees = employees.map(employee =>
          employee.id === employeeId ? { ...employee, status: 'stopped', port: null } : employee
        )
        clearError()
        emit()
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    /** @param {string} employeeId */
    async issueConnectionCode(employeeId) {
      // Busy feedback first: the row re-renders with a disabled "Issuing…"
      // button so a slow/backed-off issue is never a silent no-op.
      issuingEmployeeId = employeeId
      emit()
      try {
        const issued = await service.issueConnectionCode({ employeeId })
        codes.set(employeeId, { ...issued, revoked: false })
        issuingEmployeeId = null
        clearError()
        emit()
        return issued
      } catch (error) {
        issuingEmployeeId = null
        fail(error)
        return undefined
      }
    },
    /** @param {string} employeeId */
    async revokeConnectionCode(employeeId) {
      const current = codes.get(employeeId)
      if (!current) return false
      try {
        await service.revokeConnectionCode({ employeeId, code: current.code })
        codes.set(employeeId, { ...current, revoked: true })
        clearError()
        emit()
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    /**
     * 员工档案编辑 (R3, control-center-only).
     * @param {string} employeeId
     * @param {string} name
     */
    async renameEmployee(employeeId, name) {
      try {
        const renamed = await service.renameEmployee({ employeeId, name })
        employees = employees.map(employee => (employee.id === employeeId ? renamed : employee))
        clearError()
        emit()
        return renamed
      } catch (error) {
        fail(error)
        return undefined
      }
    }
  }
}

/**
 * @param {{ employees: Employee[], codes: Map<string, { code: string, employeeId: string, expiresAt: string, scopes: string[], revoked: boolean }>, lastError: EmployeeManagerError | null, issuingEmployeeId: string | null }} state
 * @param {string} nowIso
 */
export function buildEmployeeManagerViewModel(state, nowIso) {
  return {
    error: state.lastError,
    issuingEmployeeId: state.issuingEmployeeId,
    employees: state.employees.map(employee => {
      const code = state.codes.get(employee.id) ?? null
      return {
        id: employee.id,
        name: employee.name,
        status: employee.status,
        port: employee.port ?? null,
        createdAt: employee.createdAt ?? null,
        code: code
          ? {
              value: code.code,
              masked: maskConnectionCode(code.code),
              expiresAt: code.expiresAt,
              scopes: [...code.scopes],
              status: connectionCodeStatus(code, nowIso),
              usable: isConnectionCodeUsable(code, nowIso)
            }
          : null
      }
    })
  }
}

/**
 * Render the employee manager into #control-center-root and wire the create /
 * refresh / issue / copy / revoke / stop actions. No secrets are injected as
 * HTML; code values live only in value/attribute fields rendered via
 * textContent.
 * @param {Document} document
 * @param {ReturnType<typeof createEmployeeManagerController>} controller
 */
export function mountEmployeeManager(document, controller) {
  const rootElement = document.getElementById('control-center-root')
  if (!rootElement) return { dispose: () => {} }
  /** @type {HTMLElement} */
  const root = rootElement

  root.dataset.surface = 'control-center-employees'
  root.dataset.viewState = 'list'

  function render() {
    const view = controller.viewModel()
    root.replaceChildren()

    const heading = document.createElement('h1')
    heading.textContent = 'Bosimao employees'
    root.append(heading)

    if (view.error) {
      const banner = document.createElement('p')
      banner.setAttribute('role', 'alert')
      banner.dataset.employeeError = view.error.message
      banner.dataset.errorKind = view.error.kind
      banner.textContent = view.error.message
      root.append(banner)
    }

    const form = document.createElement('form')
    form.dataset.employeeCreate = 'true'
    const input = document.createElement('input')
    input.name = 'name'
    input.setAttribute('aria-label', 'Employee name')
    input.placeholder = 'Employee name'
    const submit = document.createElement('button')
    submit.type = 'submit'
    submit.textContent = 'Create employee'
    const refresh = document.createElement('button')
    refresh.type = 'button'
    refresh.dataset.action = 'refresh'
    refresh.textContent = 'Refresh'
    form.append(input, submit, refresh)
    root.append(form)

    const list = document.createElement('ul')
    for (const employee of view.employees) {
      const item = document.createElement('li')
      item.dataset.employeeId = employee.id
      const name = document.createElement('strong')
      name.textContent = employee.name
      const status = document.createElement('span')
      status.dataset.employeeStatus = employee.status
      status.textContent = `(${employee.status})`
      item.append(name, ' ', status)

      if (employee.port !== null && employee.port !== undefined) {
        const port = document.createElement('span')
        port.dataset.employeePort = String(employee.port)
        port.textContent = `port ${employee.port}`
        item.append(' ', port)
      }
      if (employee.createdAt !== null && employee.createdAt !== undefined) {
        const created = document.createElement('span')
        created.dataset.employeeCreated = String(employee.createdAt)
        created.textContent = `created ${new Date(employee.createdAt * 1000).toISOString()}`
        item.append(' ', created)
      }
      if (employee.status === 'ready' || employee.status === 'provisioning') {
        const stop = document.createElement('button')
        stop.type = 'button'
        stop.dataset.action = 'stop'
        stop.dataset.employeeId = employee.id
        stop.textContent = 'Stop'
        item.append(' ', stop)
      }

      if (employee.code) {
        const codeLine = document.createElement('div')
        codeLine.dataset.codeStatus = employee.code.status
        codeLine.dataset.issuedCode = 'true'
        const codeInput = document.createElement('input')
        codeInput.readOnly = true
        codeInput.value = employee.code.value
        codeInput.dataset.codeValue = employee.code.value
        codeLine.append(codeInput)
        const masked = document.createElement('span')
        masked.dataset.codeMasked = employee.code.masked
        masked.textContent = employee.code.masked
        codeLine.append(' ', masked)
        const expiry = document.createElement('span')
        expiry.dataset.codeExpiry = employee.code.expiresAt
        expiry.textContent = `expires ${employee.code.expiresAt}`
        codeLine.append(' ', expiry)
        const scopes = document.createElement('span')
        scopes.textContent = `scopes: ${employee.code.scopes.join(', ') || 'none'}`
        codeLine.append(' ', scopes)
        if (employee.code.usable) {
          const copy = document.createElement('button')
          copy.type = 'button'
          copy.dataset.action = 'copy'
          copy.dataset.employeeId = employee.id
          copy.dataset.codeValue = employee.code.value
          copy.textContent = 'Copy code'
          codeLine.append(' ', copy)
          const revoke = document.createElement('button')
          revoke.type = 'button'
          revoke.dataset.action = 'revoke'
          revoke.dataset.employeeId = employee.id
          revoke.textContent = 'Revoke code'
          codeLine.append(' ', revoke)
        } else {
          const note = document.createElement('span')
          note.dataset.codeUnusable = employee.code.status
          note.textContent = employee.code.status === 'revoked' ? '(revoked)' : '(expired)'
          codeLine.append(' ', note)
        }
        item.append(codeLine)
      } else {
        const issue = document.createElement('button')
        issue.type = 'button'
        issue.dataset.action = 'issue'
        issue.dataset.employeeId = employee.id
        if (view.issuingEmployeeId === employee.id) {
          issue.disabled = true
          issue.textContent = 'Issuing…'
        } else {
          issue.textContent = 'Issue connection code'
        }
        item.append(' ', issue)
      }
      // 员工档案编辑 (R3): the rename form is control-center-only — the
      // customer surface never renders a rename affordance.
      const renameForm = document.createElement('form')
      renameForm.dataset.employeeRename = 'true'
      const renameInput = document.createElement('input')
      renameInput.name = 'name'
      renameInput.setAttribute('aria-label', `Rename ${employee.name}`)
      renameInput.value = employee.name
      renameInput.autocomplete = 'off'
      const renameSubmit = document.createElement('button')
      renameSubmit.type = 'submit'
      renameSubmit.textContent = 'Rename'
      renameForm.append(renameInput, renameSubmit)
      item.append(renameForm)

      list.append(item)
    }
    root.append(list)

    if (view.employees.length === 0) {
      const empty = document.createElement('p')
      empty.dataset.employeeState = 'empty'
      empty.textContent = 'No employees yet.'
      root.append(empty)
    }

    // Direct listeners on every fresh button (see runAction note).
    for (const button of root.querySelectorAll('button[data-action]')) bindAction(/** @type {HTMLElement} */ (button))
  }

  /** @param {SubmitEvent} event */
  async function onSubmit(event) {
    const target = /** @type {Element | null} */ (event.target)
    const form = target && typeof target.closest === 'function'
      ? /** @type {HTMLElement | null} */ (target.closest('form[data-employee-create], form[data-employee-rename]'))
      : null
    if (!form) return
    event.preventDefault()
    const name = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="name"]')))?.value.trim() ?? ''
    if (!name) return
    if (form.dataset.employeeRename === 'true') {
      const row = /** @type {HTMLElement | null} */ (form.closest('li[data-employee-id]'))
      const employeeId = row?.dataset.employeeId ?? ''
      if (!employeeId) return
      await controller.renameEmployee(employeeId, name)
      return
    }
    await controller.createEmployee(name)
  }

  /**
   * Run one row action. Every interactive button in the employee page is wired
   * DIRECTLY (per-element listener) instead of relying on root-level event
   * delegation, so a click on a freshly rendered button can never be lost to a
   * delegation miss (packaged-app finding: issue clicks produced no RPC and no
   * error). The employee id falls back to the enclosing row so a missing
   * data attribute can never silently swallow the action.
   * @param {HTMLElement} button
   */
  async function runAction(button) {
    const action = button.dataset.action
    if (action === 'refresh') {
      await controller.listEmployees()
      return
    }
    const row = /** @type {HTMLElement | null} */ (button.closest('li[data-employee-id]'))
    const employeeId = button.dataset.employeeId ?? row?.dataset.employeeId ?? ''
    if (!employeeId) return
    if (action === 'issue') {
      await controller.issueConnectionCode(employeeId)
    } else if (action === 'revoke') {
      await controller.revokeConnectionCode(employeeId)
    } else if (action === 'stop') {
      await controller.stopEmployee(employeeId)
    } else if (action === 'copy') {
      const code = button.dataset.codeValue
      if (!code) return
      let copied = false
      if (typeof navigator !== 'undefined' && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(code)
        copied = true
      } else {
        // Fallback for embedded contexts without the async Clipboard API:
        // select the readonly code field (Ctrl+C) and try the legacy copy path.
        const input = /** @type {HTMLInputElement | null} */ (root.querySelector('input[data-code-value]'))
        if (input && typeof input.select === 'function') {
          input.select()
          try {
            copied = typeof document !== 'undefined' && document.execCommand('copy')
          } catch {
            copied = false
          }
        }
      }
      button.dataset.copied = copied ? 'true' : 'false'
    }
  }

  /** @param {HTMLElement} button */
  function bindAction(button) {
    button.addEventListener('click', () => void runAction(button))
  }

  root.addEventListener('submit', onSubmit)
  const unsubscribe = controller.subscribe(render)
  render()

  return {
    dispose() {
      root.removeEventListener('submit', onSubmit)
      unsubscribe()
    }
  }
}
