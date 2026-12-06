/**
 * The status tones, and the one wash every tinted primitive (Banner, Badge)
 * paints them with.
 *
 * Colour in this app carries state, never decoration (CLAUDE.md, "Calm by
 * default"), so a tone is chosen for what it MEANS:
 *
 *   neutral   a fact; nothing to do
 *   info      worth knowing; may offer an action
 *   accent    your attention, now — the one thing on this view to act on
 *   positive  done, funded, reconciled
 *   warning   needs a decision soon; nothing is wrong yet
 *   negative  something is wrong, or money is short
 *
 * TONE_TINT is the strength of the wash. contrast.test.ts imports it and
 * holds every theme to AA for the tone's own text on that wash and for body
 * text on it — so it is a number with one home. The class strings below are
 * literal (Tailwind can only see classes written out in full), and
 * tones.test.ts checks each one says TONE_TINT.
 */
export const TONE_TINT = 12
/** The tinted border: visible on the wash, quiet beside it. */
export const TONE_EDGE = 40

export type Tone = 'neutral' | 'info' | 'accent' | 'positive' | 'warning' | 'negative'

/** Ground and border for a tinted box. */
export const TONE_WASH: Record<Tone, string> = {
  neutral: 'bg-sunken border-edge-strong',
  info: 'bg-info/12 border-info/40',
  accent: 'bg-accent/12 border-accent/40',
  positive: 'bg-positive/12 border-positive/40',
  warning: 'bg-warning/12 border-warning/40',
  negative: 'bg-negative/12 border-negative/40',
}

/** A solid ground in the tone, for a label that sits on a picture: a wash
 *  takes its colour from what is under it, and under a light photo a 12%
 *  wash with tone-coloured text all but vanished. The tone filled, the
 *  inverse text on it (contrast.test.ts holds the pair in every theme);
 *  neutral is the raised surface with body text. */
export const TONE_SOLID: Record<Tone, string> = {
  neutral: 'bg-raised border-edge-strong text-fg',
  info: 'bg-info border-info text-fg-inverse',
  accent: 'bg-accent border-accent text-fg-inverse',
  positive: 'bg-positive border-positive text-fg-inverse',
  warning: 'bg-warning border-warning text-fg-inverse',
  negative: 'bg-negative border-negative text-fg-inverse',
}

/** The tone's own colour, for the icon and for a badge's label. */
export const TONE_TEXT: Record<Tone, string> = {
  neutral: 'text-fg-secondary',
  info: 'text-info',
  accent: 'text-accent',
  positive: 'text-positive',
  warning: 'text-warning',
  negative: 'text-negative',
}
