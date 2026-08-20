import { describe, expect, it } from 'vitest'
import { checkSessionUpdate } from './session-update'

describe('checkSessionUpdate', () => {
  it('maps update_required=true from the backend', async () => {
    const gateway = async () => ({
      valid: true,
      update_required: true,
      session_entitlement_version: 1,
      current_entitlement_version: 2,
      instance_id: 'inst_1',
    })
    const status = await checkSessionUpdate(gateway, 'tok')
    expect(status.valid).toBe(true)
    expect(status.update_required).toBe(true)
    expect(status.current_entitlement_version).toBe(2)
  })

  it('reports unavailable on gateway failure without throwing', async () => {
    const gateway = async () => {
      throw new Error('backend down')
    }
    const status = await checkSessionUpdate(gateway, 'tok')
    expect(status.valid).toBe(false)
    expect(status.reason).toBe('unavailable')
  })

  it('returns bad_payload for non-object responses', async () => {
    const gateway = async () => null
    const status = await checkSessionUpdate(gateway, 'tok')
    expect(status.valid).toBe(false)
    expect(status.reason).toBe('bad_payload')
  })

  it('treats an object without valid:true as bad payload', async () => {
    const gateway = async () => ({})
    const status = await checkSessionUpdate(gateway, 'tok')
    expect(status.valid).toBe(false)
    expect(status.reason).toBe('bad_payload')
  })
})