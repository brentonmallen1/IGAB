import { useState } from 'react'
import { usePurchaseCandidates, type LinkedTransaction } from '../../api/wishlist'
import { useFormatters } from '../../hooks/useFormatters'
import { RadioGroup, SearchInput, type RadioOption } from '../ui'

const NONE = 'none'

interface Props {
  budgetId: string
  wishId: string
  /** The purchase date the suggestions sit around. */
  on: string
  quantity: number
  value: LinkedTransaction | null
  onChange: (txn: LinkedTransaction | null) => void
}

/**
 * Which register transaction a purchase was, if the person wants to say:
 * the server's likeliest few around the date (`purchase-candidates`), or a
 * search of the whole register by payee or memo. Optional, and it only
 * points — nothing about the transaction changes. The chosen one stays
 * listed while the search moves on, so a choice never vanishes from view.
 */
export function RegisterLinkPicker({ budgetId, wishId, on, quantity, value, onChange }: Props) {
  const { formatMoney, formatDayMonth } = useFormatters()
  const [q, setQ] = useState('')
  const { data: found = [], isFetching } = usePurchaseCandidates(budgetId, wishId, {
    on,
    quantity,
    q: q.trim(),
  })
  const rows = value && !found.some((t) => t.id === value.id) ? [value, ...found] : found

  const option = (t: LinkedTransaction): RadioOption<string> => ({
    value: t.id,
    label: (
      <span className="flex flex-wrap items-baseline justify-between gap-x-md">
        <span>{t.payee ?? 'No payee'}</span>
        <span className="tabular-nums">{formatMoney(t.amount)}</span>
      </span>
    ),
    hint: `${formatDayMonth(t.on)} · ${t.account}`,
  })

  return (
    <div className="flex flex-col gap-sm">
      <SearchInput
        aria-label="Search the register"
        placeholder="Search the register by payee or memo"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onClear={() => setQ('')}
      />
      <RadioGroup
        label={
          q.trim()
            ? 'Spending that matches'
            : `Spending around ${formatDayMonth(on)} that looks like it`
        }
        value={value?.id ?? NONE}
        onValueChange={(id) =>
          onChange(id === NONE ? null : (rows.find((t) => t.id === id) ?? null))
        }
        options={[{ value: NONE, label: 'Don’t link one' }, ...rows.map(option)]}
      />
      {!isFetching && rows.length === 0 && (
        <p className="m-0 text-sm text-fg-muted">
          {q.trim() ? 'Nothing in the register matches.' : 'No spending near that day.'}
        </p>
      )}
    </div>
  )
}
