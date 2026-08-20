// @ts-check

import { mountProjectRooms } from './project-room-manager.mjs'

export const ADMIN_ROUTE = '/admin/'
export const ADMIN_CAPABILITIES_ROUTE = '/admin/capabilities'
export const ADMIN_CRON_ROUTE = '/admin/cron'
export const ADMIN_MESSAGING_ROUTE = '/admin/messaging'
export const ADMIN_AGENTS_ROUTE = '/admin/agents'
export const ADMIN_EMPLOYEES_ROUTE = '/admin/employees'
export const ADMIN_CUSTOMERS_ROUTE = '/admin/customers'
export const ADMIN_INSTANCES_ROUTE = '/admin/instances'
export const ADMIN_APPROVALS_ROUTE = '/admin/approvals'
export const ADMIN_REPORTS_ROUTE = '/admin/reports'
export const ADMIN_WEBHOOKS_ROUTE = '/admin/webhooks'
export const ADMIN_PROFILES_ROUTE = '/admin/profiles'
export const ADMIN_PROVIDERS_ROUTE = '/admin/providers'
export const ADMIN_AUDIT_ROUTE = '/admin/audit'
export const ADMIN_COMMAND_CENTER_ROUTE = '/admin/command-center'
export const ADMIN_SKILLS_ROUTE = '/admin/skills'
export const ADMIN_MCP_ROUTE = '/admin/mcp'
export const ADMIN_BILLING_ROUTE = '/admin/billing'
export const ADMIN_UPDATES_ROUTE = '/admin/updates'
export const ADMIN_TERMINAL_ROUTE = '/admin/terminal'
export const ADMIN_BROWSER_ROUTE = '/admin/browser'
export const ADMIN_ARTIFACTS_ROUTE = '/admin/artifacts'
export const ADMIN_KANBAN_ROUTE = '/admin/kanban'
export const ADMIN_ROOMS_ROUTE = '/admin/rooms'
export const ADMIN_CREW_ROUTE = '/admin/crew'

/**
 * @typedef {'empty' | 'error' | 'loading' | 'ready' | 'recovery'} ProfileHealthViewKind
 * @typedef {{ action: 'none' | 'retry' | 'select-profile' | 'wait', kind: ProfileHealthViewKind, message: string }} ProfileHealthViewModel
 * @typedef {{ ok: true, value: { availability: string, freshness: { sequence: number }, health: { gatewayReadiness: string, runtimeReadiness: string }, profile: { state: string } } }} ProjectionSuccess
 */

