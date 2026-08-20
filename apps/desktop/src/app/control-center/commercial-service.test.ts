import { describe, expect, it, vi } from 'vitest'

import { AdminUnauthorizedError } from './employee-service'
import { BackendPendingError, createDesktopCommercialService } from './commercial-service'

describe('desktop commercial-service adapter (G2, Phase C contract)', () => {
  it('drives the Phase C methods with the admin token attached', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.customer.list') {
        return { customers: [{ id: 'c1', name: 'Acme', phone: '138', created_at: 1 }] }
      }
      if (method === 'bosimao.customer.create') {
        return { id: 'c2', name: params.name, phone: params.phone, created_at: 2 }
      }
      if (method === 'bosimao.instance.list') return { instances: [] }
      if (method === 'bosimao.instance.create') {
        return { id: 'i1', customer_id: params.customer_id, name: params.name, employee_id: params.employee_id, state: 'provisioning', created_at: 3 }
      }
      if (method === 'bosimao.approval.list') {
        return { approvals: [{ id: 'a1', instance_id: 'i1', task_ref: 't1', maker_id: 'm', checker_id: 'c', status: 'pending', evidence_ref: 'art-1' }] }
      }
      if (method === 'bosimao.approval.decide') {
        return { id: 'a1', instance_id: 'i1', task_ref: 't1', maker_id: 'm', checker_id: 'c', status: params.decision, evidence_ref: 'art-1', checker_evidence_ref: 'art-2', decided_by: 'c' }
      }
      return { reports: [] }
    }
    const service = createDesktopCommercialService(requestGateway, () => 'admin-token')

    expect(await service.listCustomers()).toEqual([{ id: 'c1', name: 'Acme', phone: '138', createdAt: 1 }])
    expect(await service.createCustomer({ name: 'Beta', phone: '139', password: 'pw' })).toEqual({ id: 'c2', name: 'Beta', phone: '139', createdAt: 2 })
    expect(await service.listInstances()).toEqual([])
    expect(await service.createInstance({ customerId: 'c1', name: 'Prod', employeeId: 'e1' })).toMatchObject({ id: 'i1', employeeId: 'e1', state: 'provisioning' })
    expect(await service.listApprovals({ instanceId: 'i1' })).toMatchObject([{ id: 'a1', evidenceRef: 'art-1' }])
    const decided = await service.decideApproval({ approvalId: 'a1', decision: 'approved', evidenceRef: 'art-1', checkerEvidenceRef: 'art-2', decidedBy: 'c' })
    expect(decided).toMatchObject({ id: 'a1', status: 'approved', checkerEvidenceRef: 'art-2', decidedBy: 'c' })
    expect(await service.listReports()).toEqual([])

    expect(calls.map(call => call.params.admin_token).every(token => token === 'admin-token')).toBe(true)
    expect(calls.map(call => call.method)).toEqual([
      'bosimao.customer.list',
      'bosimao.customer.create',
      'bosimao.instance.list',
      'bosimao.instance.create',
      'bosimao.approval.list',
      'bosimao.approval.decide',
      'bosimao.report.list'
    ])
    expect(calls[4].params).toEqual({ instance_id: 'i1', admin_token: 'admin-token' })
    expect(calls[6].params).toEqual({ admin_token: 'admin-token' })
    expect(calls[5].params).toEqual({ approval_id: 'a1', decision: 'approved', decided_by: 'c', evidence_ref: 'art-1', checker_evidence_ref: 'art-2', admin_token: 'admin-token' })
  })

  it('maps -32003 admin denial to AdminUnauthorizedError without success', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw new Error('management methods require admin identity')
    }
    const service = createDesktopCommercialService(requestGateway, () => null)

    await expect(service.listCustomers()).rejects.toBeInstanceOf(AdminUnauthorizedError)
    await expect(service.listInstances()).rejects.toMatchObject({ kind: 'unauthorized', code: -32003 })
  })

  it('maps backend_pending to a typed pending error, not fabricated rows', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw { code: 'backend_pending', message: 'daily report aggregation pending' }
    }
    const service = createDesktopCommercialService(requestGateway, () => 't')

    await expect(service.listReports()).rejects.toBeInstanceOf(BackendPendingError)
    await expect(service.listApprovals()).rejects.toMatchObject({ kind: 'backend_pending' })
  })

  it('parses evidence_refs as array or JSON string from report.list', async () => {
    const requestGateway = async (): Promise<unknown> => ({
      reports: [{ id: 'r1', instance_id: 'i1', date: '2026-08-01', summary: 'x', status: 'needs_review', evidence_refs: '["art-1"]' }]
    })
    const service = createDesktopCommercialService(requestGateway, () => 't')

    expect(await service.listReports()).toEqual([
      { id: 'r1', instanceId: 'i1', date: '2026-08-01', summary: 'x', status: 'needs_review', evidenceRefs: ['art-1'] }
    ])
  })
})
describe('desktop commercial-service setInstancePlan (员工能力编辑, R3)', () => {
  it('calls bosimao.instance.setPlan with the admin token and normalizes the payload', async () => {
    const calls: Array<{ method: string; params: Record<string, unknown> }> = []
    const requestGateway = async (method: string, params: Record<string, unknown>): Promise<unknown> => {
      calls.push({ method, params })
      if (method === 'bosimao.instance.setPlan') {
        return {
          instance: { id: 'i1', customer_id: 'c1', name: 'Prod', employee_id: 'e1', state: 'ready', created_at: 3 },
          entitlement: { entitlement_id: 'ent-9', instance_id: 'i1', plan_id: params.plan_id, version: 2, issued_at: 5, expires_at: null, status: 'active' }
        }
      }
      return {}
    }
    const service = createDesktopCommercialService(requestGateway, () => 'admin-token')

    const changed = await service.setInstancePlan({ instanceId: 'i1', planId: 'plan-pro' })
    expect(changed).toEqual({ instance: { id: 'i1', customerId: 'c1', name: 'Prod', employeeId: 'e1', state: 'ready', createdAt: 3 }, planId: 'plan-pro', version: 2 })
    expect(calls[0].method).toBe('bosimao.instance.setPlan')
    expect(calls[0].params).toEqual({ instance_id: 'i1', plan_id: 'plan-pro', admin_token: 'admin-token' })
  })

  it('maps -32003 on setPlan to the unauthorized error (fail-closed)', async () => {
    const requestGateway = async (): Promise<unknown> => {
      throw new Error('management methods require admin identity')
    }
    const service = createDesktopCommercialService(requestGateway, () => null)

    await expect(service.setInstancePlan({ instanceId: 'i1', planId: 'plan-x' })).rejects.toBeInstanceOf(AdminUnauthorizedError)
  })
})
