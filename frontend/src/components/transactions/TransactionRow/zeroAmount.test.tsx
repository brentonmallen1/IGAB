/** A $0.00 row drew two blank amount cells, as if its amount had gone missing. */
import { describe, expect, it, vi } from 'vitest'
import { render } from '@testing-library/react'
import { MemoryRouter } from 'react-router-dom'
import { QueryClient, QueryClientProvider } from '@tanstack/react-query'
import { TransactionRow } from './TransactionRow'
import type { Transaction } from '../../../types'
import { makeTransaction } from '../../../test-utils/factories'

const update = vi.hoisted(() => vi.fn())
vi.mock('../../../api/transactions', () => ({
  useUpdateTransaction: () => ({ mutate: update, mutateAsync: vi.fn(), isPending: false }),
  useDeleteTransaction: () => ({ mutate: vi.fn(), mutateAsync: vi.fn(), isPending: false }),
  useUnreconcileTransaction: () => ({ mutate: vi.fn(), isPending: false }),
}))
vi.mock('../../../api/attachments', () => ({
  confirmDeleteTransaction: vi.fn(),
  useAttachmentUrl: () => ({ data: null }),
  useCheckAttachments: () => ({ data: {} }),
  ATTACHMENT_ACCEPT: 'image/*,application/pdf',
  isAttachableFile: () => true,
  uploadFilesToTransaction: vi.fn(),
}))
vi.mock('../../../api/categories', () => ({ useCreateCategory: () => ({ mutateAsync: vi.fn() }) }))
vi.mock('../../../api/payees', () => ({ useCreatePayee: () => ({ mutateAsync: vi.fn() }) }))
vi.mock('./RowAttachmentButton', () => ({ RowAttachmentButton: () => null }))
vi.mock('../../simplefin/BankRecordIcon', () => ({ BankRecordIcon: () => null }))

function renderRow(t: Transaction) {
  const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } })
  return render(
    <QueryClientProvider client={qc}>
      <MemoryRouter>
        <TransactionRow
          transaction={t}
          onEdit={vi.fn()}
          payeeMap={new Map()}
          accountMap={new Map()}
          categoryLabels={new Map()}
          payees={[]}
          accounts={[]}
          categories={[]}
          categoryGroups={[]}
          isSelected={false}
          orderedIds={[t.id]}
          onSelect={vi.fn()}
          onStartSplit={vi.fn()}
          onDuplicate={vi.fn()}
          onMakeRepeating={vi.fn()}
          onMakeTransfer={vi.fn()}
        />
      </MemoryRouter>
    </QueryClientProvider>
  )
}

const cells = (amount: number) => {
  const { container } = renderRow(makeTransaction({ amount }))
  const text = (c: string) => container.querySelector(c)?.textContent
  return [text('.txn-col--outflow'), text('.txn-col--inflow')]
}

describe('the amount cells', () => {
  it('draws a zero amount once', () => {
    expect(cells(0)).toEqual(['$0.00', ''])
    // As the server sends it: a decimal string, not the number the type says.
    expect(cells('0.00' as unknown as number)).toEqual(['$0.00', ''])
  })
  it('draws money out and money in on their own side', () => {
    expect(cells(-12.5)).toEqual(['$12.50', ''])
    expect(cells(12.5)).toEqual(['', '$12.50'])
  })
})
