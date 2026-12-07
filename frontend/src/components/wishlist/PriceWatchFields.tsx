import type { ReactNode } from 'react'
import { Link } from 'react-router-dom'
import type { CheckCadence, MarkKind } from '../../api/wishlist'
import { aiSettingsHref } from '../../pages/SettingsPage/settingsSections'
import { AmountInput } from '../common/AmountInput/AmountInput'
import { Field, Input, RadioGroup, SegmentedControl, type SegmentedOption } from '../ui'

const CADENCES: SegmentedOption<CheckCadence>[] = [
  { value: 'off', label: 'Off' },
  { value: 'daily', label: 'Daily' },
  { value: 'weekly', label: 'Weekly' },
  { value: 'monthly', label: 'Monthly' },
]

interface Props {
  cadence: CheckCadence
  onCadence: (cadence: CheckCadence) => void
  markKind: MarkKind
  onMarkKind: (kind: MarkKind) => void
  /** As typed. */
  markValue: string
  onMarkValue: (typed: string) => void
  /** The item's page is read only when the box is left: the detail saves
   *  there, the form on its own Save. */
  onMarkValueDone?: () => void
  markError?: string
  /** A mark is "the price reaches this and the envelope holds enough", so
   *  without an envelope there is nothing to watch for. */
  hasEnvelope: boolean
  /** What a reached mark does, said for this item. */
  help: ReactNode
  /** Served (`reads_links`). False, a cadence reads nothing, and the fields
   *  say so once one is chosen. Left out where the caller says it itself. */
  readsLinks?: boolean
}

/**
 * Why no page is read: link reading is switched off for the household, and
 * where to switch it on. The one switch behind Check now, the daily checks
 * and Fill from link (`ai_web_enabled`, System → AI → Assistant).
 */
export function ReadingOffNote({ needs = 'Checking a price reads its page' }: { needs?: string }) {
  return (
    <p className="m-0 text-xs text-fg-secondary">
      {needs}, and reading links is switched off. Turn on “Let the assistant read a pasted link” in{' '}
      <Link to={aiSettingsHref('assistant')}>System → AI</Link>.
    </p>
  )
}

/**
 * How often an item's page is read for its price, and what to be told: the
 * same fields in the add form and in the item's dialog, so the two cannot
 * come to ask it differently.
 */
export function PriceWatchFields(props: Props) {
  const { markKind, hasEnvelope } = props
  const valueBox = (kind: MarkKind) =>
    markKind === kind && hasEnvelope ? (
      <Field label={kind === 'drop_pct' ? 'Percent' : 'Price'} hideLabel error={props.markError}>
        {kind === 'drop_pct' ? (
          <Input
            inputMode="decimal"
            placeholder="10"
            value={props.markValue}
            onChange={(e) => props.onMarkValue(e.target.value)}
            onBlur={props.onMarkValueDone}
          />
        ) : (
          <AmountInput
            placeholder="99.00"
            value={props.markValue}
            onValueChange={props.onMarkValue}
            onBlur={props.onMarkValueDone}
          />
        )}
      </Field>
    ) : undefined
  return (
    <div className="flex flex-col gap-md">
      <Field label="Check the price" group>
        <SegmentedControl
          size="sm"
          label="Check the price"
          value={props.cadence}
          onValueChange={props.onCadence}
          options={CADENCES}
        />
      </Field>
      {props.readsLinks === false && props.cadence !== 'off' && <ReadingOffNote />}
      <RadioGroup
        label="Tell me when the price"
        value={hasEnvelope ? markKind : 'none'}
        onValueChange={props.onMarkKind}
        options={[
          { value: 'none', label: 'Don’t tell me' },
          {
            value: 'drop_pct',
            label: 'Drops by a percent or more',
            disabled: !hasEnvelope,
            detail: valueBox('drop_pct'),
          },
          {
            value: 'at_or_under',
            label: 'Is at or under a price',
            disabled: !hasEnvelope,
            detail: valueBox('at_or_under'),
          },
        ]}
      />
      <p className="m-0 text-xs text-fg-muted">
        {hasEnvelope
          ? props.help
          : 'A mark needs an envelope: choose where it would come out of first.'}
      </p>
    </div>
  )
}
