import { RefreshCw } from 'lucide-react'
import { useState, type ReactNode } from 'react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import {
  BLEND_LABEL,
  useCheckProperty,
  type PropertyReadings,
  type PropertyValuationSettings,
  type ValuePoint,
} from '../../../api/propertyValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { today as localToday } from '../../../utils/dates'
import { useUndoToast } from '../../../utils/toastUndo'
import { Surface } from '../../common/Surface'
import {
  Badge,
  Banner,
  Button,
  Facts,
  Table,
  TableCell,
  TableHeaderCell,
  TableRow,
  Tabs,
  type Fact,
} from '../../ui'
import { PropertyValueChart } from './PropertyValueChart'
import { homeType, netWorthStartNote, rentSeries, sourceRows, valueSeries } from './propertyView'

type Tab = 'register' | 'sources' | 'details' | 'sales' | 'tax' | 'rent'

interface Props {
  budgetId: string
  assetId: string
  readings: PropertyReadings
  settings: PropertyValuationSettings
  /** The value register, any order: the chart's recorded line. */
  recorded: ValuePoint[]
  /** When the household bought the house (`Asset.acquired_on`). */
  acquiredOn: string | null
  /** The register table: the first tab. */
  register: ReactNode
}

/**
 * A tracked house's value read online: when it was read, by which sites,
 * Check now, the estimators' chart, and the rest in tabs — the register
 * first, the house's facts behind their own tab so they don't crowd the chart.
 */
