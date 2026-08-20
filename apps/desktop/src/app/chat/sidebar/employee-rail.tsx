import { useStore } from '@nanostores/react'
import { useState } from 'react'

import { CreateProfileDialog } from '@/app/profiles/create-profile-dialog'
import { cn } from '@/lib/utils'
import {
  ALL_PROFILES,
  $activeGatewayProfile,
  $profileScope,
  $profiles,
  normalizeProfileKey,
  selectProfile,
  setShowAllProfiles
} from '@/store/profile'

/**
 * Bosimao employee rail (local edition): each employee IS an isolated Hermes
 * profile. Reuses Hermes' native multi-profile isolation ($profiles /
 * selectProfile / create dialog) and only restyles the surface from "colored
 * profile squares" to Bosimao "employee cards". The「全部」button returns to
 * the unified 员工会话区 grouped view (all employees at once).
 */
export function EmployeeRail() {
  const profiles = useStore($profiles)
  const active = useStore($activeGatewayProfile)
  const scope = useStore($profileScope)
  const showAll = scope === ALL_PROFILES
  const [createOpen, setCreateOpen] = useState(false)

  const named = profiles.filter(p => !p.is_default)
  const defaultProfile = profiles.find(p => p.is_default)

  return (
    <div data-surface="bosimao-employee-rail" className="space-y-1.5 border-t px-3 pb-1 pt-3">
      <div className="flex items-center justify-between px-1">
        <span className="text-[11px] font-semibold uppercase tracking-wide text-muted-foreground">波斯猫员工</span>
        <button
          type="button"
          data-active={showAll || undefined}
          onClick={() => setShowAllProfiles(true)}
          className={cn(
            'rounded px-1.5 py-0.5 text-[10px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground',
            showAll && 'bg-accent text-foreground'
          )}
        >
          全部
        </button>
      </div>

      {defaultProfile && (
        <EmployeeCard
          key={defaultProfile.name}
          name={defaultProfile.name}
          model={defaultProfile.model}
          active={!showAll && active === normalizeProfileKey(defaultProfile.name)}
          onClick={() => selectProfile(defaultProfile.name)}
        />
      )}

      {named.map(p => (
        <EmployeeCard
          key={p.name}
          name={p.name}
          model={p.model}
          active={!showAll && active === normalizeProfileKey(p.name)}
          onClick={() => selectProfile(p.name)}
        />
      ))}

      <button
        type="button"
        onClick={() => setCreateOpen(true)}
        className="w-full rounded-md border border-dashed px-2 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:bg-accent"
      >
        + 新建员工
      </button>

      <CreateProfileDialog open={createOpen} onClose={() => setCreateOpen(false)} profiles={profiles} />
    </div>
  )
}

function EmployeeCard({
  name,
  model,
  active,
  onClick
}: {
  name: string
  model: string | null
  active: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      onClick={onClick}
      data-active={active || undefined}
      className={cn(
        'w-full rounded-md px-2 py-1.5 text-left text-xs transition-colors hover:bg-accent',
        active && 'bg-accent text-accent-foreground'
      )}
    >
      <span className="flex items-center gap-1.5">
        <span className={cn('h-1.5 w-1.5 shrink-0 rounded-full', active ? 'bg-primary' : 'bg-muted-foreground/40')} />
        <span className="truncate">{name}</span>
        {model && <span className="ml-auto max-w-[40%] truncate text-[10px] text-muted-foreground">{model}</span>}
      </span>
    </button>
  )
}