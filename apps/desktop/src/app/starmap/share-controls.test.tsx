import { cleanup, fireEvent, render, screen, within } from '@testing-library/react'
import { afterEach, describe, expect, it } from 'vitest'

import { ShareControls } from './share-controls'

describe('ShareControls', () => {
  afterEach(() => {
    cleanup()
  })

  it('opens its dialog when the trigger has a tooltip', async () => {
    render(<ShareControls shareCode="map-code" />)

    const trigger = screen.getByRole('button', { name: '导入 / 导出图谱' })

    fireEvent.pointerMove(trigger, { pointerType: 'mouse' })
    expect((await screen.findByRole('tooltip')).textContent).toContain('导入 / 导出图谱')

    fireEvent.click(trigger)

    const dialog = await screen.findByRole('dialog')
    expect(within(dialog).getByRole('heading', { name: '导入 / 导出图谱' })).toBeTruthy()
  })
})
