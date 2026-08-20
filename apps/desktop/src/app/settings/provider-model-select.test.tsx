import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'

import type { ModelOptionProvider } from '@/types/hermes'

import { ProviderModelSelect } from './provider-model-select'

// Radix Select calls scrollIntoView / pointer-capture when the content opens;
// jsdom doesn't implement them, so stub them to let the dropdown open.
beforeAll(() => {
  Element.prototype.scrollIntoView = vi.fn()
  Element.prototype.hasPointerCapture = vi.fn(() => false)
  Element.prototype.releasePointerCapture = vi.fn()
})

afterEach(() => {
  cleanup()
  vi.clearAllMocks()
})

const PROVIDERS: readonly ModelOptionProvider[] = [
  { name: 'Provider A', slug: 'a', models: ['a-1', 'a-2'] },
  { name: 'Provider B', slug: 'b', models: ['b-1'] }
]

function renderSelect(overrides: Partial<Parameters<typeof ProviderModelSelect>[0]> = {}) {
  const onProviderChange = vi.fn<(provider: string) => void>()
  const onModelChange = vi.fn<(model: string) => void>()

  render(
    <ProviderModelSelect
      {...{
        providers: PROVIDERS,
        provider: 'a',
        model: 'a-1',
        onProviderChange,
        onModelChange,
        ...overrides
      }}
    />
  )

  return { onProviderChange, onModelChange }
}

function providerTrigger() {
  return screen.getByRole('combobox', { name: '主模型服务商' })
}

function modelTrigger() {
  return screen.getByRole('combobox', { name: '主模型名称' })
}

async function pickProvider(name: string) {
  fireEvent.click(providerTrigger())
  fireEvent.click(await screen.findByRole('option', { name }))
}

describe('ProviderModelSelect', () => {
  it('clears the model when switching to a different provider', async () => {
    const { onProviderChange, onModelChange } = renderSelect({ model: 'a-1' })

    await pickProvider('Provider B')

    expect(onModelChange).toHaveBeenCalledWith('')
    expect(onProviderChange).toHaveBeenCalledWith('b')
  })

  it('does not clear the model when the same provider is picked again', async () => {
    const { onModelChange } = renderSelect({ model: 'a-1' })

    await pickProvider('Provider A')

    // Radix Select treats a same-value pick as a no-op (no onValueChange), so
    // the component must leave the model untouched — never clear it.
    expect(onModelChange).not.toHaveBeenCalled()
  })

  it('lists only the selected provider models in the model dropdown', async () => {
    renderSelect({ provider: 'a', model: '' })

    fireEvent.click(modelTrigger())

    expect(await screen.findByRole('option', { name: 'a-1' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'a-2' })).toBeTruthy()
    expect(screen.queryByRole('option', { name: 'b-1' })).toBeNull()
  })

  it('renders a directory-external current provider as a selectable row', async () => {
    renderSelect({ provider: 'custom-provider', model: '' })

    fireEvent.click(providerTrigger())

    expect(await screen.findByRole('option', { name: 'custom-provider' })).toBeTruthy()
    // Real directory rows still follow the placeholder row.
    expect(screen.getByRole('option', { name: 'Provider A' })).toBeTruthy()
  })

  it('renders a directory-external current model so the trigger is not blank', async () => {
    renderSelect({ provider: 'a', model: 'custom-model' })

    fireEvent.click(modelTrigger())

    expect(await screen.findByRole('option', { name: 'custom-model' })).toBeTruthy()
    expect(screen.getByRole('option', { name: 'a-1' })).toBeTruthy()
  })

  it('disables both selects when disabled', () => {
    renderSelect({ disabled: true })

    expect(providerTrigger()).toHaveProperty('disabled', true)
    expect(modelTrigger()).toHaveProperty('disabled', true)
  })

  it('calls onModelChange (clear) before onProviderChange on a provider switch', async () => {
    const { onProviderChange, onModelChange } = renderSelect({ model: 'a-1' })

    await pickProvider('Provider B')

    expect(onModelChange).toHaveBeenCalledWith('')
    expect(onProviderChange).toHaveBeenCalledWith('b')
    // Clear must happen before the provider lands so callers never persist a
    // model that belongs to the old provider.
    expect(onModelChange.mock.invocationCallOrder[0]).toBeLessThan(
      onProviderChange.mock.invocationCallOrder[0]
    )
  })

  it('does not fire the model clear when no model is selected', async () => {
    const { onProviderChange, onModelChange } = renderSelect({ model: '' })

    await pickProvider('Provider B')

    expect(onModelChange).not.toHaveBeenCalled()
    expect(onProviderChange).toHaveBeenCalledWith('b')
  })
})