/** @param {string} pathname */
export function resolveAdminRoute(pathname) {
  if (pathname === ADMIN_ARTIFACTS_ROUTE) return { entry: 'control-center', path: ADMIN_ARTIFACTS_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_KANBAN_ROUTE) return { entry: 'control-center', path: ADMIN_KANBAN_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_ROOMS_ROUTE) return { entry: 'control-center', path: ADMIN_ROOMS_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_CREW_ROUTE) return { entry: 'control-center', path: ADMIN_CREW_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_BROWSER_ROUTE) return { entry: 'control-center', path: ADMIN_BROWSER_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_TERMINAL_ROUTE) return { entry: 'control-center', path: ADMIN_TERMINAL_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_UPDATES_ROUTE) return { entry: 'control-center', path: ADMIN_UPDATES_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_BILLING_ROUTE) return { entry: 'control-center', path: ADMIN_BILLING_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_MCP_ROUTE) return { entry: 'control-center', path: ADMIN_MCP_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_SKILLS_ROUTE) return { entry: 'control-center', path: ADMIN_SKILLS_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_COMMAND_CENTER_ROUTE) return { entry: 'control-center', path: ADMIN_COMMAND_CENTER_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_AUDIT_ROUTE) return { entry: 'control-center', path: ADMIN_AUDIT_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_PROVIDERS_ROUTE) return { entry: 'control-center', path: ADMIN_PROVIDERS_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_PROFILES_ROUTE) return { entry: 'control-center', path: ADMIN_PROFILES_ROUTE, surface: 'control-center' }
  if (pathname === ADMIN_WEBHOOKS_ROUTE) {
    return { entry: 'control-center', path: ADMIN_WEBHOOKS_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_AGENTS_ROUTE) {
    return { entry: 'control-center', path: ADMIN_AGENTS_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_EMPLOYEES_ROUTE) {
    return { entry: 'control-center', path: ADMIN_EMPLOYEES_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_CUSTOMERS_ROUTE) {
    return { entry: 'control-center', path: ADMIN_CUSTOMERS_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_INSTANCES_ROUTE) {
    return { entry: 'control-center', path: ADMIN_INSTANCES_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_APPROVALS_ROUTE) {
    return { entry: 'control-center', path: ADMIN_APPROVALS_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_REPORTS_ROUTE) {
    return { entry: 'control-center', path: ADMIN_REPORTS_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_MESSAGING_ROUTE) {
    return { entry: 'control-center', path: ADMIN_MESSAGING_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_CRON_ROUTE) {
    return { entry: 'control-center', path: ADMIN_CRON_ROUTE, surface: 'control-center' }
  }
  if (pathname === ADMIN_CAPABILITIES_ROUTE) {
    return { entry: 'control-center', path: ADMIN_CAPABILITIES_ROUTE, surface: 'control-center' }
  }
  if (pathname === '/admin' || pathname === ADMIN_ROUTE) {
    return { entry: 'control-center', path: ADMIN_ROUTE, surface: 'control-center' }
  }
  return null
}

/** @typedef {'error' | 'loading' | 'progress' | 'ready' | 'recovery'} ArtifactsViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: ArtifactsViewKind, message: string }} ArtifactsViewModel */

/** @param {unknown} projectionResult @returns {ArtifactsViewModel} */
export function buildArtifactsViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking artifact readiness.' }
  if (!isArtifactsSuccess(projectionResult)) return { action: 'retry', kind: 'error', message: 'Artifact review is unavailable.' }
  const artifacts = projectionResult.value.artifacts
  if (artifacts.readiness === 'failed' || artifacts.readiness === 'unavailable' || artifacts.state === 'failed') return { action: 'retry', kind: 'error', message: 'Artifact review is unavailable.' }
  if (artifacts.readiness === 'pending' || artifacts.state === 'loading') return { action: 'wait', kind: 'progress', message: 'Artifact review is loading.' }
  if (artifacts.state === 'reviewing') return { action: 'wait', kind: 'progress', message: 'Artifact review is active.' }
  if (artifacts.state === 'recovering') return { action: 'wait', kind: 'recovery', message: 'Artifact review is recovering.' }
  if (artifacts.readiness === 'recovered' || artifacts.state === 'recovered') return { action: 'none', kind: 'recovery', message: 'Artifact review recovered.' }
  return { action: 'none', kind: 'ready', message: 'Artifact review is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { artifacts: { readiness: string, artifactId: string, sessionId: string, state: string, progress: number, kind: string, sizeBucket: string, errorCode: string } } }} */
function isArtifactsSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !isObject(value.value.artifacts)) return false
  const artifacts = value.value.artifacts
  return typeof artifacts.readiness === 'string' && typeof artifacts.artifactId === 'string' && typeof artifacts.sessionId === 'string' && typeof artifacts.state === 'string' && typeof artifacts.progress === 'number' && typeof artifacts.kind === 'string' && typeof artifacts.sizeBucket === 'string' && typeof artifacts.errorCode === 'string'
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminArtifacts(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildArtifactsViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-artifacts'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-artifacts-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-artifacts-title'; heading.textContent = 'Artifacts'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'ready' || view.kind === 'progress' || view.kind === 'recovery') && isArtifactsSuccess(projectionResult)) { const list = document.createElement('ul'); for (const text of [`Artifact: ${projectionResult.value.artifacts.artifactId}`, `State: ${projectionResult.value.artifacts.state}`, `Size: ${projectionResult.value.artifacts.sizeBucket}`]) { const item = document.createElement('li'); item.textContent = text; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'error' | 'loading' | 'progress' | 'ready' | 'recovery'} BrowserViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: BrowserViewKind, message: string }} BrowserViewModel */

/** @param {unknown} projectionResult @returns {BrowserViewModel} */
export function buildBrowserViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking browser readiness.' }
  if (!isBrowserSuccess(projectionResult)) return { action: 'retry', kind: 'error', message: 'Browser session is unavailable.' }
  const browser = projectionResult.value.browser
  if (browser.readiness === 'failed' || browser.readiness === 'unavailable' || browser.state === 'failed') return { action: 'retry', kind: 'error', message: 'Browser session is unavailable.' }
  if (browser.readiness === 'pending' || browser.state === 'starting') return { action: 'wait', kind: 'progress', message: 'Browser session is starting.' }
  if (browser.state === 'navigating') return { action: 'wait', kind: 'progress', message: 'Browser session is active.' }
  if (browser.state === 'recovering') return { action: 'wait', kind: 'recovery', message: 'Browser session is recovering.' }
  if (browser.readiness === 'recovered' || browser.state === 'recovered') return { action: 'none', kind: 'recovery', message: 'Browser session recovered.' }
  return { action: 'none', kind: 'ready', message: 'Browser session is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { browser: { readiness: string, sessionId: string, state: string, progress: number, errorCode: string } } }} */
function isBrowserSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !isObject(value.value.browser)) return false
  const browser = value.value.browser
  return typeof browser.readiness === 'string' && typeof browser.sessionId === 'string' && typeof browser.state === 'string' && typeof browser.progress === 'number' && typeof browser.errorCode === 'string'
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminBrowser(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildBrowserViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-browser'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-browser-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-browser-title'; heading.textContent = 'Browser'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'ready' || view.kind === 'progress' || view.kind === 'recovery') && isBrowserSuccess(projectionResult)) { const list = document.createElement('ul'); for (const text of [`Session: ${projectionResult.value.browser.sessionId}`, `State: ${projectionResult.value.browser.state}`, `Progress: ${String(projectionResult.value.browser.progress)}%`]) { const item = document.createElement('li'); item.textContent = text; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'error' | 'loading' | 'progress' | 'ready' | 'recovery'} TerminalViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: TerminalViewKind, message: string }} TerminalViewModel */

/** @param {unknown} projectionResult @returns {TerminalViewModel} */
export function buildTerminalViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking terminal readiness.' }
  if (!isTerminalSuccess(projectionResult)) return { action: 'retry', kind: 'error', message: 'Terminal session is unavailable.' }
  const terminal = projectionResult.value.terminal
  if (terminal.readiness === 'failed' || terminal.readiness === 'unavailable' || terminal.state === 'failed') return { action: 'retry', kind: 'error', message: 'Terminal session is unavailable.' }
  if (terminal.readiness === 'pending' || terminal.state === 'starting') return { action: 'wait', kind: 'progress', message: 'Terminal session is starting.' }
  if (terminal.state === 'running') return { action: 'wait', kind: 'progress', message: 'Terminal session is active.' }
  if (terminal.state === 'recovering') return { action: 'wait', kind: 'recovery', message: 'Terminal session is recovering.' }
  if (terminal.readiness === 'recovered' || terminal.state === 'recovered') return { action: 'none', kind: 'recovery', message: 'Terminal session recovered.' }
  return { action: 'none', kind: 'ready', message: 'Terminal session is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { terminal: { readiness: string, sessionId: string, state: string, progress: number, errorCode: string } } }} */
function isTerminalSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !isObject(value.value.terminal)) return false
  const terminal = value.value.terminal
  return typeof terminal.readiness === 'string' && typeof terminal.sessionId === 'string' && typeof terminal.state === 'string' && typeof terminal.progress === 'number' && typeof terminal.errorCode === 'string'
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminTerminal(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildTerminalViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-terminal'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-terminal-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-terminal-title'; heading.textContent = 'Terminal'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'ready' || view.kind === 'progress' || view.kind === 'recovery') && isTerminalSuccess(projectionResult)) { const list = document.createElement('ul'); for (const text of [`Session: ${projectionResult.value.terminal.sessionId}`, `State: ${projectionResult.value.terminal.state}`, `Progress: ${String(projectionResult.value.terminal.progress)}%`]) { const item = document.createElement('li'); item.textContent = text; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'available' | 'current' | 'failure' | 'loading' | 'recovery' | 'repair' | 'rollback' | 'success' | 'update'} UpdatesViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: UpdatesViewKind, message: string }} UpdatesViewModel */

/** @param {unknown} projectionResult @returns {UpdatesViewModel} */
export function buildUpdatesViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking updates.' }
  if (!isUpdatesSuccess(projectionResult)) return { action: 'retry', kind: 'failure', message: 'Update status is unavailable.' }
  const value = projectionResult.value
  const status = value.operation.status
  if (status === 'update-in-progress') return { action: 'wait', kind: 'update', message: 'Update is in progress.' }
  if (status === 'update-success') return { action: 'none', kind: 'success', message: 'Update completed successfully.' }
  if (status === 'update-failure') return { action: 'retry', kind: 'failure', message: 'Update failed.' }
  if (status === 'repair-pending') return { action: 'wait', kind: 'repair', message: 'Repair is pending.' }
  if (status === 'repair-success') return { action: 'none', kind: 'recovery', message: 'Repair completed successfully.' }
  if (status === 'repair-failure') return { action: 'retry', kind: 'failure', message: 'Repair failed.' }
  if (status === 'rollback-pending') return { action: 'wait', kind: 'rollback', message: 'Rollback is pending.' }
  if (status === 'rollback-success') return { action: 'none', kind: 'recovery', message: 'Rollback completed successfully.' }
  if (status === 'rollback-failure') return { action: 'retry', kind: 'failure', message: 'Rollback failed.' }
  if (status === 'recovery') return { action: 'none', kind: 'recovery', message: 'Update service recovered.' }
  if (value.current.version !== value.available.version) return { action: 'none', kind: 'available', message: 'An update is available.' }
  return { action: 'none', kind: 'current', message: 'System is up to date.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { current: { version: string, summary: string }, available: { version: string, summary: string }, lastKnownGood: { version: string, summary: string }, operation: { status: string, progress: number, summary: string } } }} */
function isUpdatesSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value)) return false
  const projection = value.value
  return [projection.current, projection.available, projection.lastKnownGood].every(section => isObject(section) && typeof section.version === 'string' && typeof section.summary === 'string') && isObject(projection.operation) && typeof projection.operation.status === 'string' && typeof projection.operation.progress === 'number' && typeof projection.operation.summary === 'string'
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminUpdates(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildUpdatesViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-updates'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-updates-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-updates-title'; heading.textContent = 'Updates'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'current' || view.kind === 'available' || view.kind === 'success' || view.kind === 'recovery') && isUpdatesSuccess(projectionResult)) { const list = document.createElement('ul'); for (const text of [`Current: ${projectionResult.value.current.version}`, `Available: ${projectionResult.value.available.version}`, `Last known good: ${projectionResult.value.lastKnownGood.version}`]) { const item = document.createElement('li'); item.textContent = text; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'ambiguous' | 'auto-reload' | 'balance' | 'cancel' | 'confirmation' | 'empty' | 'failure' | 'loading' | 'overview' | 'portal' | 'recovery' | 'retry' | 'success' | 'usage'} BillingViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: BillingViewKind, message: string }} BillingViewModel */

