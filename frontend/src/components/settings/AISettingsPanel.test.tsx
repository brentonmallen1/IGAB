import { fireEvent, render as rtl, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'

vi.mock('../../api/settings', () => ({
  useSettings: () => ({ data: [{ key: 'ai_enabled', value: 'true' }] }),
  useUpdateSetting: () => ({ mutateAsync: vi.fn(), isPending: false }),
}))
vi.mock('../../api/ai', () => ({
  useTestAIConnection: () => ({ mutateAsync: vi.fn(), isPending: false }),
  useOllamaModels: () => ({ refetch: vi.fn() }),
}))
vi.mock('./AIModelSettings', () => ({ AIModelSettings: () => <p>models</p> }))
vi.mock('./AIAdvancedSettings', () => ({ AIAdvancedSettings: () => <p>advanced</p> }))
vi.mock('./AIAssistantSettings', () => ({ AIAssistantSettings: () => <p>assistant</p> }))
vi.mock('./AIActionSettings', () => ({ AIActionSettings: () => <p>actions</p> }))
vi.mock('./AIMemorySettings', () => ({ AIMemorySettings: () => <p>memory</p> }))
vi.mock('./AIWebSettings', () => ({ AIWebSettings: () => <p>links</p> }))
vi.mock('./AICoachSettings', () => ({ AICoachSettings: () => <p>coach</p> }))
vi.mock('./AIPromptSettings', () => ({
  AIPromptSettings: ({ group }: { group: string }) => (
    <label>
      prompts:{group}
      <textarea aria-label={`draft ${group}`} />
    </label>
  ),
}))

import { AISettingsPanel } from './AISettingsPanel'

function render(_: unknown, path = '/system/ai') {
  return rtl(
    <MemoryRouter initialEntries={[path]}>
      <AISettingsPanel />
    </MemoryRouter>
  )
}

describe('AISettingsPanel', () => {
  it('opens on the connection, and each tab shows only its own part', () => {
    render(null)
    expect(screen.getByText('models')).toBeVisible()
    expect(screen.getByText('coach')).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }))
    for (const part of ['assistant', 'actions', 'memory', 'links']) {
      expect(screen.getByText(part)).toBeVisible()
    }
    expect(screen.getByText('models')).not.toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Financial coach' }))
    expect(screen.getByText('coach')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Receipts & entry' }))
    expect(screen.getByLabelText('draft receipts')).toBeVisible()

    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    expect(screen.getByLabelText('Keep finished entries for')).toBeVisible()
  })

  it('marks the tab you are on, and says what it is for', () => {
    render(null)
    fireEvent.click(screen.getByRole('button', { name: 'Financial coach' }))
    expect(screen.getByRole('button', { name: 'Financial coach' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByText(/never decides for them/)).toBeInTheDocument()
  })
  it('a draft survives a look at another tab', () => {
    render(null)
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }))
    fireEvent.change(screen.getByLabelText('draft assistant'), { target: { value: 'half done' } })
    fireEvent.click(screen.getByRole('button', { name: 'Financial coach' }))
    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }))
    expect(screen.getByLabelText('draft assistant')).toHaveValue('half done')
  })

  it('a link opens the tab it names', () => {
    render(null, '/system/ai?tab=coach')
    expect(screen.getByText('coach')).toBeVisible()
    expect(screen.getByText('models')).not.toBeVisible()
  })
})