export function PropertySection({
  budgetId,
  assetId,
  readings,
  settings,
  recorded,
  acquiredOn,
  register,
}: Props) {
  const check = useCheckProperty(budgetId)
  const notify = useUndoToast()
  const { formatMoney, formatDate, formatDateTime } = useFormatters()
  const [tab, setTab] = useState<Tab>('register')
  const isMobile = useIsMobile()

  const profile = readings.profile
  if (!profile) return null

  const order = Object.keys(settings.estimator_labels)
  const values = valueSeries(readings, order)
  const rents = rentSeries(readings)
  const details = readings.details
  const chosenBlend = readings.blends[readings.blend]
  // The site's name as the settings' catalog serves it.
  const siteLabel = (site: string) => settings.catalog.find((p) => p.key === site)?.label ?? site
  const startNote = netWorthStartNote(acquiredOn, readings.net_worth_start, formatMoney, formatDate)
  const facts = [
    ...(acquiredOn ? [{ label: 'Bought', value: formatDate(acquiredOn) }] : []),
    ...(details ? houseFacts(details.facts, formatMoney, formatDate) : []),
  ]

  async function handleCheck() {
    try {
      const result = await check.mutateAsync(assetId)
      const failed = Object.keys(result.failed).length
      if (result.recorded_value !== null) {
        notify(
          `Recorded ${formatMoney(result.recorded_value)}${failed ? ` · ${failed} site${failed === 1 ? '' : 's'} failed` : ''}`,
          'latest'
        )
      } else if (result.register_note) {
        toast(result.register_note)
      } else if (result.landed.length === 0) {
        toast.error(result.profile?.last_error ?? 'No site answered.')
      } else {
        toast.success('Read')
      }
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not check the value'))
    }
  }

  // Short labels on a phone, where five long ones ran off the edge.
  const tabs: { value: Tab; label: string }[] = [
    { value: 'register', label: isMobile ? 'Register' : 'Value register' },
    { value: 'sources', label: 'Sources' },
    ...(facts.length || startNote ? [{ value: 'details' as const, label: 'Details' }] : []),
    ...(details?.price_history.length
      ? [{ value: 'sales' as const, label: isMobile ? 'Sales' : 'Sale history' }]
      : []),
    ...(details?.tax_history.length
      ? [{ value: 'tax' as const, label: isMobile ? 'Tax' : 'Tax history' }]
      : []),
    ...(rents.length ? [{ value: 'rent' as const, label: 'Rent' }] : []),
  ]
  const current = tabs.some((t) => t.value === tab) ? tab : 'register'

  return (
    <Surface variant="raised" className="flex flex-col gap-md p-lg">
      <div className="flex items-start gap-sm">
        <div className="flex min-w-0 flex-col gap-2xs">
          <h2 className="m-0 flex items-center gap-sm text-base font-semibold text-fg">
            Value online
            {!profile.enabled && <Badge tone="warning">Tracking off</Badge>}
          </h2>
          <span className="text-sm text-fg-secondary">{profile.address}</span>
        </div>
        <Button className="ms-auto shrink-0" busy={check.isPending} onClick={handleCheck}>
          <RefreshCw aria-hidden />
          Check now
        </Button>
      </div>

      <Facts
        items={[
          {
            label: 'Last checked',
            value: profile.last_checked_at ? formatDateTime(profile.last_checked_at) : 'Never',
          },
          {
            label: 'Next check',
            value:
              settings.cadence === 'off' || !profile.enabled
                ? 'Off'
                : profile.next_check_on
                  ? formatDate(profile.next_check_on)
                  : 'Next run',
          },
          {
            label: 'Sites',
            value: (
              <span className="flex flex-wrap gap-xs">
                {settings.providers.map((site) => {
                  const status = profile.provider_status[site]
                  return (
                    <Badge
                      key={site}
                      tone={!status ? 'neutral' : status.ok ? 'positive' : 'negative'}
                    >
                      {siteLabel(site)}
                      {status && !status.ok ? ' — failed' : ''}
                    </Badge>
                  )
                })}
              </span>
            ),
          },
        ]}
      />
      {profile.last_error && (
        <Banner tone="negative" title="The last check read nothing">
          {profile.last_error}
        </Banner>
      )}

      <PropertyValueChart
        readings={readings}
        recorded={recorded}
        order={order}
        today={localToday()}
      />

      <Tabs label="House history" value={current} onValueChange={setTab} options={tabs} />
      {current === 'register' && register}
      {current === 'sources' && (
        <Table
          label="Sources"
          head={
            <>
              <TableHeaderCell>Estimate</TableHeaderCell>
              <TableHeaderCell align="end">Latest</TableHeaderCell>
              <TableHeaderCell align="end">
                Against the {BLEND_LABEL[readings.blend].toLowerCase()}
              </TableHeaderCell>
              <TableHeaderCell>As of</TableHeaderCell>
            </>
          }
        >
          {sourceRows(values, chosenBlend).map((row) => (
            <TableRow key={row.estimator}>
              <TableCell>{row.label}</TableCell>
              <TableCell align="end">{formatMoney(row.latest.value)}</TableCell>
              <TableCell align="end" quiet>
                {row.vsBlend === null
                  ? '—'
                  : `${row.vsBlend >= 0 ? '+' : '−'}${Math.abs(row.vsBlend * 100).toFixed(1)}%`}
              </TableCell>
              <TableCell quiet>{formatDate(row.latest.date)}</TableCell>
            </TableRow>
          ))}
          {settings.providers
            .filter((site) => profile.provider_status[site]?.ok === false)
            .map((site) => (
              <TableRow key={`failed-${site}`}>
                <TableCell>{siteLabel(site)}</TableCell>
                <TableCell colSpan={3} quiet>
                  {profile.provider_status[site]?.error}
                </TableCell>
              </TableRow>
            ))}
        </Table>
      )}
      {current === 'details' && (
        <>
          <Facts items={facts} />
          {startNote && <p className="text-sm text-fg-muted">{startNote}</p>}
        </>
      )}
      {current === 'sales' && details && (
        <Table
          label="Sale history"
          head={
            <>
              <TableHeaderCell>Date</TableHeaderCell>
              <TableHeaderCell>Event</TableHeaderCell>
              <TableHeaderCell align="end">Price</TableHeaderCell>
              <TableHeaderCell>Source</TableHeaderCell>
            </>
          }
        >
          {[...details.price_history]
            .sort((a, b) => b.date.localeCompare(a.date))
            .map((e, i) => (
              <TableRow key={`${e.date}-${i}`}>
                <TableCell quiet>{formatDate(e.date)}</TableCell>
                <TableCell>{e.event}</TableCell>
                <TableCell align="end">{e.price === null ? '—' : formatMoney(e.price)}</TableCell>
                <TableCell quiet>{e.source ?? ''}</TableCell>
              </TableRow>
            ))}
        </Table>
      )}
      {current === 'tax' && details && (
        <Table
          label="Tax history"
          head={
            <>
              <TableHeaderCell>Year</TableHeaderCell>
              <TableHeaderCell align="end">Assessed</TableHeaderCell>
              <TableHeaderCell align="end">Tax paid</TableHeaderCell>
            </>
          }
        >
          {[...details.tax_history]
            .sort((a, b) => b.year - a.year)
            .map((t) => (
              <TableRow key={t.year}>
                <TableCell>{t.year}</TableCell>
                <TableCell align="end">
                  {t.assessment === null ? '—' : formatMoney(t.assessment)}
                </TableCell>
                <TableCell align="end">
                  {t.tax_paid === null ? '—' : formatMoney(t.tax_paid)}
                </TableCell>
              </TableRow>
            ))}
        </Table>
      )}
      {current === 'rent' && (
        <Table
          label="Rent estimates"
          head={
            <>
              <TableHeaderCell>Month</TableHeaderCell>
              {rents.map((s) => (
                <TableHeaderCell key={s.estimator} align="end">
                  {s.label}
                </TableHeaderCell>
              ))}
            </>
          }
        >
          {rentMonths(rents).map(([day, byEstimator]) => (
            <TableRow key={day}>
              <TableCell quiet>{formatDate(day)}</TableCell>
              {rents.map((s) => (
                <TableCell key={s.estimator} align="end">
                  {byEstimator[s.estimator] === undefined
                    ? '—'
                    : `${formatMoney(byEstimator[s.estimator])}/mo`}
                </TableCell>
              ))}
            </TableRow>
          ))}
        </Table>
      )}
    </Surface>
  )
}