/** @param {unknown} projectionResult @returns {BillingViewModel} */
export function buildBillingViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking billing.' }
  if (!isBillingSuccess(projectionResult)) { if (projectionErrorCode(projectionResult) === 'PORTAL_FALLBACK') return { action: 'none', kind: 'portal', message: 'Continue in the billing portal.' }; return { action: 'retry', kind: 'failure', message: 'Billing data is unavailable.' } }
  const value = projectionResult.value
  if ([value.plan, value.usage, value.balance].some(section => section.status === 'empty')) return { action: 'none', kind: 'empty', message: 'No billing data is available.' }
  const status = value.settlement.status
  if (status === 'balance') return { action: 'none', kind: 'balance', message: 'Balance summary is ready.' }
  if (status === 'usage') return { action: 'none', kind: 'usage', message: 'Usage summary is ready.' }
  if (status === 'auto-reload') return { action: 'wait', kind: 'auto-reload', message: 'Auto-reload confirmation is pending.' }
  if (status === 'confirmation') return { action: 'wait', kind: 'confirmation', message: 'Settlement confirmation is pending.' }
  if (status === 'success') return { action: 'none', kind: 'success', message: 'Settlement succeeded.' }
  if (status === 'refusal') return { action: 'retry', kind: 'failure', message: 'Settlement was refused.' }
  if (status === 'ambiguous') return { action: 'retry', kind: 'ambiguous', message: 'Settlement status is ambiguous.' }
  if (status === 'retrying') return { action: 'wait', kind: 'retry', message: 'Retrying settlement.' }
  if (status === 'cancelled') return { action: 'retry', kind: 'cancel', message: 'Settlement was cancelled.' }
  if (status === 'portal') return { action: 'none', kind: 'portal', message: 'Continue in the billing portal.' }
  if (status === 'recovered') return { action: 'none', kind: 'recovery', message: 'Billing settlement recovered.' }
  return { action: 'none', kind: 'overview', message: 'Billing overview is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { plan: { status: string, summary: string }, usage: { status: string, summary: string }, balance: { status: string, amount: string, currency: string }, settlement: { status: string, idempotencyStatus: string } } }} */
function isBillingSuccess(value) { if (!isObject(value) || value.ok !== true || !isObject(value.value)) return false; const projection = value.value; return isObject(projection.plan) && typeof projection.plan.status === 'string' && typeof projection.plan.summary === 'string' && isObject(projection.usage) && typeof projection.usage.status === 'string' && typeof projection.usage.summary === 'string' && isObject(projection.balance) && typeof projection.balance.status === 'string' && typeof projection.balance.amount === 'string' && typeof projection.balance.currency === 'string' && isObject(projection.settlement) && typeof projection.settlement.status === 'string' && typeof projection.settlement.idempotencyStatus === 'string' }

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminBilling(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildBillingViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-billing'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-billing-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-billing-title'; heading.textContent = 'Billing'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'overview' || view.kind === 'recovery' || view.kind === 'success') && isBillingSuccess(projectionResult)) { const list = document.createElement('ul'); for (const text of [`Plan: ${projectionResult.value.plan.summary}`, `Usage: ${projectionResult.value.usage.summary}`, `Balance: ${projectionResult.value.balance.amount} ${projectionResult.value.balance.currency}`]) { const item = document.createElement('li'); item.textContent = text; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'disconnect' | 'empty' | 'failure' | 'list' | 'loading' | 'recovery' | 'reload' | 'unavailable'} McpViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: McpViewKind, message: string }} McpViewModel */

