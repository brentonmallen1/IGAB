import { fireEvent, render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { describe, expect, it, vi } from 'vitest'
import { AIActivityPage } from './AIActivityPage'

vi.mock('../../stores/appStore', () => ({
  useAppStore: (pick: (s: { currentBudgetId: string }) => unknown) =>
    pick({ currentBudgetId: 'b1' }),
}))
vi.mock('./tabs/ScansTab', () => ({ ScansTab: () => <p>scans list</p> }))
vi.mock('./tabs/ChatsTab', () => ({ ChatsTab: () => <p>chats list</p> }))
vi.mock('./tabs/MemoryTab', () => ({ MemoryTab: () => <p>memory list</p> }))
vi.mock('./tabs/ModelCallsTab', () => ({ ModelCallsTab: () => <p>calls list</p> }))

function at(path: string) {
  render(
    <MemoryRouter initialEntries={[path]}>
      <AIActivityPage />
    </MemoryRouter>
  )
}

describe('AIActivityPage', () => {
  it('opens on Scans', () => {
    at('/ai-activity')
    expect(screen.getByText('scans list')).toBeInTheDocument()
  })

  it('opens the tab a link names: "All chats" from the chat list lands on Chats', () => {
    at('/ai-activity?tab=chats')
    expect(screen.getByText('chats list')).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Chats' })).toHaveAttribute('aria-current', 'page')
  })

  it('an unknown tab in a link opens Scans rather than a blank page', () => {
    at('/ai-activity?tab=nope')
    expect(screen.getByText('scans list')).toBeInTheDocument()
  })
  it('a tab picked after arriving by link takes over', () => {
    at('/ai-activity?tab=chats')
    fireEvent.click(screen.getByRole('button', { name: 'Memory' }))
    expect(screen.getByText('memory list')).toBeInTheDocument()
  })
})
