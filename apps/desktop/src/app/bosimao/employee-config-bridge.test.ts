import { beforeEach, describe, expect, it, vi } from 'vitest'

import { loadEmployeeModelConfig, saveEmployeeModelConfig } from './employee-config-bridge'

const bridge = { employeeConfig: vi.fn() }

describe('employee config bridge', () => {
  beforeEach(() => vi.clearAllMocks())

  it('loads the customer-safe server projection', async () => {
    bridge.employeeConfig.mockResolvedValueOnce({
      ok: true,
      config: {
        model: {
          provider: 'deepseek',
          model: 'deepseek-v4-flash',
          fallback: { mode: 'manual', models: [{ providerId: 'openai', modelId: 'gpt-x' }] },
          retry: 9,
        },
      },
    })

    await expect(loadEmployeeModelConfig(bridge, 'abc123')).resolves.toEqual({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      fallback: { mode: 'manual', models: [{ providerId: 'openai', modelId: 'gpt-x' }] },
    })
  })

  it('normalizes and deduplicates a manual fallback list on read while preserving first-seen order', async () => {
    bridge.employeeConfig.mockResolvedValueOnce({
      ok: true,
      config: {
        model: {
          provider: 'deepseek',
          model: 'deepseek-v4-flash',
          fallback: {
            mode: 'manual',
            models: [
              { providerId: ' openai ', modelId: ' gpt-x ' },
              { providerId: 'anthropic', modelId: 'claude-y' },
              { providerId: 'openai', modelId: 'gpt-x' },
              { providerId: ' anthropic ', modelId: ' claude-y ' },
            ],
          },
        },
      },
    })

    await expect(loadEmployeeModelConfig(bridge, 'abc123')).resolves.toEqual({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      fallback: {
        mode: 'manual',
        models: [
          { providerId: 'openai', modelId: 'gpt-x' },
          { providerId: 'anthropic', modelId: 'claude-y' },
        ],
      },
    })
  })

  it('keeps distinct tuples whose separator-joined text collides and still drops true duplicates (read)', async () => {
    bridge.employeeConfig.mockResolvedValueOnce({
      ok: true,
      config: {
        model: {
          provider: 'deepseek',
          model: 'deepseek-v4-flash',
          fallback: {
            mode: 'manual',
            models: [
              { providerId: 'openai\u0000a', modelId: 'b' },
              { providerId: 'openai', modelId: 'a\u0000b' },
              { providerId: 'openai', modelId: 'a\u0000b' },
            ],
          },
        },
      },
    })

    await expect(loadEmployeeModelConfig(bridge, 'abc123')).resolves.toEqual({
      provider: 'deepseek',
      model: 'deepseek-v4-flash',
      fallback: {
        mode: 'manual',
        models: [
          { providerId: 'openai\u0000a', modelId: 'b' },
          { providerId: 'openai', modelId: 'a\u0000b' },
        ],
      },
    })
  })

  it('uses safe defaults for a failed or malformed read', async () => {
    bridge.employeeConfig.mockRejectedValueOnce(new Error('nope'))
    await expect(loadEmployeeModelConfig(bridge, 'abc123')).resolves.toEqual({ provider: 'deepseek', model: '', fallback: { mode: 'auto' } })

    bridge.employeeConfig.mockResolvedValueOnce({ ok: true, config: { model: { provider: 42, fallback: { mode: 'manual', models: [] } } } })
    await expect(loadEmployeeModelConfig(bridge, 'abc123')).resolves.toEqual({ provider: 'deepseek', model: '', fallback: { mode: 'auto' } })
  })

  it('writes only provider, model and structured fallback', async () => {
    bridge.employeeConfig.mockResolvedValueOnce({ ok: true })
    await saveEmployeeModelConfig(bridge, 'abc123', {
      provider: 'deepseek',
      model: 'm1',
      fallback: { mode: 'manual', models: [{ providerId: ' openai ', modelId: ' m2 ' }] },
    })
    expect(bridge.employeeConfig).toHaveBeenCalledWith('set', {
      employee_id: 'abc123',
      config: { provider: 'deepseek', model: 'm1', fallback: { mode: 'manual', models: [{ providerId: 'openai', modelId: 'm2' }] } },
    })
  })

  it('normalizes and deduplicates a manual fallback list before writing the payload', async () => {
    bridge.employeeConfig.mockResolvedValueOnce({ ok: true })
    await saveEmployeeModelConfig(bridge, 'abc123', {
      provider: 'deepseek',
      model: 'm1',
      fallback: {
        mode: 'manual',
        models: [
          { providerId: ' openai ', modelId: ' m2 ' },
          { providerId: 'anthropic', modelId: 'm3' },
          { providerId: 'openai', modelId: 'm2' },
          { providerId: ' anthropic ', modelId: ' m3 ' },
        ],
      },
    })

    expect(bridge.employeeConfig).toHaveBeenCalledOnce()
    expect(bridge.employeeConfig).toHaveBeenCalledWith('set', {
      employee_id: 'abc123',
      config: {
        provider: 'deepseek',
        model: 'm1',
        fallback: {
          mode: 'manual',
          models: [
            { providerId: 'openai', modelId: 'm2' },
            { providerId: 'anthropic', modelId: 'm3' },
          ],
        },
      },
    })
  })

  it('rejects unknown fields before calling the bridge', async () => {
    const unsafe = { provider: 'p', model: 'm', fallback: { mode: 'auto' }, retry: 3 }
    await expect(saveEmployeeModelConfig(bridge, 'abc123', unsafe as never)).rejects.toThrow('不支持的字段')
    expect(bridge.employeeConfig).not.toHaveBeenCalled()
  })

  it('rejects an empty manual fallback list before calling the bridge', async () => {
    await expect(saveEmployeeModelConfig(bridge, 'abc123', { provider: 'p', model: 'm', fallback: { mode: 'manual', models: [] } })).rejects.toThrow('至少填写一个')
    expect(bridge.employeeConfig).not.toHaveBeenCalled()
  })
})