/** @param {unknown} projectionResult @returns {McpViewModel} */
export function buildMcpViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking MCP servers.' }
  if (!isMcpSuccess(projectionResult)) { const code = projectionErrorCode(projectionResult); if (code === 'MCP_UNAVAILABLE') return { action: 'retry', kind: 'unavailable', message: 'MCP server is unavailable.' }; return { action: 'retry', kind: 'failure', message: 'MCP connection failed.' } }
  if (projectionResult.value.servers.length === 0) return { action: 'none', kind: 'empty', message: 'No MCP servers are configured.' }
  const servers = projectionResult.value.servers
  if (servers.some(server => server.status === 'loading')) return { action: 'wait', kind: 'loading', message: 'Checking MCP servers.' }
  if (servers.some(server => server.status === 'unavailable')) return { action: 'retry', kind: 'unavailable', message: 'MCP server is unavailable.' }
  if (servers.some(server => server.status === 'disconnected')) return { action: 'retry', kind: 'disconnect', message: 'MCP server is disconnected.' }
  if (servers.some(server => server.status === 'reloading')) return { action: 'wait', kind: 'reload', message: 'Reloading MCP servers.' }
  if (servers.some(server => server.status === 'failed')) return { action: 'retry', kind: 'failure', message: 'MCP connection failed.' }
  if (servers.some(server => server.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'MCP connection recovered.' }
  return { action: 'none', kind: 'list', message: 'MCP servers are connected.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { servers: Array<{ id: string, label: string, status: string, capabilitySummary: string }> } }} */
function isMcpSuccess(value) { if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.servers)) return false; return value.value.servers.every(server => isObject(server) && typeof server.id === 'string' && typeof server.label === 'string' && typeof server.status === 'string' && typeof server.capabilitySummary === 'string') }

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminMcp(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildMcpViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-mcp'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-mcp-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-mcp-title'; heading.textContent = 'MCP servers'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'list' || view.kind === 'recovery') && isMcpSuccess(projectionResult)) { const list = document.createElement('ul'); for (const server of projectionResult.value.servers) { const item = document.createElement('li'); item.textContent = `${server.label}: ${server.status} (${server.capabilitySummary})`; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'empty' | 'list' | 'loading' | 'provenance-invalid' | 'recovery' | 'reload' | 'unavailable'} SkillsViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: SkillsViewKind, message: string }} SkillsViewModel */

/** @param {unknown} projectionResult @returns {SkillsViewModel} */
export function buildSkillsViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking skills and toolsets.' }
  if (!isSkillsSuccess(projectionResult)) { const code = projectionErrorCode(projectionResult); if (code === 'PROVENANCE_INVALID') return { action: 'retry', kind: 'provenance-invalid', message: 'Skill provenance is invalid.' }; return { action: 'retry', kind: 'unavailable', message: 'Skills and toolsets are unavailable.' } }
  if (projectionResult.value.skills.length === 0) return { action: 'none', kind: 'empty', message: 'No skills or toolsets are available.' }
  const skills = projectionResult.value.skills
  if (skills.some(skill => skill.status === 'provenance-invalid')) return { action: 'retry', kind: 'provenance-invalid', message: 'Skill provenance is invalid.' }
  if (skills.some(skill => skill.status === 'loading')) return { action: 'wait', kind: 'loading', message: 'Checking skills and toolsets.' }
  if (skills.some(skill => skill.status === 'reloading')) return { action: 'wait', kind: 'reload', message: 'Reloading skills and toolsets.' }
  if (skills.some(skill => skill.status === 'unavailable')) return { action: 'retry', kind: 'unavailable', message: 'Skills and toolsets are unavailable.' }
  if (skills.some(skill => skill.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Skills and toolsets recovered.' }
  return { action: 'none', kind: 'list', message: 'Skills and toolsets are ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { skills: Array<{ id: string, label: string, status: string, sourceSummary: string }> } }} */
function isSkillsSuccess(value) { if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.skills)) return false; return value.value.skills.every(skill => isObject(skill) && typeof skill.id === 'string' && typeof skill.label === 'string' && typeof skill.status === 'string' && typeof skill.sourceSummary === 'string') }

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminSkills(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildSkillsViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-skills'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-skills-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-skills-title'; heading.textContent = 'Skills and toolsets'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'list' || view.kind === 'recovery') && isSkillsSuccess(projectionResult)) { const list = document.createElement('ul'); for (const skill of projectionResult.value.skills) { const item = document.createElement('li'); item.textContent = `${skill.label}: ${skill.status} (${skill.sourceSummary})`; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'empty' | 'error' | 'loading' | 'ready' | 'recovery' | 'retry'} CommandCenterViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: CommandCenterViewKind, message: string }} CommandCenterViewModel */

/** @param {unknown} projectionResult @returns {CommandCenterViewModel} */
export function buildCommandCenterViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking command center.' }
  if (!isCommandCenterSuccess(projectionResult)) return { action: 'retry', kind: 'error', message: 'Command center data is unavailable.' }
  const sections = [projectionResult.value.system, projectionResult.value.usage, projectionResult.value.logs, projectionResult.value.maintenance]
  if (sections.some(section => section.status === 'empty')) return { action: 'none', kind: 'empty', message: 'No command center data is available.' }
  if (sections.some(section => section.status === 'failed' || section.status === 'unavailable')) return { action: 'retry', kind: 'error', message: 'Command center data is unavailable.' }
  if (sections.some(section => section.status === 'pending')) return { action: 'wait', kind: 'loading', message: 'Checking command center.' }
  if (sections.some(section => section.status === 'retrying')) return { action: 'wait', kind: 'retry', message: 'Retrying command center data.' }
  if (sections.some(section => section.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Command center data recovered.' }
  return { action: 'none', kind: 'ready', message: 'Command center is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { system: { status: string, summary: string }, usage: { status: string, summary: string }, logs: { status: string, summary: string }, maintenance: { status: string, summary: string } } }} */
function isCommandCenterSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value)) return false
  const projection = value.value
  return ['system', 'usage', 'logs', 'maintenance'].every(key => {
    const section = projection[key]
    return isObject(section) && typeof section.status === 'string' && typeof section.summary === 'string'
  })
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminCommandCenter(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildCommandCenterViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-command-center'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-command-center-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-command-center-title'; heading.textContent = 'Command center'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'ready' || view.kind === 'recovery') && isCommandCenterSuccess(projectionResult)) {
    const list = document.createElement('ul')
    const projection = projectionResult.value
    for (const key of /** @type {const} */ (['system', 'usage', 'logs', 'maintenance'])) {
      const item = document.createElement('li')
      const sectionData = projection[key]
      item.textContent = `${key}: ${sectionData.summary}`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'detail' | 'empty' | 'fail' | 'list' | 'loading' | 'recovery' | 'retry' | 'stale' | 'verification-pending'} AuditViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: AuditViewKind, message: string }} AuditViewModel */

