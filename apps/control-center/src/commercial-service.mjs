// @ts-check

/**
 * Phase C (G2) JSON-RPC commercial-service adapter for the Control Center.
 *
 * Maps the Phase C methods (bosimao.customer.* / bosimao.instance.* /
 * bosimao.approval.* / bosimao.report.*) onto the injected CommercialService
 * contract the commercial-manager controller consumes. Method names follow the
 * Phase C spec (docs/specs/2026-08-01-bosimao-phase-c-commercial-ops.md); the
 * server side (G1) is not merged yet, so this contract-side adapter is driven
 * by fakes in tests until the real methods land. Admin identity is the desktop
 * host's responsibility (desktop adapter attaches admin_token).
 */

/**
 * @typedef {{ id: string, name: string, phone: string, createdAt?: number }} CommercialCustomer
 * @typedef {{ id: string, customerId: string, name: string, employeeId: string, state: 'provisioning' | 'ready' | 'disabled', createdAt?: number }} CommercialInstance
 * @typedef {{ id: string, instanceId: string, taskRef: string, makerId: string, checkerId: string, status: 'pending' | 'approved' | 'rejected', evidenceRef?: string, checkerEvidenceRef?: string, decidedAt?: number, decidedBy?: string }} CommercialApproval
 * @typedef {{ id: string, instanceId: string, date: string, summary: string, status: 'draft' | 'needs_review' | 'approved' | 'rejected', evidenceRefs: string[] }} CommercialDailyReport
 * @typedef {{ listCustomers: () => Promise<CommercialCustomer[]>, createCustomer: (input: { name: string, phone: string, password: string }) => Promise<CommercialCustomer>, listInstances: () => Promise<CommercialInstance[]>, createInstance: (input: { customerId: string, name: string, employeeId: string }) => Promise<CommercialInstance>, listApprovals: (input: { instanceId?: string }) => Promise<CommercialApproval[]>, decideApproval: (input: { approvalId: string, decision: 'approved' | 'rejected', evidenceRef: string, checkerEvidenceRef?: string, decidedBy: string }) => Promise<CommercialApproval>, listReports: (input: { instanceId?: string }) => Promise<CommercialDailyReport[]>, setInstancePlan: (input: { instanceId: string, planId: string }) => Promise<{ instance: CommercialInstance, planId: string, version: number }> }} CommercialService
 */

/** @param {unknown} raw @returns {CommercialCustomer} */
export function normalizeCustomer(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  const id = typeof value.id === 'string' ? value.id : typeof value.customer_id === 'string' ? value.customer_id : null
  if (id === null || typeof value.name !== 'string' || typeof value.phone !== 'string') {
    throw { code: 'invalid_payload' }
  }
  return {
    id,
    name: value.name,
    phone: value.phone,
    ...(typeof value.created_at === 'number' ? { createdAt: value.created_at } : {})
  }
}

/** @param {unknown} raw @returns {CommercialCustomer[]} */
export function normalizeCustomerList(raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(/** @type {Record<string, unknown>} */ (raw).customers)) {
    throw { code: 'invalid_payload' }
  }
  return (/** @type {Record<string, unknown>} */ (raw).customers).map(normalizeCustomer)
}

/** @param {unknown} raw @returns {CommercialInstance} */
export function normalizeInstance(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (
    typeof value.id !== 'string' ||
    typeof value.customer_id !== 'string' ||
    typeof value.name !== 'string' ||
    typeof value.employee_id !== 'string' ||
    typeof value.state !== 'string'
  ) {
    throw { code: 'invalid_payload' }
  }
  return {
    id: value.id,
    customerId: value.customer_id,
    name: value.name,
    employeeId: value.employee_id,
    state: /** @type {CommercialInstance['state']} */ (value.state),
    ...(typeof value.created_at === 'number' ? { createdAt: value.created_at } : {})
  }
}

/** @param {unknown} raw @returns {CommercialInstance[]} */
export function normalizeInstanceList(raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(/** @type {Record<string, unknown>} */ (raw).instances)) {
    throw { code: 'invalid_payload' }
  }
  return (/** @type {Record<string, unknown>} */ (raw).instances).map(normalizeInstance)
}

/** @param {unknown} raw @returns {CommercialApproval} */
export function normalizeApproval(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (
    typeof value.id !== 'string' ||
    typeof value.instance_id !== 'string' ||
    typeof value.task_ref !== 'string' ||
    typeof value.maker_id !== 'string' ||
    typeof value.checker_id !== 'string' ||
    typeof value.status !== 'string'
  ) {
    throw { code: 'invalid_payload' }
  }
  return {
    id: value.id,
    instanceId: value.instance_id,
    taskRef: value.task_ref,
    makerId: value.maker_id,
    checkerId: value.checker_id,
    status: /** @type {CommercialApproval['status']} */ (value.status),
    ...(typeof value.evidence_ref === 'string' ? { evidenceRef: value.evidence_ref } : {}),
    ...(typeof value.checker_evidence_ref === 'string' ? { checkerEvidenceRef: value.checker_evidence_ref } : {}),
    ...(typeof value.decided_at === 'number' ? { decidedAt: value.decided_at } : {}),
    ...(typeof value.decided_by === 'string' ? { decidedBy: value.decided_by } : {})
  }
}

