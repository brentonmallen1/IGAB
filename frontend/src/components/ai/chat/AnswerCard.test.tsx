import { fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { AnswerCard, type AnswerCardProps } from './AnswerCard'
import { useUIStore } from '../../../stores/uiStore'

const mobile = vi.hoisted(() => ({ value: false }))
vi.mock('../../../hooks/useMediaQuery', () => ({
  useIsMobile: () => mobile.value,
  useIsTouch: () => mobile.value,
}))

const lookup = {
  name: 'get_budget_month',
  arguments: { month: '2026-11' },
  resolved_arguments: { month: '2026-11' },
  rows: 23,
}

function card(props: Partial<AnswerCardProps> = {}) {
  return render(
    <AnswerCard
      id="m1"
      content="Groceries is `$84.20` over. Three shops did it."
      thinking={null}
      thinkingMs={null}
      tools={[]}
      grounding={null}
      {...props}
    />
  )
}

beforeEach(() => {
  mobile.value = false
  useUIStore.setState({ collapsedAnswers: new Set() })
})

describe('AnswerCard', () => {
  it('shows the answer', () => {
    card()
    expect(screen.getByText(/Three shops did it/)).toBeVisible()
  })

  it('folds to its first sentence and back, only when asked', () => {
    card()
    const head = screen.getByRole('button', { name: 'Assistant' })
    expect(head).toHaveAttribute('aria-expanded', 'true')
    fireEvent.click(head)
    const folded = screen.getByRole('button', { name: 'Groceries is $84.20 over.' })
    expect(folded).toHaveAttribute('aria-expanded', 'false')
    expect(screen.getByText(/Three shops did it/)).not.toBeVisible()
    fireEvent.click(folded)
    expect(screen.getByText(/Three shops did it/)).toBeVisible()
  })

  it('folds one card, not its neighbours', () => {
    render(
      <>
        <AnswerCard
          id="a"
          content="First."
          thinking={null}
          thinkingMs={null}
          tools={[]}
          grounding={null}
        />
        <AnswerCard
          id="b"
          content="Second."
          thinking={null}
          thinkingMs={null}
          tools={[]}
          grounding={null}
        />
      </>
    )
    fireEvent.click(screen.getAllByRole('button', { name: 'Assistant' })[0])
    expect(screen.getByText('Second.')).toBeVisible()
    expect(screen.getByRole('button', { name: 'First.' })).toBeInTheDocument()
  })

  it('keeps reasoning closed until it is opened', () => {
    card({ thinking: 'Check November first.', thinkingMs: 6200 })
    expect(screen.queryByText('Check November first.')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Thought for 6 seconds' }))
    expect(screen.getByText('Check November first.')).toBeVisible()
  })

  it('has no reasoning row when the model did not reason', () => {
    card()
    expect(screen.queryByRole('button', { name: /Thought|thinking/i })).not.toBeInTheDocument()
  })

  it('keeps lookups closed until they are opened', () => {
    card({ tools: [lookup] })
    expect(screen.queryByText('get_budget_month')).not.toBeInTheDocument()
    fireEvent.click(screen.getByRole('button', { name: 'Checked your budget 1 time' }))
    expect(screen.getByText('get_budget_month')).toBeVisible()
    expect(screen.getByText('23 rows')).toBeVisible()
  })

  it('says it is thinking while only reasoning has arrived', () => {
    card({ content: '', thinking: 'Hmm', live: true })
    expect(screen.getByRole('button', { name: 'Thinking…' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Assistant is answering' })).toBeInTheDocument()
  })

  it('holds the grounding verdict back until the answer has finished', () => {
    const grounding = { figures: 1, grounded: 0, derived: 0, unsupported: ['84.20'], lookups: 1 }
    const { rerender } = card({ grounding, live: true })
    expect(screen.queryByRole('status')).not.toBeInTheDocument()
    rerender(
      <AnswerCard
        id="m1"
        content="x"
        thinking={null}
        thinkingMs={null}
        tools={[]}
        grounding={grounding}
      />
    )
    expect(screen.getByRole('status')).toBeInTheDocument()
  })

  it('draws what it is given under the body: the failure and its retry', () => {
    card({ children: <button type="button">Try again</button> })
    expect(screen.getByRole('button', { name: 'Try again' })).toBeVisible()
  })

  describe('on a phone', () => {
    beforeEach(() => {
      mobile.value = true
    })

    it('puts reasoning and lookups behind one row', () => {
      card({ thinking: 'Check November first.', thinkingMs: 6200, tools: [lookup] })
      const row = screen.getByRole('button', {
        name: 'How it got this: thought 6 seconds, 1 lookup',
      })
      expect(screen.queryByRole('button', { name: /Checked your budget/ })).not.toBeInTheDocument()
      fireEvent.click(row)
      expect(screen.getByText('Check November first.')).toBeVisible()
      expect(screen.getByText('get_budget_month')).toBeVisible()
    })

    it('has no such row for an answer with neither', () => {
      card()
      expect(screen.queryByRole('button', { name: /How it got this/ })).not.toBeInTheDocument()
    })
  })
})
