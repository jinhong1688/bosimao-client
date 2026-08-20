import fs from 'node:fs'
import path from 'node:path'

// Backend subcommand routing for the desktop-managed Hermes process.
//
// The desktop app launches its own headless backend via `hermes serve` — it
// must NEVER depend on or launch the browser `dashboard`. But `serve` is a
// newer subcommand: a runtime that predates it (an older managed install the
// app hasn't updated yet, or an older `hermes` resolved from PATH) only knows
// `dashboard --no-open`. To avoid bricking those users mid-upgrade we detect
// whether the resolved runtime understands `serve` and, only when it does not,
// fall back to the legacy `dashboard --no-open` invocation. Both produce the
// exact same headless gateway; `serve` is just the decoupled name.
//
// These helpers are pure so they can be unit-tested without Electron.

/**
 * Build the canonical headless backend argv (always `serve`).
 * @param {string} [profile] optional Hermes profile to pin via `--profile`.
 */
export function serveBackendArgs(profile?: string) {
  const head = profile ? ['--profile', profile] : []

  return [...head, 'serve', '--host', '127.0.0.1', '--port', '0']
}

/**
 * Rewrite a resolved backend argv from `serve` to the legacy
 * `dashboard --no-open` form, preserving every other argument (incl. a leading
 * `-m hermes_cli.main` and any `--profile <name>`). Returns a copy; if there is
 * no `serve` token the argv is returned unchanged.
 */
export function dashboardFallbackArgs(args) {
  const i = args.indexOf('serve')

  if (i === -1) {
    return args.slice()
  }

  return [...args.slice(0, i), 'dashboard', '--no-open', ...args.slice(i + 1)]
}

/**
 * True when a runtime's `hermes_cli/subcommands/dashboard.py` source registers
 * the `serve` subcommand. Matches `add_parser("serve"` / `add_parser('serve'`
 * specifically so the substring "server" (e.g. "start_server", "web server")
 * never produces a false positive.
 */
export function sourceDeclaresServe(dashboardPySource) {
  return /add_parser\(\s*["']serve["']/.test(String(dashboardPySource || ''))
}


// ---------------------------------------------------------------------------
// BOSIMAO_RUNTIME_ROOT (J2): packaged-app deployment override.
// ---------------------------------------------------------------------------
// A packaged Hermes.exe resolves its backend to ACTIVE_HERMES_ROOT's fixed
// `venv` (see main.ts createActiveBackend); a runtime that carries the
// bosimao.* extensions lives in a checkout whose virtualenv is named `.venv`
// (or `venv`). When the operator sets BOSIMAO_RUNTIME_ROOT, the backend is
// resolved from that root's virtualenv so the packaged app runs the extended
// backend instead of the stock install. Unset keeps the default behavior.
export const BOSIMAO_RUNTIME_ROOT_ENV = 'BOSIMAO_RUNTIME_ROOT'

export interface BosimaoRuntimeVenv {
  venvRoot: string
  python: string
}

export interface ResolveVenvDeps {
  isWindows?: boolean
  fileExists?: (p: string) => boolean
}

function defaultFileExists(p: string): boolean {
  try {
    return fs.statSync(p).isFile()
  } catch {
    return false
  }
}

/**
 * Resolve the virtualenv python inside a BOSIMAO_RUNTIME_ROOT checkout.
 * `.venv` is preferred (our checkouts), `venv` is the fallback (install.ps1
 * layout). Returns null when the root has no usable virtualenv so callers can
 * fall back to the default backend resolution.
 */
export function resolveBosimaoRuntimeVenv(runtimeRoot: string, deps: ResolveVenvDeps = {}): BosimaoRuntimeVenv | null {
  const root = String(runtimeRoot || '').trim()

  if (!root) {
    return null
  }

  const isWindows = deps.isWindows ?? process.platform === 'win32'
  const fileExists = deps.fileExists ?? defaultFileExists

  for (const name of ['.venv', 'venv']) {
    const venvRoot = path.join(root, name)
    const candidates = isWindows
      ? [path.join(venvRoot, 'python.exe'), path.join(venvRoot, 'Scripts', 'python.exe')]
      : [path.join(venvRoot, 'bin', 'python')]
    const python = candidates.find(fileExists)

    if (python) return { venvRoot, python }
  }

  return null
}