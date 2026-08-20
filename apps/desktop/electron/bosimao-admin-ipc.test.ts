/**
 * bosimao-admin-ipc.test.ts
 *
 * Sender validation for the B3 admin-token IPC channel
 * (hermes:bosimao:admin-token in main.ts).
 *
 * The preload gates window.__BOSIMAO_ADMIN_TOKEN__ on the
 * --bosimao-admin-window additionalArgument, and contextIsolation keeps
 * ipcRenderer out of page JS. This test pins the defense-in-depth layer in the
 * main process: the token must only be handed to a live frame that belongs to
 * the admin window created by openAdminWindow().
 */
import assert from 'node:assert/strict'

import { test } from 'vitest'

import { isAdminTokenSenderTrusted } from './bosimao-admin-ipc'

const ADMIN_ENTRY = 'file:///C:/app/dist/index.html#/admin/employees'

function adminWindow(webContentsId, { destroyed = false } = {}) {
  return {
    webContents: { id: webContentsId },
    isDestroyed: () => destroyed
  }
}

function trustedContext(overrides = {}) {
  return {
    senderFrame: { url: ADMIN_ENTRY },
    senderWebContentsId: 7,
    adminWindow: adminWindow(7),
    ...overrides
  }
}

test('allows a live frame from the admin window at the admin entry URL', () => {
  assert.equal(isAdminTokenSenderTrusted(trustedContext(), ADMIN_ENTRY), true)
})

test('rejects a request from a non-admin window (different webContents)', () => {
  const ctx = trustedContext({ senderWebContentsId: 99 })

  assert.equal(isAdminTokenSenderTrusted(ctx, ADMIN_ENTRY), false)
})

test('fails closed when the sender frame is gone (destroyed webContents)', () => {
  assert.equal(isAdminTokenSenderTrusted(trustedContext({ senderFrame: null }), ADMIN_ENTRY), false)
  assert.equal(
    isAdminTokenSenderTrusted(trustedContext({ senderFrame: undefined }), ADMIN_ENTRY),
    false
  )
})

test('fails closed when the admin window is closed or never opened', () => {
  assert.equal(isAdminTokenSenderTrusted(trustedContext({ adminWindow: null }), ADMIN_ENTRY), false)
  assert.equal(
    isAdminTokenSenderTrusted(
      trustedContext({ adminWindow: adminWindow(7, { destroyed: true }) }),
      ADMIN_ENTRY
    ),
    false
  )
})

test('rejects a frame that navigated away from the admin entry (foreign origin)', () => {
  const ctx = trustedContext({ senderFrame: { url: 'https://evil.example/admin' } })

  assert.equal(isAdminTokenSenderTrusted(ctx, ADMIN_ENTRY), false)
})

test('rejects a frame on a different file path than the admin entry', () => {
  const ctx = trustedContext({ senderFrame: { url: 'file:///C:/other/index.html' } })

  assert.equal(isAdminTokenSenderTrusted(ctx, ADMIN_ENTRY), false)
})

test('allows hash-only SPA route changes inside the admin entry', () => {
  // The admin window loads #/admin/employees but the HashRouter moves the hash
  // as the user navigates; the pathname (not the fragment) must stay pinned.
  const ctx = trustedContext({
    senderFrame: { url: 'file:///C:/app/dist/index.html#/admin/employees/42' }
  })

  assert.equal(isAdminTokenSenderTrusted(ctx, ADMIN_ENTRY), true)
})