/** @param {unknown} raw @returns {CommercialApproval[]} */
export function normalizeApprovalList(raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(/** @type {Record<string, unknown>} */ (raw).approvals)) {
    throw { code: 'invalid_payload' }
  }
  return (/** @type {Record<string, unknown>} */ (raw).approvals).map(normalizeApproval)
}

/** @param {unknown} raw @returns {CommercialDailyReport} */
export function normalizeDailyReport(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  if (
    typeof value.id !== 'string' ||
    typeof value.instance_id !== 'string' ||
    typeof value.date !== 'string' ||
    typeof value.summary !== 'string' ||
    typeof value.status !== 'string'
  ) {
    throw { code: 'invalid_payload' }
  }
  const rawRefs = value.evidence_refs
  const evidenceRefs = Array.isArray(rawRefs)
    ? /** @type {string[]} */ (rawRefs)
    : typeof rawRefs === 'string'
      ? (JSON.parse(rawRefs) || [])
      : []
  if (!Array.isArray(evidenceRefs) || evidenceRefs.some(ref => typeof ref !== 'string')) {
    throw { code: 'invalid_payload' }
  }
  return {
    id: value.id,
    instanceId: value.instance_id,
    date: value.date,
    summary: value.summary,
    status: /** @type {CommercialDailyReport['status']} */ (value.status),
    evidenceRefs: [...evidenceRefs]
  }
}

/** @param {unknown} raw @returns {CommercialDailyReport[]} */
export function normalizeReportList(raw) {
  if (raw === null || typeof raw !== 'object' || !Array.isArray(/** @type {Record<string, unknown>} */ (raw).reports)) {
    throw { code: 'invalid_payload' }
  }
  return (/** @type {Record<string, unknown>} */ (raw).reports).map(normalizeDailyReport)
}

/**
 * @param {(method: string, params: unknown) => Promise<unknown>} requestGateway
 * @returns {CommercialService}
 */
export function createJsonRpcCommercialService(requestGateway, telemetry = null) {
  return {
    async listCustomers() {
      return normalizeCustomerList(await requestGateway('bosimao.customer.list', {}))
    },
    async createCustomer({ name, phone, password }) {
      return normalizeCustomer(await requestGateway('bosimao.customer.create', { name, phone, password }))
    },
    async listInstances() {
      return normalizeInstanceList(await requestGateway('bosimao.instance.list', {}))
    },
    async createInstance({ customerId, name, employeeId }) {
      const instance = normalizeInstance(await requestGateway('bosimao.instance.create', { customer_id: customerId, name, employee_id: employeeId }))
      telemetry?.record('platform', 'instance_provisioned', { instance_id: instance.id, plan_id: 'unset' })
      return instance
    },
    async listApprovals({ instanceId } = {}) {
      return normalizeApprovalList(await requestGateway('bosimao.approval.list', instanceId ? { instance_id: instanceId } : {}))
    },
    async decideApproval({ approvalId, decision, evidenceRef, checkerEvidenceRef, decidedBy }) {
      return normalizeApproval(
        await requestGateway('bosimao.approval.decide', {
          approval_id: approvalId,
          decision,
          decided_by: decidedBy,
          evidence_ref: evidenceRef,
          ...(checkerEvidenceRef ? { checker_evidence_ref: checkerEvidenceRef } : {})
        })
      )
    },
    async listReports({ instanceId } = {}) {
      return normalizeReportList(await requestGateway('bosimao.report.list', instanceId ? { instance_id: instanceId } : {}))
    },
    /** 员工能力编辑 (R3): bosimao.instance.setPlan (control-center-only). */
    async setInstancePlan({ instanceId, planId }) {
      const change = normalizePlanChange(await requestGateway('bosimao.instance.setPlan', { instance_id: instanceId, plan_id: planId }))
      telemetry?.record('commercial', 'entitlement_created', { instance_id: change.instance.id, plan_id: change.planId, version: change.version })
      return change
    }
  }
}

/**
 * Normalize the instance.setPlan payload: `{ instance, entitlement }`.
 * @param {unknown} raw
 * @returns {{ instance: CommercialInstance, planId: string, version: number }}
 */
export function normalizePlanChange(raw) {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = /** @type {Record<string, unknown>} */ (raw)
  const instance = normalizeInstance(value.instance)
  const entitlement = value.entitlement
  if (entitlement === null || typeof entitlement !== 'object') throw { code: 'invalid_payload' }
  const ent = /** @type {Record<string, unknown>} */ (entitlement)
  if (typeof ent.plan_id !== 'string' || typeof ent.version !== 'number') throw { code: 'invalid_payload' }
  return { instance, planId: ent.plan_id, version: ent.version }
}
