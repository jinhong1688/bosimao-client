import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { atom } from 'nanostores'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'

const { employeeConfig, getGlobalModelOptions, openAdminWindow, request } = vi.hoisted(() => ({ employeeConfig: vi.fn(), getGlobalModelOptions: vi.fn(), openAdminWindow: vi.fn(), request: vi.fn() }))

vi.mock('@/hermes', () => ({ getGlobalModelOptions: () => getGlobalModelOptions() }))
vi.mock('@/lib/admin-window', () => ({ openAdminWindow }))
vi.mock('@/store/gateway', () => ({ $gateway: atom({ request }) }))
vi.mock('./employee-start-bridge', () => ({ startEmployeeInPlace: vi.fn() }))
vi.mock('./employee-workspace-binding', () => ({ EmployeeWorkspaceBindingPanel: () => null }))

Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: { employeeConfig } })

import { BosimaoEmployeesPage } from './employees'

beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

beforeEach(() => {
  getGlobalModelOptions.mockResolvedValue({
    providers: [
      { name: '正式服务商一', slug: 'p1', models: ['m1', 'm1-next'] },
      { name: '正式服务商二', slug: 'p2', models: ['m2'] },
    ],
  })
})

afterEach(cleanup)

it('opens the trusted standalone admin window from the employee page', async () => {
  vi.clearAllMocks()
  request.mockImplementation((method: string) => {
    if (method === 'bosimao.employee.directory') {return Promise.resolve({ employees: [] })}

    if (method === 'bosimao.employee.bundle_catalog') {return Promise.resolve({ bundles: [] })}

    return Promise.resolve({})
  })
  render(<BosimaoEmployeesPage />)
  fireEvent.click(await screen.findByRole('button', { name: '打开管理后台' }))
  expect(openAdminWindow).toHaveBeenCalledOnce()
})

describe('employee model config dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    request.mockImplementation((method: string) => {
      if (method === 'bosimao.employee.directory') {return Promise.resolve({ employees: [{ employee_id: 'emp-1', profile: 'employee-1', name: '小林', state: 'stopped' }] })}

      if (method === 'bosimao.employee.bundle_catalog') {return Promise.resolve({ bundles: [] })}

      return Promise.resolve({})
    })
    employeeConfig.mockResolvedValue({ ok: true, config: { model: { provider: 'p1', model: 'm1', fallback: { mode: 'off' } } } })
  })

  it('loads the dialog and supports all three fallback modes with add and remove', async () => {
    render(<BosimaoEmployeesPage />)
    expect(getGlobalModelOptions).not.toHaveBeenCalled()
    fireEvent.click(await screen.findByRole('button', { name: '设置配置' }))

    expect(screen.getByText('正在读取当前配置…')).toBeTruthy()
    await waitFor(() => expect(getGlobalModelOptions).toHaveBeenCalledTimes(1))
    await waitFor(() => expect(screen.getByLabelText('主模型服务商').textContent).toContain('正式服务商一'))
    expect(screen.getByRole('button', { name: '关闭备用' }).getAttribute('aria-pressed')).toBe('true')

    fireEvent.click(screen.getByRole('button', { name: '手动设置' }))
    expect(screen.getByLabelText('备用服务商 1')).toBeTruthy()
    expect((screen.getByRole('button', { name: '删除备用模型 1' }) as HTMLButtonElement).disabled).toBe(true)

    fireEvent.click(screen.getByLabelText('备用服务商 1'))
    fireEvent.click(await screen.findByRole('option', { name: '正式服务商二' }))
    fireEvent.click(screen.getByLabelText('备用模型 1'))
    fireEvent.click(await screen.findByRole('option', { name: 'm2' }))
    fireEvent.click(screen.getByRole('button', { name: '添加备用模型' }))
    expect(screen.getByLabelText('备用服务商 2')).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: '删除备用模型 2' }))
    expect(screen.queryByLabelText('备用服务商 2')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: '自动选择' }))
    expect(screen.queryByLabelText('备用服务商 1')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: '关闭备用' }))
    expect(screen.getByRole('button', { name: '关闭备用' }).getAttribute('aria-pressed')).toBe('true')
  })

  it('saves the structured manual fallback through the bridge', async () => {
    render(<BosimaoEmployeesPage />)
    fireEvent.click(await screen.findByRole('button', { name: '设置配置' }))
    await waitFor(() => expect(screen.getByLabelText('主模型服务商').textContent).toContain('正式服务商一'))
    fireEvent.click(screen.getByRole('button', { name: '手动设置' }))
    fireEvent.click(screen.getByLabelText('备用服务商 1'))
    fireEvent.click(await screen.findByRole('option', { name: '正式服务商二' }))
    fireEvent.click(screen.getByLabelText('备用模型 1'))
    fireEvent.click(await screen.findByRole('option', { name: 'm2' }))
    fireEvent.click(screen.getByRole('button', { name: '保存配置' }))

    await waitFor(() => expect(employeeConfig).toHaveBeenLastCalledWith('set', {
      employee_id: 'emp-1',
      config: { provider: 'p1', model: 'm1', fallback: { mode: 'manual', models: [{ providerId: 'p2', modelId: 'm2' }] } },
    }))
  })
})

