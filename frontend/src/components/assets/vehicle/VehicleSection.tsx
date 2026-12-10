import { useState, type ReactNode } from 'react'
import type { ValuePoint } from '../../../api/propertyValues'
import {
  useCheckVehicle,
  type VehicleReadings,
  type VehicleValuationSettings,
} from '../../../api/vehicleValues'
import { useFormatters } from '../../../hooks/useFormatters'
import { useIsMobile } from '../../../hooks/useMediaQuery'
import { Surface } from '../../common/Surface'
import {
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
import { ValueOnlineHeader } from '../valueOnline/ValueOnlineHeader'
import { checkOutcome } from '../valueOnline/valueOnline'
import { VehicleValueChart } from './VehicleValueChart'
import { sourceRows } from '../property/propertyView'
import { carName, decodedFacts, latestRange } from './vehicleView'

type Tab = 'register' | 'sources' | 'details'

interface Props {
  budgetId: string
  assetId: string
  readings: VehicleReadings
  settings: VehicleValuationSettings
  /** The value register, any order: the chart's recorded line. */
  recorded: ValuePoint[]
  acquiredOn: string | null
  /** The register table: the first tab. */
  register: ReactNode
}

/**
 * A tracked car's value read from CarAPI: Check now, the best case and its
 * range, the chart, and the register and the two figures in tabs. The best
 * case — the higher figure — is what the register records and net worth
 * counts; the lower one is shown so the best case is read as one.
 */
export function VehicleSection({
  budgetId,
  assetId,
  readings,
  settings,
  recorded,
  acquiredOn,
  register,
}: Props) {
  const check = useCheckVehicle(budgetId)
  const { formatMoney, formatDate } = useFormatters()
  const [tab, setTab] = useState<Tab>('register')
  const isMobile = useIsMobile()

  const profile = readings.profile
  if (!profile) return null

  const latest = latestRange(readings.range)
  const sources = readings.series.filter((s) => s.points.length > 0)
  const rangeFacts: Fact[] = latest
    ? [
        { label: 'Best case', value: formatMoney(latest.high) },
        ...(latest.low !== latest.high
          ? [{ label: 'Range', value: `${formatMoney(latest.low)}–${formatMoney(latest.high)}` }]
          : []),
      ]
    : []
  const details: Fact[] = [
    ...(acquiredOn ? [{ label: 'Bought', value: formatDate(acquiredOn) }] : []),
    ...decodedFacts(profile),
    {
      label: 'Odometer',
      value:
        profile.odometer_miles === null
          ? 'Not given'
          : `${profile.odometer_miles.toLocaleString()} mi` +
            (profile.odometer_on ? ` · ${formatDate(profile.odometer_on)}` : ''),
    },
  ]

  async function handleCheck() {
    const result = await check.mutateAsync(assetId)
    return checkOutcome(
      {
        recorded_value: result.recorded_value,
        register_note: result.register_note,
        landed: result.landed.length,
        failed: result.failed && result.landed.length ? '1 figure failed' : null,
        last_error: result.failed ?? result.profile?.last_error ?? null,
      },
      formatMoney
    )
  }

  const tabs: { value: Tab; label: string }[] = [
    { value: 'register', label: isMobile ? 'Register' : 'Value register' },
    ...(sources.length ? [{ value: 'sources' as const, label: 'Sources' }] : []),
    { value: 'details', label: 'Details' },
  ]
  const current = tabs.some((t) => t.value === tab) ? tab : 'register'

  return (
    <Surface variant="raised" className="flex flex-col gap-md p-lg">
      <ValueOnlineHeader
        subtitle={carName(profile)}
        enabled={profile.enabled}
        cadence={settings.cadence}
        lastCheckedAt={profile.last_checked_at}
        nextCheckOn={profile.next_check_on}
        lastError={profile.last_error}
        checking={check.isPending}
        onCheck={handleCheck}
        facts={rangeFacts}
      />

      <VehicleValueChart range={readings.range} recorded={recorded} />

      <Tabs label="Car history" value={current} onValueChange={setTab} options={tabs} />
      {current === 'register' && register}
      {current === 'sources' && (
        <Table
          label="Sources"
          head={
            <>
              <TableHeaderCell>Figure</TableHeaderCell>
              <TableHeaderCell align="end">Latest</TableHeaderCell>
              <TableHeaderCell>As of</TableHeaderCell>
            </>
          }
        >
          {sourceRows(sources, []).map((row) => (
            <TableRow key={row.estimator}>
              <TableCell>{row.label}</TableCell>
              <TableCell align="end">{formatMoney(row.latest.value)}</TableCell>
              <TableCell quiet>{formatDate(row.latest.date)}</TableCell>
            </TableRow>
          ))}
        </Table>
      )}
      {current === 'details' && <Facts items={details} />}
    </Surface>
  )
}

/**
 * A car not yet described: what describing it would do, and the button that
 * opens the dialog to do it.
 */
export function TrackCarOnlineBanner({ onDescribe }: { onDescribe: () => void }) {
  return (
    <Banner
      tone="neutral"
      title="Read this car's value online"
      actions={<Button onClick={onDescribe}>Describe the car</Button>}
    >
      With its VIN, or its year, make and model, CarAPI’s figures are read on the schedule in
      Settings › Car values, and the higher one is recorded as its value — the best case.
    </Banner>
  )
}
