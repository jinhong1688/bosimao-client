/**
 * bosimao-admin-ipc.ts
 *
 * Sender validation for the B3 admin-token IPC channel
 * (hermes:bosimao:admin-token, registered in main.ts).
 *
 * Primary controls (unchanged): the preload only requests the token when the
 * window carries the --bosimao-admin-window additionalArgument, and
 * contextIsolation keeps ipcRenderer out of page JS. This module is the
 * defense-in-depth layer in the main process: before handing out the admin
 * token we fail closed unless the requesting frame belongs to the admin window
 * created by openAdminWindow() - a live frame, the admin window's own
 * webContents, and the admin entry URL (hash-only SPA routes allowed).
 * Dependency-free (no electron import) so the checks can be asserted directly.
 */
export interface AdminIpcSenderFrame {
  url: string
}

export interface AdminIpcWebContentsRef {
  id: number
}

export interface AdminIpcWindowRef {
  webContents: AdminIpcWebContentsRef
  isDestroyed: () => boolean
}

export interface AdminTokenSenderContext {
  /** event.senderFrame - null/undefined once the frame is gone (fail closed). */
  senderFrame: AdminIpcSenderFrame | null | undefined
  /** event.sender.id - the webContents that sent the request. */
  senderWebContentsId: number | undefined
  /** The admin BrowserWindow (openAdminWindow's win), or null before/after. */
  adminWindow: AdminIpcWindowRef | null | undefined
}

/**
 * Fail-closed gate for the admin-token channel. True only when every
 * condition holds:
 *   - the requesting frame still exists,
 *   - the admin window is open,
 *   - the sender is the admin window's own webContents, and
 *   - the frame URL matches the admin entry (same origin; exact pathname for
 *     file: URLs, since URL.origin is "null" for every file URL).
 */
export function isAdminTokenSenderTrusted(
  ctx: AdminTokenSenderContext,
  adminEntryUrl: string
): boolean {
  if (!ctx.senderFrame || typeof ctx.senderFrame.url !== 'string') {
    return false
  }

  const admin = ctx.adminWindow
  if (!admin || admin.isDestroyed()) {
    return false
  }

  if (
    typeof ctx.senderWebContentsId !== 'number' ||
    ctx.senderWebContentsId !== admin.webContents.id
  ) {
    return false
  }

  return frameMatchesAdminEntry(ctx.senderFrame.url, adminEntryUrl)
}

export function frameMatchesAdminEntry(frameUrl: string, adminEntryUrl: string): boolean {
  let frame: URL
  let expected: URL
  try {
    frame = new URL(frameUrl)
    expected = new URL(adminEntryUrl)
  } catch {
    return false
  }

  if (frame.protocol !== expected.protocol) {
    return false
  }

  if (frame.protocol === 'file:') {
    // URL.origin is "null" for every file: URL, so compare the resolved path.
    // Hash-only SPA routes keep the pathname stable, so the fragment may vary.
    return frame.pathname === expected.pathname
  }

  return frame.origin === expected.origin
}
