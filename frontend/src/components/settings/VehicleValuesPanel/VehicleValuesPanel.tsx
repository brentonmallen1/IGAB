import { ExternalLink } from 'lucide-react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  useSetVehicleKey,
  useUpdateVehicleSettings,
  useVehicleSettings,
} from '../../../api/vehicleValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { toISODate } from '../../../utils/dates'
import { Banner, Facts, Field, buttonVariants, cn } from '../../ui'
import { CheckCadenceField } from '../valueChecks/CheckCadenceField'
import { ProviderKeyField } from '../valueChecks/ProviderKeyField'
import { creditsSpent, monthsOfCredits } from '../valueChecks/valueChecksView'

/**
 * Settings › Car values: the CarAPI key, how often cars are read, and the
 * credits it costs. As Property values: each row saves as it changes and is
 * recorded (⌘Z puts it back), except the key; every cost is served.
 */
export function VehicleValuesPanel({ budgetId }: { budgetId: string }) {
  const { data: settings } = useVehicleSettings(budgetId)
  const update = useUpdateVehicleSettings(budgetId)
  const setKey = useSetVehicleKey(budgetId)
  const { formatDate, formatDateTime } = useFormatters()

  if (!settings) return null

  const months = monthsOfCredits(settings.credits_remaining, settings.monthly_cost)
  // The renewal is an instant; say the reader's own day of it, not UTC's.
  const renews = settings.credits_renew_at
    ? formatDate(toISODate(new Date(settings.credits_renew_at)))
    : null

  return (
    <>
      {creditsSpent(settings.credits_remaining) && (
        <Banner tone="warning" title="No CarAPI credits left">
          Checks wait until the credits renew{renews ? ` on ${renews}` : ''}. To check sooner,
          change plan on your CarAPI account.
        </Banner>
      )}

      <ProviderKeyField
        source={settings.key_source}
        storeProblem={settings.store_key_problem}
        envVar="CAR_API_KEY"
        getOne="Get one at carapi.dev. The free plan reads about 50 cars a month."
        pending={setKey.isPending}
        save={setKey.mutateAsync}
      />

      <CheckCadenceField
        cadence={settings.cadence}
        monthlyCost={settings.monthly_cost}
        checkCost={settings.check_cost}
        noun={['car', 'cars']}
        tracked={settings.cars}
        onChange={(cadence) =>
          update.mutate(
            { cadence },
            { onError: (err) => toast.error(apiErrorMessage(err, 'Could not save')) }
          )
        }
      />

      <Field
        group
        className="settings-field"
        label="Names"
        hint="CarAPI knows a car by the make and model on its list. Spaces are fine: 3 Series is sent as 3-series."
      >
        <a
          className={cn(buttonVariants({ variant: 'link', size: 'sm' }), 'gap-xs')}
          href={settings.supported_list_url}
          target="_blank"
          rel="noreferrer noopener"
        >
          CarAPI’s supported cars
          <ExternalLink aria-hidden />
        </a>
      </Field>

      {settings.credits_remaining !== null && (
        <Field group className="settings-field" label="Credits">
          <Facts
            items={[
              { label: 'Left', value: String(settings.credits_remaining) },
              ...(renews ? [{ label: 'Renew', value: renews }] : []),
              ...(months ? [{ label: 'Lasts', value: `${months} at this pace` }] : []),
              ...(settings.credits_seen_at
                ? [{ label: 'Read', value: formatDateTime(settings.credits_seen_at) }]
                : []),
            ]}
          />
        </Field>
      )}
    </>
  )
}