describe('employee bundle catalog (server-first)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    request.mockImplementation((method: string) => {
      if (method === 'bosimao.employee.directory') {return Promise.resolve({ employees: [] })}

      if (method === 'bosimao.employee.bundle_catalog') {
        return Promise.resolve({
          bundles: [
            {
              bundle_id: 'custom-role-1',
              role_name: '客户定制岗位',
              version: 2,
              business_capability: {
                job_code: 'custom-service',
                job_name: '客户定制岗位',
                version: 2,
                work_object: '处理客户咨询与经营数据',
                required_materials: ['客户问题', '经营数据'],
                default_allowed: ['处理客户咨询', '整理每日报表'],
                confirmation_required: ['修改客户资料'],
                default_denied: ['对外发送', '正式发布'],
                deliverables: ['咨询答复草稿', '每日报表'],
                delivery_proof: ['答复记录', '报表文件'],
                safety_note: '不直接对外发送，不擅自修改客户资料',
              },
            },
          ],
        })
      }

      return Promise.resolve({})
    })
  })

  it('renders the real structured server capability without stringifying its object', async () => {
    render(<BosimaoEmployeesPage />)

    expect(await screen.findByRole('button', { name: /客户定制岗位/ })).toBeTruthy()
    expect(screen.getByText('处理客户咨询与经营数据')).toBeTruthy()
    expect(screen.getByText('处理客户咨询')).toBeTruthy()
    expect(screen.getByText('整理每日报表')).toBeTruthy()
    expect(screen.queryByText('[object Object]')).toBeNull()
  })

  it('preview dialog renders every customer-facing capability section from the structured object', async () => {
    render(<BosimaoEmployeesPage />)

    fireEvent.click(await screen.findByRole('button', { name: /客户定制岗位/ }))

    expect(screen.getByRole('heading', { name: '客户定制岗位' })).toBeTruthy()

    for (const heading of ['岗位工作', '允许', '需确认', '默认关闭', '交付物', '安全说明']) {
      expect(screen.getByText(heading)).toBeTruthy()
    }

    expect(screen.getByText('修改客户资料')).toBeTruthy()
    expect(screen.getByText('对外发送')).toBeTruthy()
    expect(screen.getByText('咨询答复草稿')).toBeTruthy()
    expect(screen.getByText('不直接对外发送，不擅自修改客户资料')).toBeTruthy()
    expect(screen.queryByText('[object Object]')).toBeNull()
  })

  it('creates an employee with exactly name, bundle_id and prepare_only (no grant_tools)', async () => {
    Object.defineProperty(window, '__BOSIMAO_ADMIN_TOKEN__', { configurable: true, value: 'token' })
    let directoryReads = 0
    request.mockImplementation((method: string) => {
      if (method === 'bosimao.employee.directory') {
        directoryReads += 1

        return Promise.resolve({
          employees: directoryReads > 1
            ? [{ employee_id: 'emp-new', profile: 'employee-new', name: '小周', state: 'stopped', bundle_id: 'custom-role-1' }]
            : [],
        })
      }

      if (method === 'bosimao.employee.bundle_catalog') {
        return Promise.resolve({
          bundles: [{ bundle_id: 'custom-role-1', role_name: '客户定制岗位', version: 2, business_capability: { job_code: 'custom-service', job_name: '客户定制岗位', version: 2, work_object: '处理客户咨询', required_materials: [], default_allowed: ['处理客户咨询'], confirmation_required: [], default_denied: [], deliverables: [], delivery_proof: [], safety_note: '安全处理' } }],
        })
      }

      if (method === 'bosimao.employee.create') {return Promise.resolve({ employee_id: 'emp-new', state: 'created' })}

      return Promise.resolve({})
    })

    render(<BosimaoEmployeesPage />)
    fireEvent.click(await screen.findByRole('button', { name: /客户定制岗位/ }))
    fireEvent.click(screen.getByRole('button', { name: '新建员工' }))
    fireEvent.change(screen.getByPlaceholderText('员工名字，例如：小林'), { target: { value: '小周' } })
    fireEvent.click(screen.getByRole('button', { name: '下一步：配置模型' }))

    await waitFor(() => expect(request).toHaveBeenCalledWith('bosimao.employee.create', {
      name: '小周',
      bundle_id: 'custom-role-1',
      prepare_only: true,
      admin_token: 'token',
    }))
    expect(request.mock.calls.find(call => call[0] === 'bosimao.employee.create')?.[1]).not.toHaveProperty('grant_tools')
    await waitFor(() => expect(screen.getByText('小周')).toBeTruthy())
    expect(directoryReads).toBe(2)
    expect(screen.getByText('✅ 已为「小周」建立独立档案，请继续配置模型，再点启动。')).toBeTruthy()
  })
})

