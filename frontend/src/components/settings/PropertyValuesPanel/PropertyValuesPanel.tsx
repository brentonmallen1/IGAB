import { useState } from 'react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  BLEND_LABEL,
  BLEND_METHODS,
  usePropertySettings,
  useSetPropertyKey,
  useUpdatePropertySettings,
  type BlendMethod,
  type PropertyValuationSettings,
  type ProviderKey,
} from '../../../api/propertyValues'
import { useFormatters } from '../../../hooks/useFormatters'
import {
  Banner,
  Button,
  CheckboxField,
  Field,
  Input,
  LockedValue,
  Meter,
  SegmentedControl,
} from '../../ui'
import { CHECK_CADENCE_OPTIONS } from '../../../utils/checkCadence'
import { creditsSpent, monthsOfCredits } from './propertySettingsView'

const BLEND_HINT: Record<BlendMethod, string> = {
  median: 'The middle estimate. One site far off the others does not move it.',
  mean: 'The average of every estimate. Each site pulls on it equally.',
}

const KEY_STATE: Record<PropertyValuationSettings['key_source'], { shown: string; hint: string }> =
  {
    budget: {
      shown: 'Saved on this budget',
      hint: 'Stored encrypted and never shown again. Replace it, or remove it to use the server’s.',
    },
    environment: {
      shown: 'The server’s key (REALTY_API_KEY)',
      hint: 'A key saved here is used for this budget instead.',
    },
    none: {
      shown: 'No key',
      hint: 'Get one at realtyapi.io. Zillow has to be unlocked on that account before it answers.',
    },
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
  const [editingKey, setEditingKey] = useState(false)
  const [keyText, setKeyText] = useState('')

  if (!settings) return null

  const save = (body: Parameters<typeof update.mutate>[0]) =>
    update.mutate(body, {
      onError: (err) => toast.error(apiErrorMessage(err, 'Could not save')),
    })

  async function saveKey(apiKey: string | null) {
    try {
      await setKey.mutateAsync(apiKey)
      setEditingKey(false)
      setKeyText('')
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not save the key'))
    }
  }

  const toggleSite = (site: ProviderKey, on: boolean) => {
    const next = on ? [...settings.providers, site] : settings.providers.filter((p) => p !== site)
    save({ providers: next })
  }

  const keyState = KEY_STATE[settings.key_source]
  const houses = `${settings.houses} ${settings.houses === 1 ? 'house' : 'houses'}`
  const months = monthsOfCredits(settings.credits_remaining, settings.monthly_cost)

  return (
    <>
      {creditsSpent(settings.credits_remaining) && (
        <Banner tone="warning" title="No RealtyAPI credits left">
          Checks wait until the credits renew at the start of the account’s billing period. To check
          sooner, add credits or change plan on your RealtyAPI account.
        </Banner>
      )}
      {settings.store_key_problem && (
        <Banner tone="warning" title="A key cannot be saved on this budget">
          {settings.store_key_problem}
        </Banner>
      )}

      <Field label="API key" hint={keyState.hint} className="settings-field">
        {editingKey ? (
          <form
            className="flex flex-wrap items-center gap-sm"
            onSubmit={(e) => {
              e.preventDefault()
              if (keyText.trim()) saveKey(keyText.trim())
            }}
          >
            <Input
              className="min-w-0 flex-1"
              type="password"
              autoComplete="off"
              autoFocus
              value={keyText}
              onChange={(e) => setKeyText(e.target.value)}
              placeholder="Paste the key"
            />
            <Button type="submit" variant="primary" busy={setKey.isPending}>
              Save
            </Button>
            <Button onClick={() => setEditingKey(false)}>Cancel</Button>
          </form>
        ) : (
          <div className="flex flex-wrap items-center gap-sm">
            <LockedValue className="min-w-0 flex-1">{keyState.shown}</LockedValue>
            <Button disabled={!!settings.store_key_problem} onClick={() => setEditingKey(true)}>
              {settings.key_source === 'budget' ? 'Replace' : 'Add a key'}
            </Button>
            {settings.key_source === 'budget' && (
              <Button variant="danger" busy={setKey.isPending} onClick={() => saveKey(null)}>
                Remove
              </Button>
            )}
          </div>
        )}
      </Field>

      <Field
        inline="desktop"
        group
        className="settings-field"
        label="Check"
        hint={
          settings.cadence === 'off'
            ? 'Nothing is read on a schedule. Check now on a house still works.'
            : `About ${settings.monthly_cost} credits a month: ${settings.check_cost} a check, ${houses} tracked.`
        }
      >
        <SegmentedControl
          label="How often houses are read"
          value={settings.cadence}
          onValueChange={(cadence) => save({ cadence })}
          options={CHECK_CADENCE_OPTIONS}
        />
      </Field>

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