/** Rent readings by day, newest first. */
function rentMonths(rents: PropertyReadings['series']): [string, Record<string, number>][] {
  const byDay = new Map<string, Record<string, number>>()
  for (const s of rents) {
    for (const p of s.points) {
      const row = byDay.get(p.date) ?? {}
      row[s.estimator] = p.value
      byDay.set(p.date, row)
    }
  }
  return [...byDay.entries()].sort((a, b) => b[0].localeCompare(a[0]))
}

function houseFacts(
  f: NonNullable<PropertyReadings['details']>['facts'],
  money: (n: number) => string,
  date: (d: string) => string
): Fact[] {
  const out: Fact[] = []
  if (f.beds !== null || f.baths !== null) {
    out.push({ label: 'Beds · baths', value: `${f.beds ?? '—'} · ${f.baths ?? '—'}` })
  }
  if (f.living_area_sqft !== null) {
    out.push({ label: 'Living area', value: `${f.living_area_sqft.toLocaleString()} sq ft` })
  }
  if (f.lot_size !== null) {
    out.push({
      label: 'Lot',
      value: `${f.lot_size.toLocaleString()}${f.lot_units ? ` ${f.lot_units}` : ''}`,
    })
  }
  if (f.year_built !== null) out.push({ label: 'Built', value: String(f.year_built) })
  if (f.home_type) out.push({ label: 'Type', value: homeType(f.home_type) })
  // Served only while the house is on the market.
  if (f.list_price !== null) out.push({ label: 'Asking', value: money(f.list_price) })
  if (f.last_sold_price !== null) {
    out.push({
      label: 'Last sold',
      value: `${money(f.last_sold_price)}${f.last_sold_on ? ` · ${date(f.last_sold_on)}` : ''}`,
    })
  }
  if (f.tax_assessed_value !== null) {
    out.push({ label: 'Assessed', value: money(f.tax_assessed_value) })
  }
  if (f.hoa_monthly !== null) out.push({ label: 'HOA', value: `${money(f.hoa_monthly)}/mo` })
  return out
}

/**
 * A house with no address yet: what giving one would do, and the button
 * that opens the dialog to give it.
 */
export function TrackOnlineBanner({
  blend,
  onAddAddress,
}: {
  blend: PropertyValuationSettings['blend']
  onAddAddress: () => void
}) {
  return (
    <Banner
      tone="neutral"
      title="Read this house's value online"
      actions={<Button onClick={onAddAddress}>Add the address</Button>}
    >
      With its address, the estimates from Zillow, Redfin and Realtor.com are read on the schedule
      in Settings › Property values, and their {BLEND_LABEL[blend].toLowerCase()} is recorded as its
      value.
    </Banner>
  )
}
