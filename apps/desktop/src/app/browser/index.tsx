import {
  BrowserPanel,
  browserBackPrompt,
  browserNavigatePrompt,
  browserRefreshPrompt,
  browserSnapshotPrompt,
  submitBrowserPrompt
} from './BrowserPanel'

export {
  BrowserPanel,
  browserBackPrompt,
  browserNavigatePrompt,
  browserRefreshPrompt,
  browserSnapshotPrompt,
  submitBrowserPrompt
}

/** The full-page workspace view: the agent browser panel with the default
 *  prompt.submit door wired in. */
export function BrowserView() {
  return <BrowserPanel />
}
