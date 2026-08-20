import type { GatewayRequest } from '@/app/connect/connect-gate'

import { AdminUnauthorizedError, isAdminUnauthorizedError, resolveAdminToken, type AdminTokenProvider } from './employee-service'

/**
 * Phase C (G2) desktop JSON-RPC commercial-service adapter.
 *
 * Normalizes the Phase C methods (bosimao.customer.* / bosimao.instance.* /
 * bosimao.approval.* / bosimao.report.*) onto the injected CommercialService
 * contract. Every management call carries the admin token (same B2b provider);
 * server admin-gate rejections map to AdminUnauthorizedError and pending
 * backends map to a typed backend_pending error — never fabricated success.
 */
export interface DesktopCustomer {
  id: string
  name: string
  phone: string
  createdAt?: number
}

export interface DesktopCommercialInstance {
  id: string
  customerId: string
  name: string
  employeeId: string
  state: string
  createdAt?: number
}

export interface DesktopApproval {
  id: string
  instanceId: string
  taskRef: string
  makerId: string
  checkerId: string
  status: string
  evidenceRef?: string
  checkerEvidenceRef?: string
  decidedBy?: string
}

export interface DesktopDailyReport {
  id: string
  instanceId: string
  date: string
  summary: string
  status: string
  evidenceRefs: string[]
}

export interface DesktopCommercialService {
  listCustomers: () => Promise<DesktopCustomer[]>
  createCustomer: (input: { name: string; phone: string; password: string }) => Promise<DesktopCustomer>
  listInstances: () => Promise<DesktopCommercialInstance[]>
  createInstance: (input: { customerId: string; name: string; employeeId: string }) => Promise<DesktopCommercialInstance>
  listApprovals: (input?: { instanceId?: string }) => Promise<DesktopApproval[]>
  decideApproval: (input: { approvalId: string; decision: 'approved' | 'rejected'; evidenceRef: string; checkerEvidenceRef?: string; decidedBy: string }) => Promise<DesktopApproval>
  listReports: (input?: { instanceId?: string }) => Promise<DesktopDailyReport[]>
  /** 员工能力编辑 (R3): replace the instance's plan (control-center-only). */
  setInstancePlan: (input: { instanceId: string; planId: string }) => Promise<{ instance: DesktopCommercialInstance; planId: string; version: number }>
}

/** Backend reports the data path is still pending (no fabricated rows). */
export class BackendPendingError extends Error {
  readonly kind = 'backend_pending' as const

  constructor(message = 'The commercial backend is still processing.') {
    super(message)
    this.name = 'BackendPendingError'
  }
}

function isBackendPendingError(error: unknown): boolean {
  const value = error as { code?: unknown; message?: unknown; name?: unknown } | null | undefined
  if (value?.code === 'backend_pending' || value?.code === 'BACKEND_PENDING' || value?.name === 'BackendPendingError') {
    return true
  }
  const message = typeof value?.message === 'string' ? value.message : ''
  return /backend_pending|still processing|pending/i.test(message)
}

function rethrowMapped(error: unknown): never {
  if (isAdminUnauthorizedError(error)) throw new AdminUnauthorizedError()
  if (isBackendPendingError(error)) throw new BackendPendingError()
  throw error
}

function normalizeCustomer(raw: unknown): DesktopCustomer {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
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

function normalizeCustomerList(raw: unknown): DesktopCustomer[] {
  if (raw === null || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).customers)) {
    throw { code: 'invalid_payload' }
  }
  return ((raw as Record<string, unknown>).customers as unknown[]).map(normalizeCustomer)
}

function normalizeInstance(raw: unknown): DesktopCommercialInstance {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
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
    state: value.state,
    ...(typeof value.created_at === 'number' ? { createdAt: value.created_at } : {})
  }
}

function normalizeInstanceList(raw: unknown): DesktopCommercialInstance[] {
  if (raw === null || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).instances)) {
    throw { code: 'invalid_payload' }
  }
  return ((raw as Record<string, unknown>).instances as unknown[]).map(normalizeInstance)
}

function normalizeApproval(raw: unknown): DesktopApproval {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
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
    status: value.status,
    ...(typeof value.evidence_ref === 'string' ? { evidenceRef: value.evidence_ref } : {}),
    ...(typeof value.checker_evidence_ref === 'string' ? { checkerEvidenceRef: value.checker_evidence_ref } : {}),
    ...(typeof value.decided_by === 'string' ? { decidedBy: value.decided_by } : {})
  }
}

