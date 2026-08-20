import assert from 'node:assert/strict'

import { test } from 'vitest'

import {
  _resetBosimaoAdminTokenCache,
  BOSIMAO_ADMIN_TOKEN_ENV,
  randomAdminToken,
  resolveBosimaoAdminToken,
  withBosimaoAdminToken
} from './bosimao-admin-token'

test('resolves an env-provided admin token verbatim', () => {
  _resetBosimaoAdminTokenCache()
  const env = { [BOSIMAO_ADMIN_TOKEN_ENV]: 'pinned-token-123' } as NodeJS.ProcessEnv

  assert.equal(resolveBosimaoAdminToken(env), 'pinned-token-123')
})

test('mints a token when none is configured and caches it for the process', () => {
  _resetBosimaoAdminTokenCache()
  const first = resolveBosimaoAdminToken({} as NodeJS.ProcessEnv)
  const second = resolveBosimaoAdminToken({} as NodeJS.ProcessEnv)

  assert.equal(typeof first, 'string')
  assert.ok(first.length >= 32, 'base64url(24 bytes) is 32 chars')
  assert.equal(second, first, 'the token is stable for the process lifetime')
  _resetBosimaoAdminTokenCache()
})

test('randomAdminToken is a non-empty urlsafe value', () => {
  const token = randomAdminToken()
  assert.ok(token.length >= 32)
  assert.ok(/^[A-Za-z0-9_-]+$/.test(token))
})

test('withBosimaoAdminToken pins the token into a copy of the env', () => {
  const env = { PATH: '/usr/bin' } as NodeJS.ProcessEnv
  const next = withBosimaoAdminToken(env, 'tok-abc')

  assert.equal(next[BOSIMAO_ADMIN_TOKEN_ENV], 'tok-abc')
  assert.equal(next.PATH, '/usr/bin')
  assert.equal(env[BOSIMAO_ADMIN_TOKEN_ENV], undefined, 'the original env is untouched')
})