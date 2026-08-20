/**
 * Visual snapshot helper -- the E6.1 render-and-verify screenshot GATE.
 *
 * Q3 ruling (2026-08-08): screenshot assertions are a HARD gate. A mismatch --
 * or a MISSING baseline -- FAILS the test suite; a visual regression is never
 * silently reported. Baselines are committed PNGs under e2e/visual-baselines/
 * (a tracked directory; the repo-level `*-snapshots/` ignore does not apply).
 *
 * Regeneration: after an intended UI change run
 *   npx playwright test e2e/preview-verify.spec.ts --update-snapshots
 * and COMMIT the new PNGs. preview-baseline-audit.mjs drives the same flag
 * when a pinned renderer version drifts (D5 version linkage).
 *
 * The actual screenshot is always written to the test output dir so CI
 * artifacts include every screenshot; on mismatch this helper also writes
 * expected and diff images:
 *   <name>-actual.png, <name>-expected.png, <name>-diff.png
 */
import fs from 'node:fs'
import path from 'node:path'

import { type ElectronApplication, type Page, expect, test } from '@playwright/test'

/** Fixed window dimensions for visual regression screenshots. */
export const VISUAL_WINDOW_WIDTH = 1220
export const VISUAL_WINDOW_HEIGHT = 800

/** Committed baseline directory (apps/desktop/e2e/visual-baselines). */
export const VISUAL_BASELINE_DIR = path.resolve(import.meta.dirname, 'visual-baselines')

/** Maximum tolerated pixel mismatch ratio before the hard gate fails. */
export const VISUAL_MAX_MISMATCH_RATIO = 0.01

export interface VisualSnapshotOptions {
  /** Snapshot name -- defaults to the test title. */
  name?: string
  /** Full page screenshot vs. viewport-only (default). */
  fullPage?: boolean
  /** Timeout in ms. */
  timeout?: number
  /** The Electron app handle -- used to size and decode screenshots. */
  app: ElectronApplication
}

/**
 * Force the Electron window to a fixed size so screenshots are comparable
 * across runs and CI environments.  Window managers (Hyprland, etc.) may
 * auto-tile or resize windows after launch; calling this right before the
 * screenshot ensures the viewport is always the expected size.
 */
async function forceFixedSize(app: ElectronApplication): Promise<void> {
  await app.evaluate(({ BrowserWindow }, { width, height }) => {
    const win = BrowserWindow.getAllWindows()[0]

    if (win) {
      win.unmaximize()
      // setMinimumSize must be <= the target, otherwise setSize is clamped.
      win.setMinimumSize(width, height)
      win.setSize(width, height, false)
      win.setBounds({ x: 0, y: 0, width, height })
    }
  }, { width: VISUAL_WINDOW_WIDTH, height: VISUAL_WINDOW_HEIGHT })
}

/**
 * Take a screenshot and compare it against the committed baseline.
 *
 * HARD GATE (Q3): when a baseline is missing, or when more than
 * VISUAL_MAX_MISMATCH_RATIO (1%) of pixels differ, the test FAILS. The only
 * way to refresh a baseline is --update-snapshots (which rewrites the PNG in
 * e2e/visual-baselines/ and expects it to be committed).
 */