/** @param {unknown} projectionResult @param {{ detailReceiptId?: string }} [options] @returns {AuditViewModel} */
export function buildAuditViewModel(projectionResult, { detailReceiptId } = {}) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking audit receipts.' }
  if (!isAuditSuccess(projectionResult)) { const code = projectionErrorCode(projectionResult); if (code === 'STALE_RECEIPT') return { action: 'retry', kind: 'stale', message: 'Receipt verification is stale.' }; return { action: 'retry', kind: code === 'VERIFICATION_FAILED' ? 'fail' : 'fail', message: 'Receipt verification failed.' } }
  if (projectionResult.value.receipts.length === 0) return { action: 'none', kind: 'empty', message: 'No audit receipts are available.' }
  const receipts = projectionResult.value.receipts
  if (detailReceiptId && receipts.some(receipt => receipt.id === detailReceiptId)) return { action: 'none', kind: 'detail', message: 'Audit receipt detail is ready.' }
  if (receipts.some(receipt => receipt.status === 'pending')) return { action: 'wait', kind: 'verification-pending', message: 'Verification is pending.' }
  if (receipts.some(receipt => receipt.status === 'fail')) return { action: 'retry', kind: 'fail', message: 'Receipt verification failed.' }
  if (receipts.some(receipt => receipt.status === 'stale')) return { action: 'retry', kind: 'stale', message: 'Receipt verification is stale.' }
  if (receipts.some(receipt => receipt.status === 'retrying')) return { action: 'wait', kind: 'retry', message: 'Retrying receipt verification.' }
  if (receipts.some(receipt => receipt.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Receipt verification recovered.' }
  return { action: 'none', kind: 'list', message: 'Audit receipts are ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { receipts: Array<{ id: string, capability: string, status: string, timestampSummary: string, hashPrefix?: string }> } }} */
function isAuditSuccess(value) { if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.receipts)) return false; return value.value.receipts.every(receipt => isObject(receipt) && typeof receipt.id === 'string' && typeof receipt.capability === 'string' && typeof receipt.status === 'string' && typeof receipt.timestampSummary === 'string' && (receipt.hashPrefix === undefined || typeof receipt.hashPrefix === 'string')) }

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminAudit(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildAuditViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-audit'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-audit-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-audit-title'; heading.textContent = 'Audit receipts'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'list' || view.kind === 'detail' || view.kind === 'recovery') && isAuditSuccess(projectionResult)) { const list = document.createElement('ul'); for (const receipt of projectionResult.value.receipts) { const item = document.createElement('li'); item.textContent = `${receipt.capability}: ${receipt.status} (${receipt.timestampSummary})`; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'configured' | 'empty' | 'failure' | 'list' | 'loading' | 'recovery' | 'retry' | 'unavailable'} ProvidersViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: ProvidersViewKind, message: string }} ProvidersViewModel */

