import toast from 'react-hot-toast'
import { useReportSettings, useSetReportSettings } from '../../../api/reports'
import { apiErrorMessage } from '../../../api/client'
import { Field, Switch } from '../../ui'
import './SpreadSinkingFundsToggle.css'

interface Props {
  budgetId: string | null
  /** How many Essential categories are also Long-term expense (served by the
   *  Essentials and Emergency Fund reports). With none, spreading has nothing
   *  to spread: the switch would change no figure, so it is replaced by a
   *  sentence saying why. Null where the count is not known (the Guide's
   *  sizer, whose figure may be read from bound categories): the switch shows. */
  longTermEssentials: number | null
}

/**
 * The budget's "spread yearly bills" setting, where the essentials figure is
 * read: the Essentials report, the Emergency Fund report and the Guide's
 * sizer. One setting for the whole budget (`services/report_settings.py`) —
 * flipping it here moves the Overview card and the Guide's targets too, so
 * the mutation stales all of them, and the change undoes like any other.
 *
 * A Switch, because flipping it saves at once (there is no Save). The Field
 * names it with the label and describes it with the hint, so the hint is not
 * read as part of its name.
 */
export function SpreadSinkingFundsToggle({ budgetId, longTermEssentials }: Props) {
  const { data } = useReportSettings(budgetId)
  const setSettings = useSetReportSettings(budgetId)
  const checked = data?.spread_sinking_funds ?? true

  if (longTermEssentials === 0) {
    return (
      <p className="spread-toggle__hint spread-toggle--none">
        No Essential category is also a Long-term expense, so there are no yearly bills to spread
        over 12 months: every figure here is as paid. Tag a yearly bill&apos;s category Long-term
        expense and a switch to spread it appears.
      </p>
    )
  }

  return (
    <Field
      inline
      className="spread-toggle"
      label="Spread yearly bills over 12 months"
      hint="Bills in Long-term expense categories count as a twelfth a month in essentials, targets and runway. Charts of what you spent stay as paid."
    >
      <Switch
        checked={checked}
        disabled={!data || setSettings.isPending}
        onCheckedChange={(on) =>
          setSettings.mutate(
            { spread_sinking_funds: on },
            { onError: (err) => toast.error(apiErrorMessage(err, 'Could not save the setting')) }
          )
        }
      />
    </Field>
  )
}
