/**
 * A failed scan explains itself in layers: the headline and what to do are
 * in view, the evidence waits behind Details.
 */
import { describe, expect, it } from 'vitest'
import { render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import type { AIJob, AIJobFailure } from '../../../api/aiJobs'
import { AIReviewBanner } from './AIReviewBanner'

function failedJob(failure: AIJobFailure | undefined, error: string): AIJob {
  return {
    id: 'job-1',
    kind: 'receipt',
    status: 'error',
    payload: {},
    result: failure ? { failure } : null,
    error,
  } as unknown as AIJob
}

function renderBanner(job: AIJob) {
  return render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <AIReviewBanner
          job={job}
          budgetId="b-1"
          splitOffer={null}
          onApplySplit={() => {}}
          onNavigate={() => {}}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const RAN_OUT: AIJobFailure = {
  headline: 'The model ran out of room before reaching the total.',
  next_step: 'Usually a long receipt with thinking on. Enter the details from the image.',
  technical: 'Cut off: output limit or context window reached\ngemma4:12b · thinking on',
  settings: 'System → AI → Advanced → Thinking',
}

describe('AIReviewBanner on a failed scan', () => {
  it('shows the headline and the next step, with a link named for the setting', () => {
    renderBanner(failedJob(RAN_OUT, 'ignored when the layers exist'))
    expect(screen.getByText(RAN_OUT.headline).tagName).toBe('STRONG')
    expect(screen.getByText(/Usually a long receipt with thinking on/)).toBeInTheDocument()
    expect(
      screen.getByRole('link', { name: 'Open System → AI → Advanced → Thinking' })
    ).toBeInTheDocument()
  })

  it('keeps the evidence behind Details', async () => {
    renderBanner(failedJob(RAN_OUT, ''))
    expect(screen.queryByText(/Cut off: output limit/)).not.toBeInTheDocument()
    await userEvent.click(screen.getByRole('button', { name: 'Details' }))
    expect(screen.getByText(/Cut off: output limit/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Details' })).toHaveAttribute('aria-expanded', 'true')
  })

  it('shows an older one-line failure as its headline, without Details', () => {
    renderBanner(failedJob(undefined, 'ReplyNotJSON: The model returned an empty reply.'))
    expect(screen.getByText('The model returned an empty reply.')).toBeInTheDocument()
    expect(screen.queryByRole('button', { name: 'Details' })).not.toBeInTheDocument()
  })
})

describe('AIReviewBanner on a finished receipt', () => {
  function doneJob(result: AIJob['result'], needsReview = true): AIJob {
    return {
      id: 'job-2',
      kind: 'receipt',
      status: 'done',
      payload: {},
      needs_review: needsReview,
      attachment_ids: ['att-1'],
      views_left: 3,
      result,
      error: null,
    } as unknown as AIJob
  }
  const draft = {
    payee: 'Fresh Mart',
    amount: '-39.53',
    date: '2026-11-15',
    category: null,
    memo: null,
    confidence: 0.9,
  }

  it('warns that the receipt looks already entered, with a way to the other row', () => {
    renderBanner(
      doneJob({
        draft,
        already_entered: { transaction_id: 't-9', account_id: 'a-1', date: '2026-11-15' },
      } as AIJob['result'])
    )
    expect(screen.getByText(/looks already entered/)).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'Show the other one' })).toBeInTheDocument()
  })

  it('stops warning once the row is approved', () => {
    renderBanner(
      doneJob(
        {
          draft,
          already_entered: { transaction_id: 't-9', account_id: 'a-1', date: '2026-11-15' },
        } as AIJob['result'],
        false
      )
    )
    expect(screen.queryByText(/looks already entered/)).not.toBeInTheDocument()
  })

  it('offers to scan a receipt again while it waits for review', () => {
    renderBanner(doneJob({ draft } as AIJob['result']))
    expect(screen.getByRole('button', { name: 'Scan again' })).toBeInTheDocument()
  })

  it('offers another photo of the receipt beside Scan again', () => {
    renderBanner(doneJob({ draft } as AIJob['result']))
    expect(screen.getByRole('button', { name: 'Add a photo' })).toBeInTheDocument()
  })

  it('offers no photo once the row is approved', () => {
    renderBanner(doneJob({ draft } as AIJob['result'], false))
    expect(screen.queryByRole('button', { name: 'Add a photo' })).not.toBeInTheDocument()
  })

  it('says when two photos confirmed the read', () => {
    const crosscheck = {
      views: 2,
      agreed: ['total', 'date'],
      differed: {},
      chosen: {},
      confirmed: true,
    }
    renderBanner(doneJob({ draft, read: { attempt: 1, max_attempts: 3, views: 2 }, crosscheck }))
    expect(screen.getByText('Confirmed by 2 photos')).toBeInTheDocument()
  })

  it('names both totals when the photos disagree, and asks for a look', () => {
    const crosscheck = {
      views: 2,
      agreed: ['date'],
      differed: { total: ['-39.53', '-45.00'] },
      chosen: { total: '-39.53' },
      confirmed: false,
    }
    const { container } = renderBanner(
      doneJob({
        draft: { ...draft, checks: ['views_differ' as const] },
        read: { attempt: 1, max_attempts: 3, views: 2 },
        crosscheck,
      } as AIJob['result'])
    )
    expect(
      screen.getByText(/Photos disagree on the total: \$39\.53 vs \$45\.00/)
    ).toBeInTheDocument()
    expect(screen.getByText(/check the amount/)).toBeInTheDocument()
    expect(container.querySelector('[data-tone="warning"]')).not.toBeNull()
  })
})
