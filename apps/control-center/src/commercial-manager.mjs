// @ts-check

/**
 * Phase C (G2) commercial manager: customers / instances / approvals /
 * reports. The service is injected (contract side); failures are recorded on
 * the view model so the UI shows an honest error (unauthorized /
 * backend_pending / service) instead of fabricating success. F8 (maker !=
 * checker) is surfaced as a UI hint on approvals where maker_id ===
 * checker_id.
 */

/** @typedef {'unauthorized' | 'backend_pending' | 'service'} CommercialErrorKind */
/** @typedef {{ kind: CommercialErrorKind, message: string }} CommercialManagerError */

/**
 * @param {unknown} error
 * @returns {CommercialManagerError}
 */
function toCommercialError(error) {
  const value = /** @type {{ kind?: unknown, message?: unknown } | null | undefined} */ (error)
  const kind = value?.kind === 'unauthorized' || value?.kind === 'backend_pending' ? value.kind : 'service'
  const message = value && typeof value.message === 'string' && value.message.trim().length > 0
    ? value.message
    : 'Commercial service failed.'
  return { kind, message }
}

/**
 * @param {{ service: import('./commercial-service.mjs').CommercialService, now?: () => Date }} options
 */
export function createCommercialController({ service, now = () => new Date() }) {
  /** @type {import('./commercial-service.mjs').CommercialCustomer[]} */
  let customers = []
  /** @type {import('./commercial-service.mjs').CommercialInstance[]} */
  let instances = []
  /** @type {import('./commercial-service.mjs').CommercialApproval[]} */
  let approvals = []
  /** @type {import('./commercial-service.mjs').CommercialDailyReport[]} */
  let reports = []
  /** @type {Map<string, { planId: string, version: number }>} */
  const plans = new Map()
  /** @type {CommercialManagerError | null} */
  let lastError = null
  /** @type {Set<(view: ReturnType<typeof buildCommercialViewModel>) => void>} */
  const listeners = new Set()

  const viewModel = () => buildCommercialViewModel({ customers, instances, approvals, reports, plans, lastError }, now().toISOString())

  function emit() {
    const next = viewModel()
    for (const listener of [...listeners]) listener(next)
  }

/** @param {unknown} error */
  function fail(error) {
    lastError = toCommercialError(error)
    emit()
  }

  function commit() {
    lastError = null
    emit()
  }

  return {
    /** @param {(view: ReturnType<typeof buildCommercialViewModel>) => void} listener */
    subscribe(listener) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    viewModel,
    async listCustomers() {
      try {
        customers = await service.listCustomers()
        commit()
        return customers
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** @param {{ name: string, phone: string, password: string }} input */
    async createCustomer(input) {
      try {
        const created = await service.createCustomer(input)
        customers = [...customers, created]
        commit()
        return created
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    async listInstances() {
      try {
        instances = await service.listInstances()
        commit()
        return instances
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** @param {{ customerId: string, name: string, employeeId: string }} input */
    async createInstance(input) {
      try {
        const created = await service.createInstance(input)
        instances = [...instances, created]
        commit()
        return created
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** @param {{ instanceId?: string }} [input] */
    async listApprovals(input = {}) {
      try {
        approvals = await service.listApprovals(input)
        commit()
        return approvals
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** @param {{ approvalId: string, decision: 'approved' | 'rejected', evidenceRef: string, checkerEvidenceRef?: string, decidedBy?: string }} input */
    async decideApproval(input) {
      try {
        const approval = approvals.find(candidate => candidate.id === input.approvalId)
        // O1: decide must be executed by the checker (decided_by == checker_id);
        // the operator acts on the approval's checker identity.
        const decidedBy = input.decidedBy ?? approval?.checkerId ?? ''
        await service.decideApproval({ ...input, decidedBy })
        approvals = approvals.map(candidate =>
          candidate.id === input.approvalId
            ? {
                ...candidate,
                status: input.decision,
                decidedBy,
                ...(input.checkerEvidenceRef ? { checkerEvidenceRef: input.checkerEvidenceRef } : {})
              }
            : candidate
        )
        commit()
        return true
      } catch (error) {
        fail(error)
        return false
      }
    },
    /** @param {{ instanceId?: string }} [input] */
    async listReports(input = {}) {
      try {
        reports = await service.listReports(input)
        commit()
        return reports
      } catch (error) {
        fail(error)
        return undefined
      }
    },
    /** 员工能力编辑 (R3, control-center-only): replace the instance plan. */
    /** @param {{ instanceId: string, planId: string }} input */
    async setInstancePlan(input) {
      try {
        const changed = await service.setInstancePlan(input)
        plans.set(input.instanceId, { planId: changed.planId, version: changed.version })
        instances = instances.map(instance => (instance.id === input.instanceId ? changed.instance : instance))
        commit()
        return changed
      } catch (error) {
        fail(error)
        return undefined
      }
    }
  }
}

/**
 * @param {{ customers: import('./commercial-service.mjs').CommercialCustomer[], instances: import('./commercial-service.mjs').CommercialInstance[], approvals: import('./commercial-service.mjs').CommercialApproval[], reports: import('./commercial-service.mjs').CommercialDailyReport[], plans: Map<string, { planId: string, version: number }>, lastError: CommercialManagerError | null }} state
 * @param {string} nowIso
 */
export function buildCommercialViewModel(state, nowIso) {
  return {
    error: state.lastError,
    customers: state.customers.map(customer => ({ ...customer })),
    instances: state.instances.map(instance => ({ ...instance, plan: state.plans.get(instance.id) ?? null })),
    approvals: state.approvals.map(approval => ({
      ...approval,
      // F8 defensive UI hint: a maker that is also the checker must never slip
      // through silently; the server enforces it, the UI surfaces it.
      makerIsChecker: approval.makerId === approval.checkerId
    })),
    reports: state.reports.map(report => ({ ...report, evidenceRefs: [...report.evidenceRefs] }))
  }
}

/**
 * @param {Document} document
 * @param {'customers' | 'instances' | 'approvals' | 'reports'} surface
 * @param {ReturnType<typeof createCommercialController>} controller
 */
export function mountCommercialSurface(document, surface, controller) {
  const rootElement = document.getElementById('control-center-root')
  if (!rootElement) return { dispose: () => {} }
  /** @type {HTMLElement} */
  const root = rootElement

  root.dataset.surface = `control-center-${surface}`
  root.dataset.viewState = 'list'

  function render() {
    const view = controller.viewModel()
    root.replaceChildren()

    const heading = document.createElement('h1')
    heading.textContent = surface === 'customers'
      ? 'Customers'
      : surface === 'instances'
        ? 'Instances'
        : surface === 'approvals'
          ? 'Approvals'
          : 'Daily reports'
    root.append(heading)

    if (view.error) {
      const banner = document.createElement('p')
      banner.setAttribute('role', 'alert')
      banner.dataset.commercialError = view.error.message
      banner.dataset.errorKind = view.error.kind
      banner.textContent = view.error.message
      root.append(banner)
    }

    if (surface === 'customers') {
      const form = document.createElement('form')
      form.dataset.customerCreate = 'true'
      const name = document.createElement('input')
      name.name = 'name'
      name.setAttribute('aria-label', 'Customer name')
      const phone = document.createElement('input')
      phone.name = 'phone'
      phone.setAttribute('aria-label', 'Customer phone')
      const password = document.createElement('input')
      password.name = 'password'
      password.type = 'password'
      password.setAttribute('aria-label', 'Customer password')
      const submit = document.createElement('button')
      submit.type = 'submit'
      submit.textContent = 'Create customer'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.dataset.action = 'refresh-customers'
      refresh.textContent = 'Refresh'
      form.append(name, phone, password, submit, refresh)
      root.append(form)

      const list = document.createElement('ul')
      for (const customer of view.customers) {
        const item = document.createElement('li')
        item.dataset.customerId = customer.id
        const nameEl = document.createElement('strong')
        nameEl.textContent = customer.name
        const phoneEl = document.createElement('span')
        phoneEl.dataset.customerPhone = customer.phone
        phoneEl.textContent = `(${customer.phone})`
        item.append(nameEl, ' ', phoneEl)
        list.append(item)
      }
      root.append(list)
    } else if (surface === 'instances') {
      const form = document.createElement('form')
      form.dataset.instanceCreate = 'true'
      const customerId = document.createElement('input')
      customerId.name = 'customer_id'
      customerId.setAttribute('aria-label', 'Customer id')
      const name = document.createElement('input')
      name.name = 'name'
      name.setAttribute('aria-label', 'Instance name')
      const employeeId = document.createElement('input')
      employeeId.name = 'employee_id'
      employeeId.setAttribute('aria-label', 'Employee id')
      const submit = document.createElement('button')
      submit.type = 'submit'
      submit.textContent = 'Create instance'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.dataset.action = 'refresh-instances'
      refresh.textContent = 'Refresh'
      form.append(customerId, name, employeeId, submit, refresh)
      root.append(form)

      const list = document.createElement('ul')
      for (const instance of view.instances) {
        const item = document.createElement('li')
        item.dataset.instanceId = instance.id
        const nameEl = document.createElement('strong')
        nameEl.textContent = instance.name
        const meta = document.createElement('span')
        meta.dataset.instanceMeta = `${instance.customerId}|${instance.employeeId}|${instance.state}`
        meta.textContent = `(customer ${instance.customerId}, employee ${instance.employeeId}, ${instance.state})`
        item.append(nameEl, ' ', meta)

        if (instance.plan) {
          const plan = document.createElement('span')
          plan.dataset.instancePlan = `${instance.plan.planId}|v${instance.plan.version}`
          plan.textContent = `plan ${instance.plan.planId} (v${instance.plan.version})`
          item.append(' ', plan)
        }

        // 员工能力编辑 (R3): plan replacement is control-center-only.
        const planForm = document.createElement('form')
        planForm.dataset.instancePlan = 'true'
        const planInput = document.createElement('input')
        planInput.name = 'plan_id'
        planInput.setAttribute('aria-label', 'Plan id for this employee instance')
        planInput.placeholder = 'plan id (e.g. plan-pro)'
        planInput.autocomplete = 'off'
        const planSubmit = document.createElement('button')
        planSubmit.type = 'submit'
        planSubmit.textContent = 'Set plan'
        planForm.append(planInput, planSubmit)
        item.append(planForm)

        list.append(item)
      }
      root.append(list)
    } else if (surface === 'approvals') {
      const filter = document.createElement('input')
      filter.dataset.instanceFilter = 'approvals'
      filter.placeholder = 'instance id (filter)'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.dataset.action = 'refresh-approvals'
      refresh.textContent = 'Refresh'
      root.append(filter, refresh)

      const list = document.createElement('ul')
      for (const approval of view.approvals) {
        const item = document.createElement('li')
        item.dataset.approvalId = approval.id
        const task = document.createElement('strong')
        task.textContent = approval.taskRef
        const maker = document.createElement('span')
        maker.dataset.approvalMaker = approval.makerId
        maker.textContent = `maker ${approval.makerId}`
        const checker = document.createElement('span')
        checker.dataset.approvalChecker = approval.checkerId
        checker.textContent = `checker ${approval.checkerId}`
        const status = document.createElement('span')
        status.dataset.approvalStatus = approval.status
        status.textContent = `(${approval.status})`
        item.append(task, ' ', maker, ' ', checker, ' ', status)
        if (approval.makerIsChecker) {
          const warn = document.createElement('span')
          warn.dataset.approvalMakerIsChecker = 'true'
          warn.textContent = '(maker == checker!)'
          item.append(' ', warn)
        }
        if (approval.evidenceRef) {
          const evidence = document.createElement('span')
          evidence.dataset.approvalEvidence = approval.evidenceRef
          evidence.textContent = `evidence ${approval.evidenceRef}`
          item.append(' ', evidence)
        }
        if (approval.checkerEvidenceRef) {
          const checkerEvidence = document.createElement('span')
          checkerEvidence.dataset.approvalCheckerEvidence = approval.checkerEvidenceRef
          checkerEvidence.textContent = `checker evidence ${approval.checkerEvidenceRef}`
          item.append(' ', checkerEvidence)
        }
        if (approval.decidedBy) {
          const decided = document.createElement('span')
          decided.dataset.approvalDecidedBy = approval.decidedBy
          decided.textContent = `decided by ${approval.decidedBy}`
          item.append(' ', decided)
        }
        if (approval.status === 'pending') {
          const evidenceInput = document.createElement('input')
          evidenceInput.name = 'evidence_ref'
          evidenceInput.dataset.approvalEvidenceInput = approval.id
          evidenceInput.placeholder = 'evidence artifact id'
          const checkerEvidenceInput = document.createElement('input')
          checkerEvidenceInput.name = 'checker_evidence_ref'
          checkerEvidenceInput.dataset.approvalCheckerEvidenceInput = approval.id
          checkerEvidenceInput.placeholder = 'checker evidence artifact id'
          const approve = document.createElement('button')
          approve.type = 'button'
          approve.dataset.action = 'decide-approve'
          approve.dataset.approvalId = approval.id
          approve.textContent = 'Approve'
          const reject = document.createElement('button')
          reject.type = 'button'
          reject.dataset.action = 'decide-reject'
          reject.dataset.approvalId = approval.id
          reject.textContent = 'Reject'
          item.append(' ', evidenceInput, ' ', checkerEvidenceInput, ' ', approve, ' ', reject)
        }
        list.append(item)
      }
      root.append(list)
    } else {
      const filter = document.createElement('input')
      filter.dataset.instanceFilter = 'reports'
      filter.placeholder = 'instance id (filter)'
      const refresh = document.createElement('button')
      refresh.type = 'button'
      refresh.dataset.action = 'refresh-reports'
      refresh.textContent = 'Refresh'
      root.append(filter, refresh)

      const list = document.createElement('ul')
      for (const report of view.reports) {
        const item = document.createElement('li')
        item.dataset.reportId = report.id
        const date = document.createElement('strong')
        date.textContent = report.date
        const status = document.createElement('span')
        status.dataset.reportStatus = report.status
        status.textContent = `(${report.status})`
        const summary = document.createElement('span')
        summary.textContent = ` ${report.summary}`
        const evidence = document.createElement('span')
        evidence.dataset.reportEvidenceCount = String(report.evidenceRefs.length)
        evidence.textContent = ` evidence ${report.evidenceRefs.length}`
        item.append(date, ' ', status, summary, evidence)
        list.append(item)
      }
      root.append(list)
    }

    if ((surface === 'customers' && view.customers.length === 0) ||
        (surface === 'instances' && view.instances.length === 0) ||
        (surface === 'approvals' && view.approvals.length === 0) ||
        (surface === 'reports' && view.reports.length === 0)) {
      const empty = document.createElement('p')
      empty.dataset.commercialEmpty = surface
      empty.textContent = 'Nothing to show yet.'
      root.append(empty)
    }
  }

  /** @param {SubmitEvent} event */
  async function onSubmit(event) {
    const target = /** @type {Element | null} */ (event.target)
    const form = target && typeof target.closest === 'function'
      ? /** @type {HTMLElement | null} */ (target.closest('form[data-customer-create], form[data-instance-create], form[data-instance-plan]'))
      : null
    if (!form) return
    event.preventDefault()
    if (form.dataset.customerCreate === 'true') {
      const name = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="name"]')))?.value.trim() ?? ''
      const phone = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="phone"]')))?.value.trim() ?? ''
      const password = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="password"]')))?.value ?? ''
      if (!name || !phone || !password) return
      await controller.createCustomer({ name, phone, password })
    } else if (form.dataset.instanceCreate === 'true') {
      const customerId = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="customer_id"]')))?.value.trim() ?? ''
      const name = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="name"]')))?.value.trim() ?? ''
      const employeeId = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="employee_id"]')))?.value.trim() ?? ''
      if (!customerId || !name || !employeeId) return
      await controller.createInstance({ customerId, name, employeeId })
    } else if (form.dataset.instancePlan === 'true') {
      const row = /** @type {HTMLElement | null} */ (form.closest('li[data-instance-id]'))
      const instanceId = row?.dataset.instanceId ?? ''
      const planId = (/** @type {HTMLInputElement | null} */ (form.querySelector('input[name="plan_id"]')))?.value.trim() ?? ''
      if (!instanceId || !planId) return
      await controller.setInstancePlan({ instanceId, planId })
    }
  }

  /** @param {MouseEvent} event */
  async function onClick(event) {
    const target = /** @type {Element | null} */ (event.target)
    const button = target && typeof target.closest === 'function'
      ? /** @type {HTMLElement | null} */ (target.closest('button[data-action]'))
      : null
    if (!button) return
    const action = button.dataset.action
    if (action === 'refresh-customers') return void (await controller.listCustomers())
    if (action === 'refresh-instances') return void (await controller.listInstances())
    if (action === 'refresh-approvals') {
      const filter = root.querySelector('input[data-instance-filter="approvals"]')
      const instanceId = filter && /** @type {HTMLInputElement} */ (filter).value.trim()
      return void (await controller.listApprovals(instanceId ? { instanceId } : {}))
    }
    if (action === 'refresh-reports') {
      const filter = root.querySelector('input[data-instance-filter="reports"]')
      const instanceId = filter && /** @type {HTMLInputElement} */ (filter).value.trim()
      return void (await controller.listReports(instanceId ? { instanceId } : {}))
    }
    if (action === 'decide-approve' || action === 'decide-reject') {
      const approvalId = button.dataset.approvalId
      if (!approvalId) return
      const input = root.querySelector(`input[data-approval-evidence-input="${approvalId}"]`)
      const checkerInput = root.querySelector(`input[data-approval-checker-evidence-input="${approvalId}"]`)
      const evidenceRef = input && /** @type {HTMLInputElement} */ (input).value.trim()
      const checkerEvidenceRef = checkerInput && /** @type {HTMLInputElement} */ (checkerInput).value.trim()
      if (!evidenceRef) return
      await controller.decideApproval({
        approvalId,
        decision: action === 'decide-approve' ? 'approved' : 'rejected',
        evidenceRef,
        ...(checkerEvidenceRef ? { checkerEvidenceRef } : {})
      })
    }
  }

  root.addEventListener('submit', onSubmit)
  root.addEventListener('click', onClick)
  const unsubscribe = controller.subscribe(render)
  render()

  return {
    dispose() {
      root.removeEventListener('submit', onSubmit)
      root.removeEventListener('click', onClick)
      unsubscribe()
    }
  }
}