function normalizeApprovalList(raw: unknown): DesktopApproval[] {
  if (raw === null || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).approvals)) {
    throw { code: 'invalid_payload' }
  }
  return ((raw as Record<string, unknown>).approvals as unknown[]).map(normalizeApproval)
}

function normalizeDailyReport(raw: unknown): DesktopDailyReport {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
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
    ? (rawRefs as string[])
    : typeof rawRefs === 'string'
      ? (JSON.parse(rawRefs) as string[])
      : []
  if (!Array.isArray(evidenceRefs) || evidenceRefs.some(ref => typeof ref !== 'string')) {
    throw { code: 'invalid_payload' }
  }
  return {
    id: value.id,
    instanceId: value.instance_id,
    date: value.date,
    summary: value.summary,
    status: value.status,
    evidenceRefs: [...evidenceRefs]
  }
}

function normalizeReportList(raw: unknown): DesktopDailyReport[] {
  if (raw === null || typeof raw !== 'object' || !Array.isArray((raw as Record<string, unknown>).reports)) {
    throw { code: 'invalid_payload' }
  }
  return ((raw as Record<string, unknown>).reports as unknown[]).map(normalizeDailyReport)
}

export function createDesktopCommercialService(
  requestGateway: GatewayRequest,
  adminTokenProvider: AdminTokenProvider = resolveAdminToken
): DesktopCommercialService {
  const adminParams = (): { admin_token?: string } => {
    const token = adminTokenProvider()
    return token ? { admin_token: token } : {}
  }

  return {
    async listCustomers() {
      try {
        return normalizeCustomerList(await requestGateway('bosimao.customer.list', { ...adminParams() }))
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async createCustomer({ name, phone, password }) {
      try {
        return normalizeCustomer(await requestGateway('bosimao.customer.create', { name, phone, password, ...adminParams() }))
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async listInstances() {
      try {
        return normalizeInstanceList(await requestGateway('bosimao.instance.list', { ...adminParams() }))
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async createInstance({ customerId, name, employeeId }) {
      try {
        return normalizeInstance(
          await requestGateway('bosimao.instance.create', { customer_id: customerId, name, employee_id: employeeId, ...adminParams() })
        )
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async listApprovals({ instanceId } = {}) {
      try {
        return normalizeApprovalList(
          await requestGateway('bosimao.approval.list', { ...(instanceId ? { instance_id: instanceId } : {}), ...adminParams() })
        )
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async decideApproval({ approvalId, decision, evidenceRef, checkerEvidenceRef, decidedBy }) {
      try {
        return normalizeApproval(
          await requestGateway('bosimao.approval.decide', {
            approval_id: approvalId,
            decision,
            decided_by: decidedBy,
            evidence_ref: evidenceRef,
            ...(checkerEvidenceRef ? { checker_evidence_ref: checkerEvidenceRef } : {}),
            ...adminParams()
          })
        )
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async listReports({ instanceId } = {}) {
      try {
        return normalizeReportList(
          await requestGateway('bosimao.report.list', { ...(instanceId ? { instance_id: instanceId } : {}), ...adminParams() })
        )
      } catch (error) {
        return rethrowMapped(error)
      }
    },
    async setInstancePlan({ instanceId, planId }) {
      try {
        const raw = await requestGateway('bosimao.instance.setPlan', {
          instance_id: instanceId,
          plan_id: planId,
          ...adminParams()
        })
        return normalizePlanChange(raw)
      } catch (error) {
        return rethrowMapped(error)
      }
    }
  }
}

function normalizePlanChange(raw: unknown): { instance: DesktopCommercialInstance; planId: string; version: number } {
  if (raw === null || typeof raw !== 'object') throw { code: 'invalid_payload' }
  const value = raw as Record<string, unknown>
  const instance = normalizeInstance(value.instance)
  const entitlement = value.entitlement
  if (entitlement === null || typeof entitlement !== 'object') throw { code: 'invalid_payload' }
  const ent = entitlement as Record<string, unknown>
  if (typeof ent.plan_id !== 'string' || typeof ent.version !== 'number') throw { code: 'invalid_payload' }
  return { instance, planId: ent.plan_id, version: ent.version }
}
