import {
  COUNTS_TOWARD_EMERGENCY_FUND_HELP,
  COUNTS_TOWARD_EMERGENCY_FUND_NEEDS_SAVINGS,
} from '../../constants/accountTypes'
import { isTrackedAsset } from '../../utils/accountKinds'
import { CheckboxField } from '../ui'

interface Props {
  onBudget: boolean
  classification: 'asset' | 'liability' | null | undefined
  countsAsSavings: boolean
  checked: boolean
  onChange: (checked: boolean) => void
}

/** The "Counts toward emergency fund" toggle, for the account modals. Offered
 *  where Counts as savings is (an off-budget asset — `isTrackedAsset`), and
 *  disabled until that is on: the server refuses the flag without it
 *  (`canCountTowardEmergencyFund`). The modal clears the choice when Counts as
 *  savings goes off, so turning it back on does not quietly restore it. */
export function CountsTowardEmergencyFundField({
  onBudget,
  classification,
  countsAsSavings,
  checked,
  onChange,
}: Props) {
  if (!isTrackedAsset({ on_budget: onBudget, classification: classification ?? null })) {
    return null
  }
  return (
    <CheckboxField
      label="Counts toward emergency fund"
      hint={
        countsAsSavings
          ? COUNTS_TOWARD_EMERGENCY_FUND_HELP
          : COUNTS_TOWARD_EMERGENCY_FUND_NEEDS_SAVINGS
      }
      checked={countsAsSavings && checked}
      onCheckedChange={onChange}
      disabled={!countsAsSavings}
    />
  )
}
