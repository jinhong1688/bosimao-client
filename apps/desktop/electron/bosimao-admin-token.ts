/**
 * bosimao-admin-token.ts
 *
 * Control-center admin token ownership for the desktop main process (B3).
 *
 * The A1/B2a management methods (bosimao.employee.* and
 * bosimao.connectionCode.issue/revoke) require an admin_token that the
 * backend's ConnectionCodeService holds. The desktop main process is the
 * trusted parent of that backend child, so it owns the token for the app run:
 *
 *   1. mint/resolve a token (stable for the process lifetime),
 *   2. inject it into the spawned backend's environment as
 *      BOSIMAO_ADMIN_TOKEN (ConnectionCodeService reads it),
 *   3. hand it to the renderer over a synchronous IPC channel so the preload
 *      can install window.__BOSIMAO_ADMIN_TOKEN__ (B2b contract).
 *
 * The token never enters logs, URLs, or the DOM outside the preload-installed
 * value. This module is dependency-free (no electron import) so the
 * mint/inject behavior can be asserted directly.
 */

import crypto from 'node:crypto'

export const BOSIMAO_ADMIN_TOKEN_ENV = 'BOSIMAO_ADMIN_TOKEN'

let cachedToken: string | null = null

export function randomAdminToken(): string {
  return crypto.randomBytes(24).toString('base64url')
}

/**
 * Resolve the process-lifetime admin token: an explicitly supplied env value
 * wins (the main process may want to pin one), otherwise one is minted.
 * Cached so every backend spawn and IPC reply share the same value.
 */
export function resolveBosimaoAdminToken(env: NodeJS.ProcessEnv = process.env): string {
  if (cachedToken) {
    return cachedToken
  }

  const fromEnv = env[BOSIMAO_ADMIN_TOKEN_ENV]

  if (typeof fromEnv === 'string' && fromEnv.length > 0) {
    cachedToken = fromEnv

    return fromEnv
  }

  cachedToken = randomAdminToken()

  return cachedToken
}

/**
 * Return a copy of `env` with the admin token pinned. Used when spawning the
 * backend child so its ConnectionCodeService reads the same token the main
 * process hands to the renderer.
 */
export function withBosimaoAdminToken(env: NodeJS.ProcessEnv, token: string): NodeJS.ProcessEnv {
  return { ...env, [BOSIMAO_ADMIN_TOKEN_ENV]: token }
}

/** Test-only: drop the cached token so a fresh resolve can be observed. */
export function _resetBosimaoAdminTokenCache(): void {
  cachedToken = null
}