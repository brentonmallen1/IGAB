import {
  attentionLevel,
  attentionSummary,
  type AttentionCounts,
} from '../../../utils/accountAttention'

/**
 * A small dot that says something is waiting for a look, named for what.
 *
 * Two ways to say what:
 *
 * - `counts` — one account's attention: warning when rows wait to be filed,
 *   info when they wait only to be approved, a muted ring when rows are only
 *   pending, nothing when the account is clear (utils/accountAttention).
 * - `tone` and `label` — anything else that is either worth a look or not,
 *   such as a watched price that reached its mark beside Wishlist. The caller
 *   decides whether to draw it at all; this only draws it.
 *
 * The shared `.count-badge--dot` geometry; the surface it sits on picks the
 * colour through `--badge-warning` / `--badge-info` / `--badge-muted` (the
 * sidebar sets its own). Never a count, and named for a screen reader as an
 * image: inside a link or a button, its label joins the control's name.
 */
const TONE = {
  categorize: 'count-badge--warning',
  approve: 'count-badge--info',
  pending: 'count-badge--muted',
  warning: 'count-badge--warning',
  info: 'count-badge--info',
} as const

type Placement = {
  /** Placement only — where the dot sits, never what it looks like. */
  className?: string
}

export type AttentionDotProps = Placement &
  (
    | { counts: AttentionCounts }
    | {
        /** Info: worth a look, nothing is wrong. Warning: needs a decision. */
        tone: 'info' | 'warning'
        /** What is waiting, said in full: it is the dot's only text. */
        label: string
      }
  )

export function AttentionDot(props: AttentionDotProps) {
  const { className = '' } = props
  let tone: keyof typeof TONE
  let label: string
  if ('counts' in props) {
    const level = attentionLevel(props.counts)
    if (!level) return null
    tone = level
    label = attentionSummary(props.counts)
  } else {
    tone = props.tone
    label = props.label
  }
  return (
    <span
      className={`count-badge count-badge--dot ${TONE[tone]} ${className}`.trim()}
      role="img"
      aria-label={label}
      title={label}
    />
  )
}
