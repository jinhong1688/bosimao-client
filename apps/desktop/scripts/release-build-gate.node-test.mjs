import assert from 'node:assert/strict'
import test from 'node:test'

import { assertReleaseBuildReady, releaseBuildProblems } from './release-build-gate.mjs'

const valid = {
  BOSIMAO_APP_UPDATE_URL: 'https://updates.example.test/bosimao/rc',
  BOSIMAO_APP_UPDATE_CHANNEL: 'rc',
  BOSIMAO_RUNTIME_SOURCE: 'C:/staged/runtime',
  CSC_LINK: 'credential-reference',
  CSC_KEY_PASSWORD: 'secret-reference'
}

test('release build requires HTTPS update source, runtime, and signing inputs', () => {
  const problems = releaseBuildProblems({})
  assert.equal(problems.length, 4)
  assert.match(problems.join('\n'), /HTTPS/)
  assert.match(problems.join('\n'), /runtime/i)
  assert.match(problems.join('\n'), /certificate/i)
})

test('HTTP update sources are rejected even when all other inputs exist', () => {
  const problems = releaseBuildProblems({ ...valid, BOSIMAO_APP_UPDATE_URL: 'http://updates.example.test' })
  assert.deepEqual(problems, ['BOSIMAO_APP_UPDATE_URL must be HTTPS'])
})

test('complete release inputs pass without exposing their values', () => {
  assert.equal(assertReleaseBuildReady(valid), true)
})

test('release metadata channel must be safe for both builder and updater', () => {
  assert.deepEqual(releaseBuildProblems({ ...valid, BOSIMAO_APP_UPDATE_CHANNEL: '../rc' }), [
    'BOSIMAO_APP_UPDATE_CHANNEL is invalid'
  ])
})
