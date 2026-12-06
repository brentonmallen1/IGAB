import { useUpdateCategory } from '../../../api/categories'
import { apiErrorMessage } from '../../../api/client'
import type { Category, SavingsMode } from '../../../types'
import { systemTagName } from '../../settings/TagsPanel/systemTagHelp'
import { DEFAULT_MARKER, SAVINGS_MODE_OPTIONS } from '../../../utils/savingsModes'
import { GuideTabLink } from '../../guide/GuideTabLink'
import { Button, RadioGroup } from '../../ui'
import './SavingsModeField.css'

interface Props {
  category: Category
  budgetId: string
  /** System keys of the tags on this category, for the conflict line. */
  tagKeys: readonly string[]
}

/**
 * How a savings category's money counts as saved: while it's in the budget, or
 * when it leaves the budget.
 *
 * Renders only for a category the server calls a savings category
 * (`savings_role`). Which option is checked is the served role, never a
 * re-derivation of the tags' default: with no stored choice the role IS the
 * default, so that option carries "(default)"; with a stored choice the marker
 * is dropped and "Use default" clears it. Saved through the category update,
 * which the change log records, so Cmd+Z undoes it.
 */
export function SavingsModeField({ category, budgetId, tagKeys }: Props) {
  const update = useUpdateCategory(budgetId)
  if (category.savings_role === 'none') return null

  const role = category.savings_role
  const explicit = category.savings_mode !== null
  const sinkingFundToo = tagKeys.includes('long_term_expense')

  function choose(mode: SavingsMode | null) {
    if (mode === category.savings_mode) return
    update.mutate({ id: category.id, savings_mode: mode })
  }

  return (
    <div className="savings-mode">
      <RadioGroup
        label="Counts as saved:"
        value={role}
        onValueChange={choose}
        options={SAVINGS_MODE_OPTIONS.map((choice) => ({
          value: choice.mode,
          label: (
            <>
              {choice.label}
              {!explicit && role === choice.mode && (
                <>
                  {' '}
                  <span className="savings-mode__default">{DEFAULT_MARKER}</span>
                </>
              )}
            </>
          ),
          hint: choice.consequence,
          disabled: update.isPending,
        }))}
      />
      <GuideTabLink tab="aside" anchor="savings-modes">
        How this counts
      </GuideTabLink>
      {explicit && (
        <Button
          variant="link"
          size="sm"
          className="savings-mode__reset"
          onClick={() => choose(null)}
          disabled={update.isPending}
        >
          Use default
        </Button>
      )}
      {sinkingFundToo && (
        <p className="savings-mode__conflict">
          {/* Named from the served role, not a client list of savings tags:
              Savings and Emergency fund both reach here. */}
          Also tagged {systemTagName('long_term_expense')}: it counts as savings, not as a sinking
          fund.
        </p>
      )}
      {update.isError && (
        <p className="inspector-error" role="alert">
          {apiErrorMessage(update.error, 'Could not save how this category counts')}
        </p>
      )}
    </div>
  )
}
