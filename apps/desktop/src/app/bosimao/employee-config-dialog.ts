interface OpenEmployeeConfigArgs<TEmployee, TConfig> {
  employeeId: string
  employee: TEmployee
  setEmployee: (employee: TEmployee) => void
  setLoaded: (loaded: boolean) => void
  load: (employeeId: string) => Promise<TConfig>
  setConfig: (config: TConfig) => void
}

export async function openEmployeeConfigInPlace<TEmployee, TConfig>(args: OpenEmployeeConfigArgs<TEmployee, TConfig>): Promise<void> {
  args.setEmployee(args.employee)
  args.setLoaded(false)
  try {
    args.setConfig(await args.load(args.employeeId))
  } finally {
    args.setLoaded(true)
  }
}
