import { ExternalLink } from 'lucide-react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  useSetVehicleKey,
  useUpdateVehicleSettings,
  useVehicleSettings,
} from '../../../api/vehicleValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { CHECK_CADENCE_OPTIONS } from '../../../utils/checkCadence'
import { Banner, Facts, Field, SegmentedControl, buttonVariants, cn } from '../../ui'
import { ProviderKeyField, type KeySource } from '../valueChecks/ProviderKeyField'
import { creditsSpent, monthsOfCredits } from '../valueChecks/valueChecksView'

const KEY_STATE: Record<KeySource, { shown: string; hint: string }> = {
  budget: {
    shown: 'Saved on this budget',
    hint: 'Stored encrypted and never shown again. Replace it, or remove it to use the server’s.',
  },
  environment: {
    shown: 'The server’s key (CAR_API_KEY)',
    hint: 'A key saved here is used for this budget instead.',
  },
  none: {
    shown: 'No key',
    hint: 'Get one at carapi.dev. The free plan reads about 50 cars a month.',
  },
}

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

  const cars = `${settings.cars} ${settings.cars === 1 ? 'car' : 'cars'}`
  const months = monthsOfCredits(settings.credits_remaining, settings.monthly_cost)
  const renews = settings.credits_renew_at
    ? formatDate(settings.credits_renew_at.slice(0, 10))
    : null

  return (
    <>
      {creditsSpent(settings.credits_remaining) && (
        <Banner tone="warning" title="No CarAPI credits left">
          Checks wait until the credits renew{renews ? ` on ${renews}` : ''}. To check sooner,
          change plan on your CarAPI account.
        </Banner>
      )}
      {settings.store_key_problem && (
        <Banner tone="warning" title="A key cannot be saved on this budget">
          {settings.store_key_problem}
        </Banner>
      )}

      <ProviderKeyField
        source={settings.key_source}
        storeProblem={settings.store_key_problem}
        states={KEY_STATE}
        pending={setKey.isPending}
        save={setKey.mutateAsync}
      />

      <Field
        inline="desktop"
        group
        className="settings-field"
        label="Check"
        hint={
          settings.cadence === 'off'
            ? 'Nothing is read on a schedule. Check now on a car still works.'
            : `About ${settings.monthly_cost} credits a month: ${settings.check_cost} a check, ${cars} tracked.`
        }
      >
        <SegmentedControl
          label="How often cars are read"
          value={settings.cadence}
          onValueChange={(cadence) =>
            update.mutate(
              { cadence },
              { onError: (err) => toast.error(apiErrorMessage(err, 'Could not save')) }
            )
          }
          options={CHECK_CADENCE_OPTIONS}
        />
      </Field>

      <Field
        group
        className="settings-field"
        label="Names"
        hint="CarAPI knows a car by its make and model as its list spells them — mercedes-benz, 3-series."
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