/** @param {unknown} projectionResult @returns {ProvidersViewModel} */
export function buildProvidersViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking providers.' }
  if (!isProvidersSuccess(projectionResult)) { const code = projectionErrorCode(projectionResult); if (code === 'PROVIDER_UNAVAILABLE') return { action: 'retry', kind: 'unavailable', message: 'Provider is unavailable.' }; return { action: 'retry', kind: 'failure', message: 'Provider health check failed.' } }
  if (projectionResult.value.providers.length === 0) return { action: 'none', kind: 'empty', message: 'No providers are configured.' }
  const providers = projectionResult.value.providers
  if (providers.some(provider => provider.status === 'pending')) return { action: 'wait', kind: 'loading', message: 'Checking providers.' }
  if (providers.some(provider => provider.status === 'unavailable')) return { action: 'retry', kind: 'unavailable', message: 'Provider is unavailable.' }
  if (providers.some(provider => provider.status === 'failed')) return { action: 'retry', kind: 'failure', message: 'Provider health check failed.' }
  if (providers.some(provider => provider.status === 'retrying')) return { action: 'wait', kind: 'retry', message: 'Retrying provider health check.' }
  if (providers.some(provider => provider.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Provider health recovered.' }
  return { action: 'none', kind: 'configured', message: 'Providers are configured.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { providers: Array<{ id: string, label: string, status: string, modelLabel: string, healthSummary: string }> } }} */
function isProvidersSuccess(value) { if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.providers)) return false; return value.value.providers.every(provider => isObject(provider) && typeof provider.id === 'string' && typeof provider.label === 'string' && typeof provider.status === 'string' && typeof provider.modelLabel === 'string' && typeof provider.healthSummary === 'string') }

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminProviders(document, projectionResult) {
  const root = document.getElementById('control-center-root'); if (!root) return
  const view = buildProvidersViewModel(projectionResult); root.replaceChildren(); root.dataset.surface = 'control-center-providers'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-providers-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-providers-title'; heading.textContent = 'Providers'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'configured' || view.kind === 'recovery') && isProvidersSuccess(projectionResult)) { const list = document.createElement('ul'); for (const provider of projectionResult.value.providers) { const item = document.createElement('li'); item.textContent = `${provider.label}: ${provider.modelLabel} (${provider.healthSummary})`; list.append(item) } section.append(list) }
  root.append(section)
}

/** @typedef {'active-scope' | 'create' | 'create-invalid' | 'delete' | 'empty' | 'failed' | 'list' | 'loading' | 'recovery'} ProfilesViewKind */
/** @typedef {{ action: 'create' | 'none' | 'retry' | 'wait', kind: ProfilesViewKind, message: string }} ProfilesViewModel */

/** @param {unknown} projectionResult @returns {ProfilesViewModel} */
export function buildProfilesViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking profiles.' }
  if (!isProfilesSuccess(projectionResult)) {
    const code = projectionErrorCode(projectionResult)
    if (code === 'INVALID_PROFILE') return { action: 'retry', kind: 'create-invalid', message: 'Profile details are invalid.' }
    return { action: 'retry', kind: 'failed', message: 'Profile operation failed.' }
  }
  if (projectionResult.value.profiles.length === 0) return { action: 'create', kind: 'empty', message: 'No profiles are configured.' }
  const profiles = projectionResult.value.profiles
  if (profiles.some(profile => profile.status === 'creating')) return { action: 'wait', kind: 'create', message: 'Creating profile.' }
  if (profiles.some(profile => profile.status === 'create-invalid')) return { action: 'retry', kind: 'create-invalid', message: 'Profile details are invalid.' }
  if (profiles.some(profile => profile.status === 'create-failed')) return { action: 'retry', kind: 'failed', message: 'Profile operation failed.' }
  if (profiles.some(profile => profile.status === 'deleting')) return { action: 'wait', kind: 'delete', message: 'Deleting profile.' }
  if (profiles.some(profile => profile.status === 'switching')) return { action: 'wait', kind: 'recovery', message: 'Switching profile scope.' }
  if (profiles.some(profile => profile.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Profile scope recovered.' }
  if (profiles.some(profile => profile.isActive)) return { action: 'none', kind: 'active-scope', message: 'Active profile scope is selected.' }
  return { action: 'none', kind: 'list', message: 'Profiles are ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { profiles: Array<{ id: string, label: string, status: string, isActive: boolean }> } }} */
function isProfilesSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.profiles)) return false
  return value.value.profiles.every(profile => isObject(profile) && typeof profile.id === 'string' && typeof profile.label === 'string' && typeof profile.status === 'string' && typeof profile.isActive === 'boolean')
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminProfiles(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildProfilesViewModel(projectionResult)
  root.replaceChildren(); root.dataset.surface = 'control-center-profiles'; root.dataset.viewState = view.kind
  const section = document.createElement('section'); section.setAttribute('aria-labelledby', 'control-center-profiles-title')
  const heading = document.createElement('h1'); heading.id = 'control-center-profiles-title'; heading.textContent = 'Profiles'; section.append(heading)
  const message = document.createElement('p'); message.setAttribute('role', 'status'); message.textContent = view.message; section.append(message)
  if ((view.kind === 'list' || view.kind === 'active-scope' || view.kind === 'recovery') && isProfilesSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const profile of projectionResult.value.profiles) { const item = document.createElement('li'); item.textContent = `${profile.label}: ${profile.status}${profile.isActive ? ' (active)' : ''}`; list.append(item) }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'create' | 'empty' | 'failed' | 'invalid' | 'list' | 'loading' | 'recovery' | 'retry' | 'update' | 'delete'} WebhooksViewKind */
/** @typedef {{ action: 'create' | 'none' | 'retry' | 'wait', kind: WebhooksViewKind, message: string }} WebhooksViewModel */

/** @param {unknown} projectionResult @returns {WebhooksViewModel} */
export function buildWebhooksViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking webhooks.' }
  if (!isWebhooksSuccess(projectionResult)) {
    const code = projectionErrorCode(projectionResult)
    if (code === 'INVALID_WEBHOOK') return { action: 'retry', kind: 'invalid', message: 'Webhook configuration is invalid.' }
    if (code === 'OPERATION_FAILED') return { action: 'retry', kind: 'failed', message: 'Webhook operation failed.' }
    return { action: 'retry', kind: 'failed', message: 'Webhook operation failed.' }
  }
  if (projectionResult.value.webhooks.length === 0) return { action: 'create', kind: 'empty', message: 'No webhooks are configured.' }
  const webhooks = projectionResult.value.webhooks
  if (webhooks.some(webhook => webhook.status === 'creating')) return { action: 'wait', kind: 'create', message: 'Creating webhook.' }
  if (webhooks.some(webhook => webhook.status === 'updating')) return { action: 'wait', kind: 'update', message: 'Updating webhook.' }
  if (webhooks.some(webhook => webhook.status === 'deleting')) return { action: 'wait', kind: 'delete', message: 'Deleting webhook.' }
  if (webhooks.some(webhook => webhook.status === 'invalid')) return { action: 'retry', kind: 'invalid', message: 'Webhook configuration is invalid.' }
  if (webhooks.some(webhook => webhook.status === 'failed')) return { action: 'retry', kind: 'failed', message: 'Webhook operation failed.' }
  if (webhooks.some(webhook => webhook.status === 'retrying')) return { action: 'wait', kind: 'retry', message: 'Retrying webhook operation.' }
  if (webhooks.some(webhook => webhook.status === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Webhook operation recovered.' }
  return { action: 'none', kind: 'list', message: 'Webhooks are ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { webhooks: Array<{ id: string, label: string, status: string, eventSummary: string }> } }} */
function isWebhooksSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.webhooks)) return false
  return value.value.webhooks.every(webhook =>
    isObject(webhook) && typeof webhook.id === 'string' && typeof webhook.label === 'string' && typeof webhook.status === 'string' && typeof webhook.eventSummary === 'string'
  )
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminWebhooks(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildWebhooksViewModel(projectionResult)
  root.replaceChildren()
  root.dataset.surface = 'control-center-webhooks'
  root.dataset.viewState = view.kind
  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-webhooks-title')
  const heading = document.createElement('h1')
  heading.id = 'control-center-webhooks-title'
  heading.textContent = 'Webhooks'
  section.append(heading)
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)
  if ((view.kind === 'list' || view.kind === 'recovery') && isWebhooksSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const webhook of projectionResult.value.webhooks) {
      const item = document.createElement('li')
      item.textContent = `${webhook.label}: ${webhook.status} (${webhook.eventSummary})`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'empty' | 'error' | 'failed' | 'interrupted' | 'loading' | 'recovery' | 'retry' | 'running'} AgentsViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: AgentsViewKind, message: string }} AgentsViewModel */

/** @param {unknown} projectionResult @returns {AgentsViewModel} */
export function buildAgentsViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking agent tasks.' }
  if (!isAgentsSuccess(projectionResult)) return { action: 'retry', kind: 'error', message: 'Agent task data is unavailable.' }
  const tasks = projectionResult.value.tasks
  if (tasks.length === 0) return { action: 'none', kind: 'empty', message: 'No agent tasks are active.' }
  if (tasks.some(task => task.status === 'failed')) return { action: 'retry', kind: 'failed', message: 'An agent task failed.' }
  if (tasks.some(task => task.status === 'interrupted')) return { action: 'retry', kind: 'interrupted', message: 'An agent task was interrupted.' }
  if (tasks.some(task => task.status === 'reclaimed')) return { action: 'wait', kind: 'recovery', message: 'Agent tasks are being reconciled.' }
  if (tasks.every(task => task.status === 'reconciled')) return { action: 'none', kind: 'recovery', message: 'Agent tasks are reconciled.' }
  return { action: 'none', kind: 'running', message: 'Agent tasks are running.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { tasks: Array<{ id: string, label: string, status: string, parentId?: string, summary?: string }> } }} */
function isAgentsSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.tasks)) return false
  return value.value.tasks.every(task =>
    isObject(task) && typeof task.id === 'string' && typeof task.label === 'string' && typeof task.status === 'string' && (task.parentId === undefined || typeof task.parentId === 'string') && (task.summary === undefined || typeof task.summary === 'string')
  )
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminAgents(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildAgentsViewModel(projectionResult)
  root.replaceChildren()
  root.dataset.surface = 'control-center-agents'
  root.dataset.viewState = view.kind
  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-agents-title')
  const heading = document.createElement('h1')
  heading.id = 'control-center-agents-title'
  heading.textContent = 'Agent tasks'
  section.append(heading)
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)
  if ((view.kind === 'running' || view.kind === 'recovery') && isAgentsSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const task of projectionResult.value.tasks) {
      const item = document.createElement('li')
      item.textContent = `${task.label}: ${task.status}`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'delivery-failed' | 'empty' | 'error' | 'expiry' | 'list' | 'loading' | 'lockout' | 'malformed' | 'pairing-pending' | 'recovery' | 'retry'} MessagingViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: MessagingViewKind, message: string }} MessagingViewModel */

