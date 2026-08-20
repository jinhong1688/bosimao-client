export interface EmployeeFallbackModel {
  providerId: string
  modelId: string
}

export type EmployeeFallbackConfig =
  | { mode: 'auto' }
  | { mode: 'off' }
  | { mode: 'manual'; models: EmployeeFallbackModel[] }

export interface EmployeeModelConfig {
  provider: string
  model: string
  fallback: EmployeeFallbackConfig
}

interface EmployeeConfigBridge {
  employeeConfig: (action: 'get' | 'set', payload: { employee_id: string; config?: Record<string, unknown> }) => Promise<{ ok: boolean; config?: Record<string, unknown> }>
}

const DEFAULT_CONFIG: EmployeeModelConfig = {
  provider: 'deepseek',
  model: '',
  fallback: { mode: 'auto' },
}

function deduplicateFallbackModels(models: EmployeeFallbackModel[]): EmployeeFallbackModel[] {
  const seen = new Set<string>()

  return models.filter(model => {
    const key = JSON.stringify([model.providerId, model.modelId])

    if (seen.has(key)) {return false}

    seen.add(key)

    return true
  })
}

function readFallback(value: unknown): EmployeeFallbackConfig {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {return { mode: 'auto' }}
  const fallback = value as Record<string, unknown>

  if (fallback.mode === 'off') {return { mode: 'off' }}

  if (fallback.mode !== 'manual' || !Array.isArray(fallback.models)) {return { mode: 'auto' }}

  const models = deduplicateFallbackModels(fallback.models.flatMap(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {return []}
    const candidate = item as Record<string, unknown>

    if (typeof candidate.providerId !== 'string' || typeof candidate.modelId !== 'string') {return []}
    const providerId = candidate.providerId.trim()
    const modelId = candidate.modelId.trim()

    return providerId && modelId ? [{ providerId, modelId }] : []
  }))

  return models.length > 0 ? { mode: 'manual', models } : { mode: 'auto' }
}

export async function loadEmployeeModelConfig(bridge: EmployeeConfigBridge, employeeId: string): Promise<EmployeeModelConfig> {
  try {
    const result = await bridge.employeeConfig('get', { employee_id: employeeId })
    const model = result?.config?.model

    if (!model || typeof model !== 'object' || Array.isArray(model)) {return DEFAULT_CONFIG}
    const projection = model as Record<string, unknown>

    return {
      provider: typeof projection.provider === 'string' ? projection.provider : DEFAULT_CONFIG.provider,
      model: typeof projection.model === 'string' ? projection.model : '',
      fallback: readFallback(projection.fallback),
    }
  } catch {
    return DEFAULT_CONFIG
  }
}

function validateConfig(config: EmployeeModelConfig): EmployeeModelConfig {
  if (!config || typeof config !== 'object' || Array.isArray(config)) {throw new Error('员工模型配置无效')}
  const value = config as unknown as Record<string, unknown>

  if (Object.keys(value).some(key => !['provider', 'model', 'fallback'].includes(key))) {throw new Error('员工模型配置包含不支持的字段')}

  if (typeof value.provider !== 'string' || typeof value.model !== 'string') {throw new Error('员工模型配置无效')}
  const fallback = value.fallback

  if (!fallback || typeof fallback !== 'object' || Array.isArray(fallback)) {throw new Error('备用模型配置无效')}
  const fallbackValue = fallback as Record<string, unknown>

  if (fallbackValue.mode === 'auto' || fallbackValue.mode === 'off') {
    if (Object.keys(fallbackValue).some(key => key !== 'mode')) {throw new Error('备用模型配置包含不支持的字段')}

    return { provider: value.provider, model: value.model, fallback: { mode: fallbackValue.mode } }
  }

  if (fallbackValue.mode !== 'manual' || Object.keys(fallbackValue).some(key => !['mode', 'models'].includes(key)) || !Array.isArray(fallbackValue.models) || fallbackValue.models.length === 0) {
    throw new Error('请至少填写一个备用模型')
  }

  const models = deduplicateFallbackModels(fallbackValue.models.map(item => {
    if (!item || typeof item !== 'object' || Array.isArray(item)) {throw new Error('备用模型配置无效')}
    const candidate = item as Record<string, unknown>

    if (Object.keys(candidate).some(key => !['providerId', 'modelId'].includes(key)) || typeof candidate.providerId !== 'string' || typeof candidate.modelId !== 'string') {
      throw new Error('备用模型配置无效')
    }

    const providerId = candidate.providerId.trim()
    const modelId = candidate.modelId.trim()

    if (!providerId || !modelId) {throw new Error('请完整填写备用模型')}

    return { providerId, modelId }
  }))

  return { provider: value.provider, model: value.model, fallback: { mode: 'manual', models } }
}

export async function saveEmployeeModelConfig(bridge: EmployeeConfigBridge, employeeId: string, config: EmployeeModelConfig): Promise<void> {
  const safeConfig = validateConfig(config)
  await bridge.employeeConfig('set', {
    employee_id: employeeId,
    config: { provider: safeConfig.provider, model: safeConfig.model, fallback: safeConfig.fallback },
  })
}