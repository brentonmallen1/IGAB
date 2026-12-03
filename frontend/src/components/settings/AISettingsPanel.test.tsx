import { fireEvent, render, screen } from '@testing-library/react'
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
  AIPromptSettings: ({ group }: { group: string }) => <p>prompts:{group}</p>,
}))

import { AISettingsPanel } from './AISettingsPanel'

describe('AISettingsPanel', () => {
  it('opens on the connection, and each tab shows only its own part', () => {
    render(<AISettingsPanel />)
    expect(screen.getByText('models')).toBeInTheDocument()
    expect(screen.queryByText('coach')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Assistant' }))
    for (const part of ['assistant', 'actions', 'memory', 'links', 'prompts:assistant']) {
      expect(screen.getByText(part)).toBeInTheDocument()
    }
    expect(screen.queryByText('models')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Financial coach' }))
    expect(screen.getByText('coach')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Receipts & entry' }))
    expect(screen.getByText('prompts:receipts')).toBeInTheDocument()

    fireEvent.click(screen.getByRole('button', { name: 'Activity' }))
    expect(screen.getByLabelText('Keep finished entries for')).toBeInTheDocument()
  })

  it('marks the tab you are on, and says what it is for', () => {
    render(<AISettingsPanel />)
    fireEvent.click(screen.getByRole('button', { name: 'Financial coach' }))
    expect(screen.getByRole('button', { name: 'Financial coach' })).toHaveAttribute(
      'aria-current',
      'page'
    )
    expect(screen.getByText(/never decides for them/)).toBeInTheDocument()
  })
})
