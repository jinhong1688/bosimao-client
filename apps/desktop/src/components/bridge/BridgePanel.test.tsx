import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { BridgePanel } from '@/components/bridge/BridgePanel'
import { $bridgeBusy, $bridgeStatus, emptyBridgeStatus } from '@/store/e5-bridge'

beforeEach(() => {
  $bridgeStatus.set(emptyBridgeStatus())
  $bridgeBusy.set(false)
})

afterEach(cleanup)

describe('BridgePanel (E5 Chrome bridge control)', () => {
  it('shows the stopped state when the bridge is not running', () => {
    render(<BridgePanel />)
    expect(screen.getByText('Chrome 桥接')).toBeTruthy()
    expect(screen.getByText('未启动')).toBeTruthy()
    expect(screen.getByRole('button', { name: '启动桥接' })).toBeTruthy()
  })

  it('shows the connected state with live status when running', () => {
    $bridgeStatus.set({
      running: true,
      connected: 2,
      circuit: null,
      whitelist: ['127.0.0.1:*', 'example.com'],
      rateLimit: {},
      port: 58123,
      lockfile: 'C:\\bridge.lock'
    })
    render(<BridgePanel />)
    expect(screen.getByText('已连接')).toBeTruthy()
    expect(screen.getByRole('button', { name: '停止桥接' })).toBeTruthy()
    expect(screen.getByText('2 个')).toBeTruthy()
    expect(screen.getByText('127.0.0.1:*')).toBeTruthy()
    expect(screen.getByText('example.com')).toBeTruthy()
  })

  it('shows the circuit-breaker banner when tripped', () => {
    $bridgeStatus.set({
      running: true,
      connected: 0,
      circuit: { reason: '检测到风控信号: 异常登录', ageMs: 5000 },
      whitelist: [],
      rateLimit: {},
      port: 58123,
      lockfile: null
    })
    render(<BridgePanel />)
    expect(screen.getByText(/已熔断/)).toBeTruthy()
    expect(screen.getByText(/异常登录/)).toBeTruthy()
  })

  it('confirm card: approving a token calls confirm with approve=true', async () => {
    const confirmSpy = vi.fn(async () => ({ ok: true }))

    const originalConfirm = (globalThis as any).hermesDesktop?.e5Bridge?.confirm

    ;(globalThis as any).hermesDesktop = { e5Bridge: { confirm: confirmSpy } }

    try {
      render(<BridgePanel />)
      fireEvent.change(screen.getByLabelText('确认令牌'), { target: { value: 'tok123' } })
      fireEvent.click(screen.getByRole('button', { name: '确认执行' }))
      await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
      expect(confirmSpy).toHaveBeenCalledWith('tok123', true)
      expect(screen.getByRole('status').textContent).toContain('已确认')
    } finally {
      if (originalConfirm === undefined) {delete (globalThis as any).hermesDesktop}
      else {(globalThis as any).hermesDesktop = { e5Bridge: { confirm: originalConfirm } }}
    }
  })

  it('confirm card: rejecting a token calls confirm with approve=false', async () => {
    const confirmSpy = vi.fn(async () => ({ ok: true }))

    ;(globalThis as any).hermesDesktop = { e5Bridge: { confirm: confirmSpy } }

    try {
      render(<BridgePanel />)
      fireEvent.change(screen.getByLabelText('确认令牌'), { target: { value: 'tok456' } })
      fireEvent.click(screen.getByRole('button', { name: '拒绝' }))
      await waitFor(() => expect(confirmSpy).toHaveBeenCalledTimes(1))
      expect(confirmSpy).toHaveBeenCalledWith('tok456', false)
    } finally {
      delete (globalThis as any).hermesDesktop
    }
  })

  it('confirm card: empty token disables both confirm and reject buttons', async () => {
    const confirmSpy = vi.fn()

    ;(globalThis as any).hermesDesktop = { e5Bridge: { confirm: confirmSpy } }

    try {
      render(<BridgePanel />)
      const approve = screen.getByRole('button', { name: '确认执行' }) as HTMLButtonElement
      const reject = screen.getByRole('button', { name: '拒绝' }) as HTMLButtonElement
      expect(approve.disabled).toBe(true)
      expect(reject.disabled).toBe(true)
      fireEvent.click(approve)
      expect(confirmSpy).not.toHaveBeenCalled()
    } finally {
      delete (globalThis as any).hermesDesktop
    }
  })
})