/** @param {unknown} projectionResult @returns {MessagingViewModel} */
export function buildMessagingViewModel(projectionResult) {
  if (projectionResult === null) return { action: 'wait', kind: 'loading', message: 'Checking messaging platforms.' }
  if (!isMessagingSuccess(projectionResult)) {
    const code = projectionErrorCode(projectionResult)
    if (code === 'MALFORMED_PAIRING') return { action: 'retry', kind: 'malformed', message: 'Pairing data is malformed.' }
    if (code === 'DELIVERY_FAILED') return { action: 'retry', kind: 'delivery-failed', message: 'Message delivery failed.' }
    return { action: 'retry', kind: 'error', message: 'Messaging platforms are unavailable.' }
  }
  if (projectionResult.value.platforms.length === 0) return { action: 'none', kind: 'empty', message: 'No messaging platforms are configured.' }
  const platforms = projectionResult.value.platforms
  if (platforms.some(platform => platform.pairing === 'pending')) return { action: 'wait', kind: 'pairing-pending', message: 'Pairing is pending.' }
  if (platforms.some(platform => platform.pairing === 'locked')) return { action: 'retry', kind: 'lockout', message: 'Pairing is locked.' }
  if (platforms.some(platform => platform.pairing === 'expired')) return { action: 'retry', kind: 'expiry', message: 'Pairing has expired.' }
  if (platforms.some(platform => platform.pairing === 'malformed')) return { action: 'retry', kind: 'malformed', message: 'Pairing data is malformed.' }
  if (platforms.some(platform => platform.delivery === 'failed')) return { action: 'retry', kind: 'delivery-failed', message: 'Message delivery failed.' }
  if (platforms.some(platform => platform.delivery === 'retrying')) return { action: 'wait', kind: 'retry', message: 'Retrying message delivery.' }
  if (platforms.some(platform => platform.delivery === 'recovered')) return { action: 'none', kind: 'recovery', message: 'Messaging delivery recovered.' }
  return { action: 'none', kind: 'list', message: 'Messaging platforms are ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { platforms: Array<{ id: string, label: string, status: string, pairing: string, delivery: string }> } }} */
function isMessagingSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.platforms)) return false
  return value.value.platforms.every(platform =>
    isObject(platform) && typeof platform.id === 'string' && typeof platform.label === 'string' && typeof platform.status === 'string' && typeof platform.pairing === 'string' && typeof platform.delivery === 'string'
  )
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminMessaging(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildMessagingViewModel(projectionResult)
  root.replaceChildren()
  root.dataset.surface = 'control-center-messaging'
  root.dataset.viewState = view.kind
  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-messaging-title')
  const heading = document.createElement('h1')
  heading.id = 'control-center-messaging-title'
  heading.textContent = 'Messaging'
  section.append(heading)
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)
  if (view.kind === 'list' && isMessagingSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const platform of projectionResult.value.platforms) {
      const item = document.createElement('li')
      item.textContent = `${platform.label}: ${platform.status} (${platform.delivery})`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'create' | 'empty' | 'error' | 'invalid' | 'list' | 'loading' | 'pause' | 'recovery' | 'unavailable'} CronViewKind */
/** @typedef {{ action: 'create' | 'none' | 'retry' | 'wait', kind: CronViewKind, message: string }} CronViewModel */

/** @param {unknown} projectionResult @returns {CronViewModel} */
export function buildCronViewModel(projectionResult) {
  if (projectionResult === null) {
    return { action: 'wait', kind: 'loading', message: 'Checking scheduled jobs.' }
  }
  if (!isCronSuccess(projectionResult)) {
    const code = projectionErrorCode(projectionResult)
    if (code === 'INVALID_SCHEDULE') return { action: 'retry', kind: 'invalid', message: 'The schedule is invalid.' }
    if (code === 'SCHEDULER_UNAVAILABLE') return { action: 'retry', kind: 'unavailable', message: 'Scheduler is unavailable.' }
    return { action: 'retry', kind: 'error', message: 'Scheduled jobs are unavailable.' }
  }
  if (projectionResult.value.scheduler.status === 'pending') {
    return { action: 'wait', kind: 'recovery', message: 'Scheduler is recovering.' }
  }
  if (projectionResult.value.scheduler.status === 'unavailable') {
    return { action: 'retry', kind: 'unavailable', message: 'Scheduler is unavailable.' }
  }
  switch (projectionResult.value.scheduler.operation) {
    case 'creating':
      return { action: 'wait', kind: 'create', message: 'Creating scheduled job.' }
    case 'pausing':
      return { action: 'wait', kind: 'pause', message: 'Pausing scheduled job.' }
    case 'failed':
      return { action: 'retry', kind: 'error', message: 'Scheduled jobs are unavailable.' }
  }
  if (projectionResult.value.jobs.length === 0) {
    return { action: 'create', kind: 'empty', message: 'No scheduled jobs are configured.' }
  }
  return { action: 'none', kind: 'list', message: 'Scheduled jobs are ready.' }
}

/** @param {unknown} value @returns {string | undefined} */
function projectionErrorCode(value) {
  if (!isObject(value) || !isObject(value.error) || typeof value.error.code !== 'string') return undefined
  return value.error.code
}

