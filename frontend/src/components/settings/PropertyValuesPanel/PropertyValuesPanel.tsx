import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  BLEND_LABEL,
  BLEND_METHODS,
  usePropertySettings,
  useSetPropertyKey,
  useUpdatePropertySettings,
  type BlendMethod,
  type ProviderKey,
} from '../../../api/propertyValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { Banner, CheckboxField, Field, Meter, SegmentedControl } from '../../ui'
import { CheckCadenceField } from '../valueChecks/CheckCadenceField'
import { ProviderKeyField } from '../valueChecks/ProviderKeyField'
import { creditsSpent, monthsOfCredits } from '../valueChecks/valueChecksView'

const BLEND_HINT: Record<BlendMethod, string> = {
  median: 'The middle estimate. One site far off the others does not move it.',
  mean: 'The average of every estimate. Each site pulls on it equally.',
}

/**
 * Settings › Property values: the RealtyAPI key, how often houses are read,
 * which sites are asked, how their estimates become one value, and the
 * credits it all costs. Each row saves as it changes, as a recorded change
 * (⌘Z puts it back) — except the key, a credential the change log never
 * holds. Every cost is served: the client says what the server worked out.
 */
export function PropertyValuesPanel({ budgetId }: { budgetId: string }) {
  const { data: settings } = usePropertySettings(budgetId)
  const update = useUpdatePropertySettings(budgetId)
  const setKey = useSetPropertyKey(budgetId)
  const { formatDateTime } = useFormatters()

  if (!settings) return null

  const save = (body: Parameters<typeof update.mutate>[0]) =>
    update.mutate(body, {
      onError: (err) => toast.error(apiErrorMessage(err, 'Could not save')),
    })

  const toggleSite = (site: ProviderKey, on: boolean) => {
    const next = on ? [...settings.providers, site] : settings.providers.filter((p) => p !== site)
    save({ providers: next })
  }

  const months = monthsOfCredits(settings.credits_remaining, settings.monthly_cost)

  return (
    <>
      {creditsSpent(settings.credits_remaining) && (
        <Banner tone="warning" title="No RealtyAPI credits left">
          Checks wait until the credits renew at the start of the account’s billing period. To check
          sooner, add credits or change plan on your RealtyAPI account.
        </Banner>
      )}

      <ProviderKeyField
        source={settings.key_source}
        storeProblem={settings.store_key_problem}
        envVar="REALTY_API_KEY"
        getOne="Get one at realtyapi.io. Zillow has to be unlocked on that account before it answers."
        pending={setKey.isPending}
        save={setKey.mutateAsync}
      />

      <CheckCadenceField
        cadence={settings.cadence}
        monthlyCost={settings.monthly_cost}
        checkCost={settings.check_cost}
        noun={['house', 'houses']}
        tracked={settings.houses}
        onChange={(cadence) => save({ cadence })}
      />

      <Field
        inline="desktop"
        group
        className="settings-field"
        label="Recorded value"
        hint={`${BLEND_HINT[settings.blend]} Both lines are drawn on the house's chart; this one goes into its value register and net worth.`}
      >
        <SegmentedControl
          label="How the estimates become one value"
          value={settings.blend}
          onValueChange={(blend) => save({ blend })}
          options={BLEND_METHODS.map((m) => ({ value: m, label: BLEND_LABEL[m] }))}
        />
      </Field>

      <Field group className="settings-field" label="Sites">
        <div className="flex flex-col gap-sm">
          {settings.catalog.map((site) => {
            const on = settings.providers.includes(site.key)
            const last = on && settings.providers.length === 1
            const estimates = site.estimators
              .map((e) => settings.estimator_labels[e] ?? e)
              .join(', ')
            return (
              <CheckboxField
                key={site.key}
                label={site.label}
                hint={
                  `${site.per_check} credit${site.per_check === 1 ? '' : 's'} a check` +
                  (site.once ? `, ${site.once} more the first time` : '') +
                  ` · ${estimates}` +
                  (last ? ' · at least one site is needed' : '')
                }
                checked={on}
                disabled={last || update.isPending}
                onCheckedChange={(checked) => toggleSite(site.key, checked)}
              />
            )
          })}
        </div>
      </Field>

      {settings.credits_limit !== null && settings.credits_remaining !== null && (
        <Field
          group
          className="settings-field"
          label="Credits"
          hint={
            (settings.credits_seen_at ? `Read ${formatDateTime(settings.credits_seen_at)}` : '') +
            (months === null ? '' : ` · lasts ${months} at this pace`)
          }
        >
          <div className="flex flex-col gap-xs">
            <span className="text-sm text-fg tabular-nums">
              {settings.credits_remaining} of {settings.credits_limit} left
            </span>
            <Meter
              label="RealtyAPI credits left"
              value={settings.credits_remaining / Math.max(1, settings.credits_limit)}
              valueText={`${settings.credits_remaining} of ${settings.credits_limit} left`}
            />
          </div>
        </Field>
      )}
    </>
  )
}
