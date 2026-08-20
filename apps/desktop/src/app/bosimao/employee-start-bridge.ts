export interface EmployeeStartDesktopBridge {
  employeeStart: (employeeId: string) => Promise<{ ok: boolean; employee_id: string; state?: string }>
}

export async function startEmployeeInPlace(
  bridge: EmployeeStartDesktopBridge,
  employeeId: string
): Promise<{ ok: boolean; employee_id: string; state?: string }> {
  const id = employeeId.trim()
  if (!id) throw new Error('员工标识不能为空')
  return bridge.employeeStart(id)
}
