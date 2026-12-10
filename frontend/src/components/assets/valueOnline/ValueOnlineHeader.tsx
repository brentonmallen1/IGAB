import { RefreshCw } from 'lucide-react'
import toast from 'react-hot-toast'
import { apiErrorMessage } from '../../../api/client'
import { useFormatters } from '../../../hooks/useFormatters'
import type { CheckCadence } from '../../../utils/checkCadence'
import { useUndoToast } from '../../../utils/toastUndo'
import { Badge, Banner, Button, Facts, type Fact } from '../../ui'
import { nextCheckLabel, type CheckOutcome } from './valueOnline'

interface Props {
  /** What is read: a house's address, a car's year, make and model. */
  subtitle: string
  enabled: boolean
  cadence: CheckCadence
  lastCheckedAt: string | null
  nextCheckOn: string | null
  lastError: string | null
  /** Facts after Last checked and Next check. */
  facts?: Fact[]
  checking: boolean
  /** Runs Check now and says what came of it (`checkOutcome`). */
  onCheck: () => Promise<CheckOutcome>
}

/**
 * The top of a house's or a car's "Value online" section: what is read,
 * Check now, when it was and will be read, and why the last check read
 * nothing. The chart and tabs below are each asset's own.
 */
export function ValueOnlineHeader({
  subtitle,
  enabled,
  cadence,
  lastCheckedAt,
  nextCheckOn,
  lastError,
  facts = [],
  checking,
  onCheck,
}: Props) {
  const notify = useUndoToast()
  const { formatDate, formatDateTime } = useFormatters()

  async function handleCheck() {
    try {
      const outcome = await onCheck()
      if (outcome.kind === 'recorded') notify(outcome.text, 'latest')
      else if (outcome.kind === 'note') toast(outcome.text)
      else if (outcome.kind === 'error') toast.error(outcome.text)
      else toast.success(outcome.text)
    } catch (err) {
      toast.error(apiErrorMessage(err, 'Could not check the value'))
    }
  }

  return (
    <>
      <div className="flex items-start gap-sm">
        <div className="flex min-w-0 flex-col gap-2xs">
          <h2 className="m-0 flex items-center gap-sm text-base font-semibold text-fg">
            Value online
            {!enabled && <Badge tone="warning">Tracking off</Badge>}
          </h2>
          <span className="text-sm text-fg-secondary">{subtitle}</span>
        </div>
        <Button className="ms-auto shrink-0" busy={checking} onClick={handleCheck}>
          <RefreshCw aria-hidden />
          Check now
        </Button>
      </div>

      <Facts
        items={[
          {
            label: 'Last checked',
            value: lastCheckedAt ? formatDateTime(lastCheckedAt) : 'Never',
          },
          { label: 'Next check', value: nextCheckLabel(cadence, enabled, nextCheckOn, formatDate) },
          ...facts,
        ]}
      />
      {lastError && (
        <Banner tone="negative" title="The last check read nothing">
          {lastError}
        </Banner>
      )}
    </>
  )
}
