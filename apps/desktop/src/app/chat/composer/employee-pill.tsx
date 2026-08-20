import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { Button } from '@/components/ui/button'
import { Codicon } from '@/components/ui/codicon'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { Tip } from '@/components/ui/tooltip'
import { ChevronDown } from '@/lib/icons'
import { cn } from '@/lib/utils'
import { $activeGatewayProfile, $newChatProfile, $profiles, normalizeProfileKey, selectProfile } from '@/store/profile'

const PILL = cn(
  'h-(--composer-control-size) max-w-44 shrink-0 gap-1 rounded-md px-2 text-xs font-normal',
  'text-(--ui-text-tertiary) hover:bg-(--chrome-action-hover) hover:text-foreground'
)

/**
 * Bosimao employee selector in the composer toolbar.
 *
 * Employees ARE Hermes profiles (each employee = one isolated Hermes
 * instance). Picking an employee calls selectProfile(), which routes the live
 * gateway — and every new session — to that employee's isolated backend
 * (ensureGatewayProfile). When no named employee exists yet, the pill shows
 * 「选择员工」 and the menu is empty with a hint to create one in the sidebar.
 */
export function EmployeePill({ disabled }: { disabled: boolean }) {
  const profiles = useStore($profiles)
  const activeProfile = useStore($activeGatewayProfile)
  const newChatProfile = useStore($newChatProfile)
  const [open, setOpen] = useState(false)

  const defaultProfile = profiles.find(p => p.is_default)
  const employees = profiles.filter(p => !p.is_default)
  const hasEmployees = employees.length > 0

  const current = newChatProfile ?? normalizeProfileKey(activeProfile)
  const currentName = current === 'default' ? (defaultProfile ? defaultProfile.name : '默认员工') : current

  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tip label={hasEmployees ? `选择员工：${currentName}` : '选择员工'} side="top">
        <DropdownMenuTrigger asChild>
          <Button aria-label="选择员工" className={PILL} disabled={disabled} type="button" variant="ghost">
            <Codicon className="size-3.5 shrink-0 opacity-70" name="person" />
            <span className="truncate">{hasEmployees ? currentName : '选择员工'}</span>
            <ChevronDown className="size-2.5 shrink-0 opacity-50" />
          </Button>
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent align="end" className="w-60 p-1" side="top" sideOffset={8}>
        {defaultProfile && (
          <DropdownMenuItem onSelect={() => selectProfile(defaultProfile.name)}>
            <span className="min-w-0 flex-1 truncate">{defaultProfile.name}</span>
            <span className="ml-2 shrink-0 text-[10px] text-muted-foreground">默认员工</span>
          </DropdownMenuItem>
        )}
        {employees.map(employee => (
          <DropdownMenuItem key={employee.name} onSelect={() => selectProfile(employee.name)}>
            <span className="min-w-0 flex-1 truncate">{employee.name}</span>
            {employee.model && (
              <span className="ml-2 max-w-[40%] shrink-0 truncate text-[10px] text-muted-foreground">
                {employee.model}
              </span>
            )}
          </DropdownMenuItem>
        ))}
        {!hasEmployees && (
          <div className="px-2 py-2 text-xs leading-relaxed text-muted-foreground">
            暂无员工。在左侧「波斯猫员工」点「+ 新建员工」创建你的第一个员工。
          </div>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}