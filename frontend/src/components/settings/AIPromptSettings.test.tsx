import { describe, it, expect, vi, beforeEach } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { AIPromptSettings } from './AIPromptSettings'
import { useResetSetting, useSettings, useUpdateSetting } from '../../api/settings'

vi.mock('../../api/settings', () => ({
  useSettings: vi.fn(),
  useUpdateSetting: vi.fn(),
  useResetSetting: vi.fn(),
}))

beforeEach(() => {
  vi.mocked(useSettings).mockReturnValue({
    data: [
      {
        key: 'ai_prompt_suggest_regex',
        value: 'names: {names}',
        is_overridden: false,
        placeholders: ['{names}'],
      },
      { key: 'ai_prompt_receipt_gate', value: 'gate', is_overridden: true, placeholders: [] },
    ],
  } as never)
  vi.mocked(useUpdateSetting).mockReturnValue({ mutateAsync: vi.fn(), isPending: false } as never)
  vi.mocked(useResetSetting).mockReturnValue({ mutateAsync: vi.fn(), isPending: false } as never)
})

describe('AIPromptSettings', () => {
  it('says where every prompt runs without opening the card', () => {
    render(<AIPromptSettings group="receipts" />)
    expect(screen.getByText(/beside a payee’s match pattern/)).toBeInTheDocument()
    expect(screen.getByText(/AI Suggest button beside the category field/)).toBeInTheDocument()
    expect(screen.getByText(/natural-language entry in Quick Add/)).toBeInTheDocument()
    expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(5)
  })

  it('shows the served placeholders once a card is open', async () => {
    render(<AIPromptSettings group="receipts" />)
    await userEvent.click(screen.getByRole('button', { name: /Match pattern suggestion/ }))
    expect(screen.getByText('{names}')).toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: /Receipt gate/ }))
    expect(screen.getByText('none')).toBeInTheDocument()
    expect(screen.getByText('edited')).toBeInTheDocument()
  })
  it('each tab shows only its own prompts', () => {
    const { unmount } = render(<AIPromptSettings group="coach" />)
    expect(screen.getByRole('button', { name: /The coach’s opening/ })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: /Questions it draws on/ })).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: /Receipt gate/ })).toBeNull()
    unmount()
    render(<AIPromptSettings group="assistant" />)
    expect(screen.getAllByRole('button', { expanded: false })).toHaveLength(1)
    expect(screen.getByText(/rules that keep its figures honest are added/)).toBeInTheDocument()
  })
})
