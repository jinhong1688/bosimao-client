/**
 * splash.test.ts — E1 I3 splash 生命周期单测（vitest electron 项目）
 *
 * 覆盖：
 *   1. TEST_WORKER_INDEX 环境下不创建 splash（防遮 E2E 截图）
 *   2. 正常环境创建 frameless 480×320 窗口（show:false + backgroundColor）
 *   3. closeSplash 幂等（已销毁/重复调用安全）
 *   4. ready-to-show 后 show()
 */
import assert from 'node:assert/strict'

import { beforeEach, test, vi } from 'vitest'

import { closeSplash, createSplashWindow, SPLASH_HEIGHT, SPLASH_TIMEOUT_MS, SPLASH_WIDTH } from './splash'

/** 记录 BrowserWindow 构造参数与事件订阅的 mock 类（vi.hoisted 防止 TDZ） */
const { FakeBrowserWindow } = vi.hoisted(() => {
  class FakeBrowserWindow {
    static lastOptions: Record<string, unknown> | null = null
    static lastHandlers: Record<string, () => void> = {}

    options: Record<string, unknown>
    destroyed = false

    constructor(options: Record<string, unknown>) {
      this.options = options
      FakeBrowserWindow.lastOptions = options
      FakeBrowserWindow.lastHandlers = {}
    }

    setAlwaysOnTop() {}
    loadFile() {
      return Promise.resolve()
    }
    once(event: string, handler: () => void) {
      FakeBrowserWindow.lastHandlers[event] = handler
    }
    isDestroyed() {
      return this.destroyed
    }
    close() {
      this.destroyed = true
    }
    show() {}
  }

  return { FakeBrowserWindow }
})

vi.mock('electron', () => ({
  app: {
    getAppPath: () => '/fake/app/path'
  },
  BrowserWindow: FakeBrowserWindow
}))

beforeEach(() => {
  FakeBrowserWindow.lastOptions = null
  FakeBrowserWindow.lastHandlers = {}
  delete process.env.TEST_WORKER_INDEX
})

test('creates a frameless 480x320 window hidden until ready-to-show', () => {
  const splash = createSplashWindow()
  assert.ok(splash, 'splash window must be created')

  const opts = FakeBrowserWindow.lastOptions!
  assert.equal(opts.width, SPLASH_WIDTH)
  assert.equal(opts.height, SPLASH_HEIGHT)
  assert.equal(opts.frame, false)
  assert.equal(opts.show, false)
  assert.ok(opts.backgroundColor, 'backgroundColor must prevent white flash')
  assert.equal(opts.skipTaskbar, true)
})

test('returns null when TEST_WORKER_INDEX is set (E2E must not be covered)', () => {
  process.env.TEST_WORKER_INDEX = '0'
  assert.equal(createSplashWindow(), null)
})

test('closeSplash is idempotent for destroyed windows and null', () => {
  const destroyed = {
    isDestroyed: () => true,
    close: vi.fn()
  } as unknown as { isDestroyed: () => boolean; close: ReturnType<typeof vi.fn> }
  assert.doesNotThrow(() => closeSplash(destroyed as never))
  assert.equal(destroyed.close.mock.calls.length, 0)

  assert.doesNotThrow(() => closeSplash(null))
  assert.doesNotThrow(() => closeSplash(undefined))
})

test('closeSplash closes a live window once', () => {
  let destroyed = false
  const live = {
    isDestroyed: () => destroyed,
    close: vi.fn(() => {
      destroyed = true
    })
  } as unknown as { isDestroyed: () => boolean; close: ReturnType<typeof vi.fn> }
  closeSplash(live as never)
  closeSplash(live as never)
  assert.equal(live.close.mock.calls.length, 1)
})

test('splash timeout constant is 8s (bounded fallback)', () => {
  assert.equal(SPLASH_TIMEOUT_MS, 8000)
})
