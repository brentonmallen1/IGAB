import { render, screen } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const hooks = vi.hoisted(() => ({ memories: undefined as unknown[] | undefined }))

vi.mock('../../api/aiChat', () => ({
  useMemories: () => ({
    data: hooks.memories === undefined ? undefined : { memories: hooks.memories },
  }),
}))
vi.mock('./useServedSettings', () => ({
  useServedSettings: () => ({ isOn: () => true, toggle: vi.fn(), busy: false }),
}))

import { AIMemorySettings } from './AIMemorySettings'
import { keptLine, MEMORY_PAGE } from './memoryKept'

describe('keptLine', () => {
  it('counts what is kept, and says nothing until the list is in', () => {
    expect(keptLine(undefined)).toBeNull()
    expect(keptLine(0)).toBe('Nothing kept yet')
    expect(keptLine(1)).toBe('1 thing kept')
    expect(keptLine(3)).toBe('3 things kept')
  })
})

describe('AIMemorySettings', () => {
  beforeEach(() => {
    hooks.memories = undefined
  })

  // The switch used to only name AI Activity → Memory in its description,
  // with no way to get there from Settings.
  it('links to the page listing what it remembers', () => {
    hooks.memories = [{}, {}]
    render(
      <MemoryRouter>
        <AIMemorySettings />
      </MemoryRouter>
    )
    const link = screen.getByRole('link', { name: 'See what it remembers' })
    expect(link).toHaveAttribute('href', MEMORY_PAGE)
    expect(screen.getByText('2 things kept')).toBeInTheDocument()
  })
})
