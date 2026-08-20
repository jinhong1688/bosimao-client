/**
 * T1: standalone admin window trigger.
 *
 * The customer desktop and the control center are separate surfaces. The
 * sidebar's "管理后台" row calls {@link openAdminWindow}, which opens a
 * sentinel URL through `window.open`; the main process (electron/main.ts)
 * recognises that host in its `setWindowOpenHandler`, denies the navigation,
 * and instead creates a dedicated BrowserWindow that loads the app's own
 * `/admin/employees` hash route. No preload/IPC surface had to change.
 */
export const ADMIN_WINDOW_TRIGGER_URL = 'https://admin.bosimao.local/open'

/** Ask the main process to open (or focus) the standalone admin window. */
export function openAdminWindow(): void {
  if (typeof window === 'undefined') {
    return
  }

  window.open(ADMIN_WINDOW_TRIGGER_URL, '_blank')
}
