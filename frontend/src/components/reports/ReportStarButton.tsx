import { Star } from 'lucide-react'
import { IconButton } from '../ui'

/**
 * Stars the report on screen. One button for the desktop bar and the phone
 * chrome: they were two copies, and they had drifted (accent on a desktop,
 * gold on a phone). A star is a state this app records, so it is the accent,
 * as every pressed toggle is.
 *
 * The name stays put and `aria-pressed` says whether it is on; the tooltip
 * says what a press will do.
 */
export function ReportStarButton({
  starred,
  pending,
  onToggle,
  variant = 'ghost',
}: {
  starred: boolean
  /** The favourites are saving: presses wait. */
  pending: boolean
  onToggle: () => void
  variant?: 'ghost' | 'secondary'
}) {
  return (
    <IconButton
      variant={variant}
      label="Favorite this report"
      noTooltip
      title={starred ? 'Remove from favorites' : 'Add to favorites'}
      aria-pressed={starred}
      busy={pending}
      onClick={onToggle}
      icon={<Star fill={starred ? 'currentColor' : 'none'} />}
    />
  )
}