export async function expectVisualSnapshot(
  page: Page,
  options: VisualSnapshotOptions,
): Promise<void> {
  const { name, fullPage = false, timeout = 30_000, app } = options

  // Force the window to a fixed size right before the screenshot so it's
  // always comparable, regardless of WM resizing during the test.
  await forceFixedSize(app)
  // Give the renderer a moment to relayout after the resize.
  await page.waitForTimeout(500)

  const snapshotName = name ? (name.endsWith('.png') ? name : `${name}.png`) : undefined
  const outputName = (snapshotName ?? 'snapshot.png').replace(/\.png$/, '')
  const baselinePath = path.join(VISUAL_BASELINE_DIR, snapshotName ?? `${outputName}.png`)
  const info = test.info()
  const actual = await page.screenshot({ animations: 'disabled', caret: 'hide', fullPage, timeout })

  // Always write the actual screenshot to the output dir so CI artifacts
  // include every screenshot -- not just the ones that diffed.
  fs.writeFileSync(info.outputPath(`${outputName}-actual.png`), actual)

  // Regeneration path (--update-snapshots / 'changed' / 'missing'): write the
  // baseline into the TRACKED directory. The caller commits the PNGs.
  if (info.config.updateSnapshots !== 'none') {
    fs.mkdirSync(path.dirname(baselinePath), { recursive: true })
    fs.writeFileSync(baselinePath, actual)
    console.log(`[visual-baseline] updated ${baselinePath}`)
    return
  }

  // Hard gate (Q3): a missing baseline is a FAILURE -- the visual gate must
  // not silently pass just because there is nothing to compare against.
  expect(
    fs.existsSync(baselinePath),
    `[visual-gate] baseline missing: ${baselinePath} -- generate it with 'npx playwright test e2e/preview-verify.spec.ts --update-snapshots' and commit the PNG (Q3: baselines are tracked)`,
  ).toBe(true)

  const expected = fs.readFileSync(baselinePath)
  const comparison = await app.evaluate(
    ({ nativeImage }, images) => {
      const actualImage = nativeImage.createFromBuffer(Buffer.from(images.actual, 'base64'))
      const expectedImage = nativeImage.createFromBuffer(Buffer.from(images.expected, 'base64'))
      const actualSize = actualImage.getSize()
      const expectedSize = expectedImage.getSize()

      if (actualSize.width !== expectedSize.width || actualSize.height !== expectedSize.height) {
        return { mismatchRatio: 1, diff: images.actual }
      }

      const actualPixels = actualImage.toBitmap()
      const expectedPixels = expectedImage.toBitmap()
      const diffPixels = Buffer.alloc(actualPixels.length)
      let mismatched = 0

      for (let i = 0; i < actualPixels.length; i += 4) {
        const different =
          Math.abs(actualPixels[i] - expectedPixels[i]) > 51 ||
          Math.abs(actualPixels[i + 1] - expectedPixels[i + 1]) > 51 ||
          Math.abs(actualPixels[i + 2] - expectedPixels[i + 2]) > 51 ||
          Math.abs(actualPixels[i + 3] - expectedPixels[i + 3]) > 51

        if (different) {
          mismatched++
          diffPixels[i + 2] = 255
        }
        diffPixels[i + 3] = 255
      }

      return {
        mismatchRatio: mismatched / (actualPixels.length / 4),
        diff: nativeImage.createFromBitmap(diffPixels, actualSize).toPNG().toString('base64'),
      }
    },
    { actual: actual.toString('base64'), expected: expected.toString('base64') },
  )

  if (comparison.mismatchRatio <= VISUAL_MAX_MISMATCH_RATIO) {
    return
  }

  fs.writeFileSync(info.outputPath(`${outputName}-expected.png`), expected)
  fs.writeFileSync(info.outputPath(`${outputName}-diff.png`), Buffer.from(comparison.diff, 'base64'))

  // Hard gate (Q3): a visual regression FAILS the suite -- no silent soft
  // warning. Diff artifacts are kept for diagnosis; --update-snapshots + a
  // committed baseline is the only way to move forward.
  expect(
    comparison.mismatchRatio,
    `[visual-gate] ${name ?? '(unnamed)'} visual regression: ${(comparison.mismatchRatio * 100).toFixed(2)}% of pixels differ (> ${VISUAL_MAX_MISMATCH_RATIO * 100}%). actual/expected/diff written under the test output dir. If the change is intended, run --update-snapshots and commit the new baseline.`,
  ).toBeLessThanOrEqual(VISUAL_MAX_MISMATCH_RATIO)
}