/** @param {unknown} value @returns {value is { ok: true, value: { scheduler: { status: string, operation: string }, jobs: Array<{ id: string, label: string, schedule: string, status: string }> } }} */
function isCronSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !isObject(value.value.scheduler) || !Array.isArray(value.value.jobs)) return false
  const scheduler = value.value.scheduler
  return typeof scheduler.status === 'string' && typeof scheduler.operation === 'string' && value.value.jobs.every(job =>
    isObject(job) && typeof job.id === 'string' && typeof job.label === 'string' && typeof job.schedule === 'string' && typeof job.status === 'string'
  )
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminCron(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildCronViewModel(projectionResult)
  root.replaceChildren()
  root.dataset.surface = 'control-center-cron'
  root.dataset.viewState = view.kind

  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-cron-title')
  const heading = document.createElement('h1')
  heading.id = 'control-center-cron-title'
  heading.textContent = 'Scheduled jobs'
  section.append(heading)
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)

  if (view.kind === 'list' && isCronSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const job of projectionResult.value.jobs) {
      const item = document.createElement('li')
      item.textContent = `${job.label}: ${job.schedule} (${job.status})`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/** @typedef {'empty' | 'error' | 'loading' | 'ready' | 'recovery'} CapabilitiesViewKind */
/** @typedef {{ action: 'none' | 'retry' | 'wait', kind: CapabilitiesViewKind, message: string }} CapabilitiesViewModel */

/** @param {unknown} projectionResult @returns {CapabilitiesViewModel} */
export function buildCapabilitiesViewModel(projectionResult) {
  if (projectionResult === null) {
    return { action: 'wait', kind: 'loading', message: 'Checking capability availability.' }
  }
  if (!isCapabilitiesSuccess(projectionResult)) {
    return { action: 'retry', kind: 'error', message: 'Capability availability is unavailable.' }
  }
  if (projectionResult.value.capabilities.length === 0) {
    return { action: 'none', kind: 'empty', message: 'No capabilities are available for this profile.' }
  }
  if (projectionResult.value.capabilities.some(capability => capability.availability === 'pending')) {
    return { action: 'wait', kind: 'recovery', message: 'Capability availability is recovering.' }
  }
  if (projectionResult.value.capabilities.some(capability => capability.availability === 'failed')) {
    return { action: 'retry', kind: 'error', message: 'Capability availability is unavailable.' }
  }
  return { action: 'none', kind: 'ready', message: 'Capability availability is ready.' }
}

/** @param {unknown} value @returns {value is { ok: true, value: { capabilities: Array<{ id: string, availability: string }> } }} */
function isCapabilitiesSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value) || !Array.isArray(value.value.capabilities)) return false
  return value.value.capabilities.every(capability =>
    isObject(capability) && typeof capability.id === 'string' && typeof capability.availability === 'string'
  )
}

/** @param {Document} document @param {unknown} projectionResult */
export function mountAdminCapabilities(document, projectionResult) {
  const root = document.getElementById('control-center-root')
  if (!root) return
  const view = buildCapabilitiesViewModel(projectionResult)
  root.replaceChildren()
  root.dataset.surface = 'control-center-capabilities'
  root.dataset.viewState = view.kind

  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-capabilities-title')
  const heading = document.createElement('h1')
  heading.id = 'control-center-capabilities-title'
  heading.textContent = 'Capabilities'
  section.append(heading)
  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)

  if (view.kind === 'ready' && isCapabilitiesSuccess(projectionResult)) {
    const list = document.createElement('ul')
    for (const capability of projectionResult.value.capabilities) {
      const item = document.createElement('li')
      item.textContent = `${capability.id}: ${capability.availability}`
      list.append(item)
    }
    section.append(list)
  }
  root.append(section)
}

/**
 * Converts the allowlisted projection into stable UI states. This is a local
 * presentation mapping; it does not add readiness or wire semantics.
 *
 * @param {unknown} projectionResult
 * @param {{ hasProfile?: boolean }} [options]
 * @returns {ProfileHealthViewModel}
 */
export function buildProfileHealthViewModel(projectionResult, { hasProfile = true } = {}) {
  if (projectionResult === null) {
    return { action: 'wait', kind: 'loading', message: 'Checking runtime readiness.' }
  }

  if (!isProjectionSuccess(projectionResult)) {
    return { action: 'retry', kind: 'error', message: 'Runtime readiness is unavailable.' }
  }

  if (!hasProfile) {
    return { action: 'select-profile', kind: 'empty', message: 'No profile is currently bound.' }
  }

  switch (projectionResult.value.availability) {
    case 'ready':
      return { action: 'none', kind: 'ready', message: 'Profile and runtime are ready.' }
    case 'backend_pending':
      return { action: 'wait', kind: 'recovery', message: 'Reconnecting to runtime.' }
    case 'failed':
    case 'unavailable':
      return { action: 'retry', kind: 'error', message: 'Runtime readiness is unavailable.' }
    default:
      return { action: 'retry', kind: 'error', message: 'Runtime readiness is unavailable.' }
  }
}

/** @param {unknown} value @returns {value is Record<string, unknown>} */
function isObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
}

/** @param {unknown} value @returns {value is ProjectionSuccess} */
function isProjectionSuccess(value) {
  if (!isObject(value) || value.ok !== true || !isObject(value.value)) return false
  const projection = value.value
  return (
    typeof projection.availability === 'string' &&
    isObject(projection.freshness) &&
    Number.isSafeInteger(projection.freshness.sequence) &&
    isObject(projection.health) &&
    typeof projection.health.gatewayReadiness === 'string' &&
    typeof projection.health.runtimeReadiness === 'string' &&
    isObject(projection.profile) &&
    projection.profile.state === 'bound'
  )
}

/** @param {Document} document @param {unknown} projectionResult @param {{ hasProfile?: boolean }} [options] */
export function mountAdminProfileHealth(document, projectionResult, options) {
  const root = document.getElementById('control-center-root')
  if (!root) return

  const view = buildProfileHealthViewModel(projectionResult, options)
  root.replaceChildren()
  root.dataset.surface = 'control-center'
  root.dataset.viewState = view.kind

  const section = document.createElement('section')
  section.setAttribute('aria-labelledby', 'control-center-title')

  const heading = document.createElement('h1')
  heading.id = 'control-center-title'
  heading.textContent = 'Control Center'
  section.append(heading)

  const message = document.createElement('p')
  message.setAttribute('role', 'status')
  message.textContent = view.message
  section.append(message)

  if (view.kind === 'ready' && isProjectionSuccess(projectionResult)) {
    const details = document.createElement('dl')
    appendDetail(document, details, 'Profile', 'Bound')
    appendDetail(document, details, 'Gateway', projectionResult.value.health.gatewayReadiness)
    appendDetail(document, details, 'Freshness sequence', String(projectionResult.value.freshness.sequence))
    section.append(details)
  }

  root.append(section)
}

/** @param {Document} document @param {HTMLDListElement} list @param {string} label @param {string} value */
function appendDetail(document, list, label, value) {
  const term = document.createElement('dt')
  term.textContent = label
  const description = document.createElement('dd')
  description.textContent = value
  list.append(term, description)
}

export function resolveWindowRoomService() {
  const globalWindow = typeof window !== 'undefined' ? window : undefined
  return globalWindow?.__BOSIMAO_ROOM_SERVICE__ ?? null
}

export function mountAdminRooms(document, projectionResult) {
  const roomService = resolveWindowRoomService()
  if (!roomService) {
    const root = document.getElementById('control-center-root')
    if (root) {
      root.textContent = 'Project room service unavailable.'
      root.dataset.surface = 'control-center-rooms'
      root.dataset.viewState = 'error'
    }
    return { dispose: () => {}, consumers: {} }
  }
  const mounted = mountProjectRooms(document, { service: roomService })
  return { dispose: mounted.dispose, consumers: {} }
}
