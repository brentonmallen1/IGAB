import { useFormatters } from '../../../hooks/useFormatters'
import type { TargetCoverPick } from '../../../utils/targetCover'
import { SegmentedControl } from '../../ui'

interface Props {
  /** The current pick; null reads as neither (a "same for all" control over
   *  rows that differ). */
  value: TargetCoverPick | null
  onChange: (pick: TargetCoverPick) => void
  /** Names the group for a screen reader: the category, or "All". */
  label: string
  /** The served figure each pick sets assigned to. Omitted on a "same for
   *  all" control, which has no single figure. */
  targetAmount?: number
  coverAmount?: number
  disabled?: boolean
}

/**
 * Target or Cover + target, for one envelope or for all of them. One
 * control, used by the inspector's several-selected dialog and by the Assign
 * dropdown's preview, so the two surfaces ask the question the same way.
 * The figures are served; this only shows them.
 */
export function TargetCoverChoice({
  value,
  onChange,
  label,
  targetAmount,
  coverAmount,
  disabled,
}: Props) {
  const { formatMoney } = useFormatters()
  const options: { pick: TargetCoverPick; text: string; amount?: number }[] = [
    { pick: 'target', text: 'Target', amount: targetAmount },
    { pick: 'cover', text: 'Cover + target', amount: coverAmount },
  ]
  return (
    <SegmentedControl<TargetCoverPick>
      size="sm"
      label={label}
      // Neither segment chosen is a real state here: "same for all" over rows
      // that differ. Pressing one sets it.
      value={value ?? ('' as TargetCoverPick)}
      onValueChange={onChange}
      options={options.map(({ pick, text, amount }) => ({
        value: pick,
        disabled,
        label: (
          <>
            <span>{text}</span>
            {amount !== undefined && <span className="tabular">{formatMoney(amount)}</span>}
          </>
        ),
      }))}
    />
  )
}
