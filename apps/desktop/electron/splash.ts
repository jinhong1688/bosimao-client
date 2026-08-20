/**
 * splash.ts — E1 I3 启动品牌屏（原生 frameless BrowserWindow）
 *
 * 写死方案：Electron 官方 frameless 模式（B-tech §3.1 方案 A）
 *   - show:false + ready-to-show 防白屏
 *   - backgroundColor 防白闪（与 main.ts createWindow 同策略）
 *   - 8s 超时兜底强制关闭（splash 卡死不阻塞主窗口）
 *   - TEST_WORKER_INDEX 跳过（防遮 E2E 截图，与 main.ts:9380 同策略）
 *   - 零 IPC 耦合：不接 renderer 进度，纯静态页
 *
 * 视觉为程序化占位（assets/splash/splash.html + splash.css，
 * token 标注 PLACEHOLDER - T10.2）；真视觉归美工卡 T10-2。
 */
import { join } from 'node:path'

import { app, BrowserWindow } from 'electron'

/** 决策点（卡 §8）：splash 尺寸 480×320 */
export const SPLASH_WIDTH = 480
export const SPLASH_HEIGHT = 320

/** 超时兜底：主窗就绪后最多再等 8s */
export const SPLASH_TIMEOUT_MS = 8000

/** 占位背景色（品牌深 teal，与 splash.css --bosimao-splash-bg 同值；PLACEHOLDER - T10.2 → teal 迁移 2026-08-14） */
const SPLASH_BG = '#002a20'

/**
 * 创建 splash 窗口。测试环境（TEST_WORKER_INDEX）返回 null 不创建，
 * 避免遮挡 Playwright 截图。加载失败静默跳过，绝不阻塞主流程。
 */
export function createSplashWindow(): BrowserWindow | null {
  if (process.env.TEST_WORKER_INDEX !== undefined) {
    return null
  }

  const splash = new BrowserWindow({
    width: SPLASH_WIDTH,
    height: SPLASH_HEIGHT,
    frame: false,
    resizable: false,
    movable: false,
    alwaysOnTop: true,
    skipTaskbar: true,
    center: true,
    show: false,
    backgroundColor: SPLASH_BG,
    webPreferences: {
      sandbox: true,
      contextIsolation: true
    }
  })

  // 压过普通窗口（screen-saver 层级），确保冷启期间可见
  splash.setAlwaysOnTop(true, 'screen-saver')

  const htmlPath = join(app.getAppPath(), 'assets', 'splash', 'splash.html')
  void splash.loadFile(htmlPath).catch(() => {
    // 加载失败静默跳过（R2 缓解：绝不阻塞主窗口）
  })

  splash.once('ready-to-show', () => {
    if (!splash.isDestroyed()) {
      splash.show()
    }
  })

  return splash
}

/**
 * 关闭 splash。幂等：重复调用/窗口已销毁均安全。
 */
export function closeSplash(splash: BrowserWindow | null | undefined): void {
  if (splash && !splash.isDestroyed()) {
    splash.close()
  }
}
