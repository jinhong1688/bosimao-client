import fs from 'node:fs'
import path from 'node:path'

import { normalizeHermesHomeRoot } from './backend-env'
import { readWindowsUserEnvVar } from './windows-user-env'

/**
 * Bosimao data-root isolation.
 *
 * Stock Hermes resolves HERMES_HOME to the machine's existing Hermes data root
 * (%LOCALAPPDATA%\hermes / ~/.hermes / an env or registry HERMES_HOME). That is
 * correct for a plain Hermes install but WRONG for Bosimao: it would surface the
 * developer's own sessions, memories and profiles to every customer, and it would
 * silently couple two brands' data on the same machine.
 *
 * Bosimao therefore owns a dedicated, blank data root:
 *   Windows: %LOCALAPPDATA%\Bosimao\hermes
 *   macOS/Linux: ~/.bosimao/hermes
 * Employees are created on demand as isolated Hermes profiles underneath it
 * (<root>/profiles/<employee>), each with its own config / memory / sessions /
 * .env. First launch of a packaged app creates the root empty — no pre-seeded
 * profile, no developer data.
 */

export const BOSIMAO_HERMES_HOME_ENV = 'BOSIMAO_HERMES_HOME'

export interface HermesHomeDeps {
  env?: NodeJS.ProcessEnv
  isWindows?: boolean
  /** os.homedir() equivalent (app.getPath('home')). */
  platformHome?: string
  localAppData?: string
  /** HERMES_DESKTOP_USER_DATA_DIR (test sandbox). */
  userDataOverride?: string
  /** Windows User-scoped registry read (HERMES_HOME). */
  readUserEnvVar?: (name: string) => string | null
  dirExists?: (p: string) => boolean
  /** Force Bosimao mode; defaults to isBosimaoBuild(env). */
  isBosimao?: boolean
}

function defaultDirExists(p: string): boolean {
  try {
    return fs.statSync(p).isDirectory()
  } catch {
    return false
  }
}

/**
 * True when this build is Bosimao-branded. A plain Hermes build sets
 * HERMES_DESKTOP_APP_NAME=Hermes; Bosimao defaults to 'Bosimao' and also sets
 * BOSIMAO_RUNTIME_ROOT when it launches its extended backend.
 */
export function isBosimaoBuild(env: NodeJS.ProcessEnv = process.env): boolean {
  if (env?.BOSIMAO_RUNTIME_ROOT) {
    return true
  }

  return (env?.HERMES_DESKTOP_APP_NAME ?? 'Bosimao') === 'Bosimao'
}

export function resolveHermesHome(deps: HermesHomeDeps = {}): string {
  const env = deps.env ?? process.env
  const isWindows = deps.isWindows ?? process.platform === 'win32'
  const home = deps.platformHome ?? process.env.USERPROFILE ?? process.env.HOME ?? ''
  const localAppData = deps.localAppData ?? process.env.LOCALAPPDATA ?? ''
  const userDataOverride = deps.userDataOverride ?? env.HERMES_DESKTOP_USER_DATA_DIR ?? ''
  const readUserEnvVar = deps.readUserEnvVar ?? readWindowsUserEnvVar
  const dirExists = deps.dirExists ?? defaultDirExists
  const bosimao = deps.isBosimao ?? isBosimaoBuild(env)

  if (bosimao) {
    // 1. Explicit Bosimao data-root override (CI / tests / power users).
    const bosimaoHome = env[BOSIMAO_HERMES_HOME_ENV]

    if (bosimaoHome?.trim()) {
      return normalizeHermesHomeRoot(bosimaoHome)
    }

    // 2. Test sandbox: HERMES_HOME under the throwaway userData dir.
    if (userDataOverride) {
      return path.join(path.resolve(userDataOverride), 'hermes-home')
    }

    // 3. Dedicated blank Bosimao root — never the machine's existing Hermes
    //    data. Employees are later created as <root>/profiles/<employee>.
    if (isWindows && localAppData) {
      return path.join(localAppData, 'Bosimao', 'hermes')
    }

    return path.join(home, '.bosimao', 'hermes')
  }

  // ── Plain Hermes resolution (unchanged upstream behavior) ────────────────
  const hermesHome = env.HERMES_HOME

  if (hermesHome?.trim()) {
    return normalizeHermesHomeRoot(hermesHome)
  }

  if (userDataOverride) {
    return path.join(path.resolve(userDataOverride), 'hermes-home')
  }

  if (isWindows) {
    // A GUI app launched from Explorer inherits the environment block captured
    // at login, so a HERMES_HOME set via `setx` AFTER login is invisible in
    // process.env even though the CLI (a fresh shell) sees it (#45471).
    const fromRegistry = readUserEnvVar('HERMES_HOME')

    if (fromRegistry?.trim()) {
      return normalizeHermesHomeRoot(fromRegistry)
    }

    if (localAppData) {
      const hermesLocal = path.join(localAppData, 'hermes')
      const legacy = path.join(home, '.hermes')

      // Migrate transparently to LOCALAPPDATA, but honour an existing legacy
      // ~/.hermes setup (no LOCALAPPDATA install yet) so users don't lose state.
      if (!dirExists(hermesLocal) && dirExists(legacy)) {
        return legacy
      }

      return hermesLocal
    }
  }

  return path.join(home, '.hermes')
}