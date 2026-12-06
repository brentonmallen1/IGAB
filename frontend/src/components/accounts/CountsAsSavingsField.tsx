import { COUNTS_AS_SAVINGS_HELP } from '../../constants/accountTypes'
import { isTrackedAsset } from '../../utils/accountKinds'
import { CheckboxField } from '../ui'

interface Props {
  onBudget: boolean
  classification: 'asset' | 'liability' | null | undefined
  checked: boolean
  onChange: (checked: boolean) => void
}

/** The "Counts as savings" toggle, for the account modals. Renders nothing
 *  unless the account is an off-budget asset — see `isTrackedAsset`. */
export function CountsAsSavingsField({ onBudget, classification, checked, onChange }: Props) {
  if (!isTrackedAsset({ on_budget: onBudget, classification: classification ?? null })) {
    return null
  }
  return (
    <CheckboxField
      label="Counts as savings"
      hint={COUNTS_AS_SAVINGS_HELP}
      checked={checked}
      onCheckedChange={onChange}
    />
  )
}
