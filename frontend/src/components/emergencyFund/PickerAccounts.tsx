import { useId } from 'react'
import type { FundAccountCandidate } from '../../api/emergencyFund'
import { useFormatters } from '../../hooks/useFormatters'
import { turnsOnSavings } from './pickerChoice'
import { Checkbox } from '../ui'
import { DialogSection } from '../common/Dialog/DialogLayout'

/** The picker's Accounts section: every off-budget account the fund may count. */
export function PickerAccounts({
  candidates,
  checked,
  onToggle,
}: {
  candidates: readonly FundAccountCandidate[]
  checked: ReadonlySet<string>
  onToggle: (id: string) => void
}) {
  const { formatMoney } = useFormatters()
  const base = useId()
  const alsoSavings = turnsOnSavings(candidates, checked)

  return (
    <DialogSection
      title="Accounts"
      description="Off-budget accounts only. An on-budget account’s money is already in its envelopes — tag the envelopes that hold it instead."
    >
      {candidates.length === 0 ? (
        <p className="ef-picker__empty">No off-budget accounts to choose from.</p>
      ) : (
        <ul className="ef-picker__accounts">
          {candidates.map((c) => {
            const id = `${base}-${c.id}`
            return (
              <li key={c.id} className="ef-picker__account">
                <label className="ef-picker__account-row" htmlFor={id}>
                  <Checkbox
                    id={id}
                    checked={checked.has(c.id)}
                    onCheckedChange={() => onToggle(c.id)}
                    aria-describedby={alsoSavings.has(c.id) ? `${id}-also` : undefined}
                  />
                  <span className="ef-picker__account-name">{c.name}</span>
                  <span className="ef-picker__account-balance tabular">
                    {formatMoney(c.balance)}
                  </span>
                </label>
                {alsoSavings.has(c.id) && (
                  <p id={`${id}-also`} className="ef-picker__also">
                    Also turns on Counts as savings
                  </p>
                )}
              </li>
            )
          })}
        </ul>
      )}
    </DialogSection>
  )
}