describe('employee rename dialog', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    request.mockImplementation((method: string) => {
      if (method === 'bosimao.employee.directory') {return Promise.resolve({ employees: [{ employee_id: 'emp-1', profile: 'employee-1', name: '小林', state: 'stopped', bundle_id: 'role-1' }] })}

      if (method === 'bosimao.employee.bundle_catalog') {return Promise.resolve({ bundles: [] })}

      return Promise.resolve({})
    })
  })

  it('prefills the current name and disables saving for blank or overlong names', async () => {
    render(<BosimaoEmployeesPage />)
    fireEvent.click(await screen.findByRole('button', { name: '修改姓名' }))
    const input = screen.getByLabelText('员工姓名') as HTMLInputElement
    const save = screen.getByRole('button', { name: '保存姓名' }) as HTMLButtonElement
    expect(input.value).toBe('小林')
    expect(input.maxLength).toBe(80)
    fireEvent.change(input, { target: { value: '   ' } })
    expect(save.disabled).toBe(true)
    fireEvent.change(input, { target: { value: 'a'.repeat(81) } })
    expect(save.disabled).toBe(true)
  })

  it('trims the name, sends the rename payload, and updates the card', async () => {
    render(<BosimaoEmployeesPage />)
    fireEvent.click(await screen.findByRole('button', { name: '修改姓名' }))
    fireEvent.change(screen.getByLabelText('员工姓名'), { target: { value: '  小周  ' } })
    fireEvent.click(screen.getByRole('button', { name: '保存姓名' }))
    await waitFor(() =>
      expect(request).toHaveBeenCalledWith('bosimao.employee.rename', {
        admin_token: 'token',
        employee_id: 'emp-1',
        name: '小周'
      })
    )
    await waitFor(() => expect(screen.getByText('小周')).toBeTruthy())
    expect(screen.queryByRole('dialog')).toBeNull()
    expect(screen.getByText('✅ 已将员工改名为「小周」。')).toBeTruthy()
  })

  it('keeps the dialog open and shows a business error when rename fails', async () => {
    request.mockImplementation((method: string) => {
      if (method === 'bosimao.employee.directory') {return Promise.resolve({ employees: [{ employee_id: 'emp-1', profile: 'employee-1', name: '小林', state: 'stopped' }] })}

      if (method === 'bosimao.employee.bundle_catalog') {return Promise.resolve({ bundles: [] })}

      if (method === 'bosimao.employee.rename') {return Promise.reject(new Error('姓名已存在'))}

      return Promise.resolve({})
    })
    render(<BosimaoEmployeesPage />)
    fireEvent.click(await screen.findByRole('button', { name: '修改姓名' }))
    fireEvent.change(screen.getByLabelText('员工姓名'), { target: { value: '小周' } })
    fireEvent.click(screen.getByRole('button', { name: '保存姓名' }))
    await waitFor(() => expect(screen.getByText('修改姓名失败：姓名已存在')).toBeTruthy())
    expect(screen.getByRole('dialog')).toBeTruthy()
    expect(screen.getByLabelText('员工姓名')).toBeTruthy()
  })
})
