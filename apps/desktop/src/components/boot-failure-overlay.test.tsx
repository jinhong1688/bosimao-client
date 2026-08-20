import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'

import { $desktopBoot, applyDesktopBootProgress } from '@/store/boot'
import { $desktopOnboarding } from '@/store/onboarding'

import { BootFailureOverlay } from './boot-failure-overlay'

// Remote-backend users hit a hard boot failure that isn't OAuth reauth (token
// auth, wrong URL, unreachable host). The recovery screen must let them fix the
// remote connection in place — the "Connection settings" action swaps the card
// to an in-line connect form — instead of stranding them (the old bug forced a
// hand-edit of connection.json).

function failBoot() {
  $desktopBoot.set({
    error: 'Could not connect to Bosimao gateway',
    fakeMode: false,
    message: 'boot failed',
    phase: 'renderer.error',
    progress: 40,
    running: false,
    timestamp: Date.now(),
    visible: true
  })
}

function stubDesktop(config: Record<string, unknown>) {
  const original = window.hermesDesktop
  Object.defineProperty(window, 'hermesDesktop', {
    configurable: true,
    value: { getRecentLogs: async () => ({ lines: [] }), getConnectionConfig: async () => config }
  })

  return () => Object.defineProperty(window, 'hermesDesktop', { configurable: true, value: original })
}

const remoteToken = {
  envOverride: false,
  mode: 'remote',
  profile: null,
  remoteAuthMode: 'token',
  remoteOauthConnected: false,
  remoteTokenPreview: null,
  remoteTokenSet: true,
  remoteUrl: 'http://100.116.104.53:9191',
  cloudOrg: ''
}

beforeEach(() => {
  $desktopOnboarding.set({
    configured: true,
    flow: { status: 'idle' },
    mode: 'oauth',
    providers: null,
    reason: null,
    requested: false,
    firstRunSkipped: false,
    manual: false,
    localEndpoint: false
  })
  failBoot()
})

afterEach(cleanup)

describe('BootFailureOverlay', () => {
  it('swaps to the in-place gateway settings view (no route nav) and back', async () => {
    render(<BootFailureOverlay />)

    fireEvent.click(screen.getByRole('button', { name: /服务设置/ }))
    // Recovery actions give way to the embedded panel (behind a Back control).
    expect(await screen.findByRole('button', { name: /返回/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /重试/ })).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: /返回/ }))
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /返回/ })).toBeNull()
  })

  it('drops local-only Repair and Use-local-gateway on a local failure', () => {
    render(<BootFailureOverlay />)
    // No connection config stub → treated as a local failure.
    expect(screen.getByRole('button', { name: /重试/ })).toBeTruthy()
    expect(screen.getByRole('button', { name: /修复/ })).toBeTruthy()
    expect(screen.queryByRole('button', { name: /使用本地服务/ })).toBeNull()
  })

  it('renders the structured Chinese headline for a missing-module kind (E1.1 v0.5 D3/D6)', () => {
    failBoot()
    applyDesktopBootProgress({
      error: 'Hermes backend exited before it became ready (1).',
      errorKind: 'missing_module',
      fakeMode: false,
      message: 'backend.error',
      phase: 'backend.error',
      progress: 100,
      running: false,
      timestamp: Date.now()
    })
    render(<BootFailureOverlay />)
    // 主文案为结构化中文（0 英文），英文原文不进入标题/描述
    expect(screen.getByRole('heading', { name: '启动组件缺失' })).toBeTruthy()
    expect(screen.getByText(/缺少必要的启动组件/)).toBeTruthy()
    expect(screen.queryByText(/Hermes backend exited/i)).toBeNull()
  })

  it('leads with Gateway settings and drops Repair for a remote (token) failure', async () => {
    const restore = stubDesktop(remoteToken)

    try {
      render(<BootFailureOverlay />)
      await waitFor(() => expect(screen.queryByRole('button', { name: /修复/ })).toBeNull())
      expect(screen.getByRole('button', { name: /服务设置/ })).toBeTruthy()
      expect(screen.getByRole('button', { name: /使用本地服务/ })).toBeTruthy()
    } finally {
      restore()
    }
  })
})
