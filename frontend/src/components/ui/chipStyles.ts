import { TONE_TEXT, TONE_WASH, type Tone } from './tones'

/**
 * The face shared by the filter-bar chips (ToggleChip, SelectChip): a
 * compact bordered control, the height of a small Button, with the same
 * corners. A chip is pressable, so it is drawn like one.
 *
 * The budget's status chips and "More filters" were bare coloured words with
 * no edge. "Overspent 8" read as a figure, and More filters read as a label,
 * until the pointer happened to cross one.
 */
export const CHIP_BASE = [
  'relative inline-flex shrink-0 cursor-pointer items-center gap-xs',
  'h-control-sm rounded-control border px-sm',
  'text-sm font-medium whitespace-nowrap',
  'transition-colors duration-150',
  '[&_svg]:size-icon [&_svg]:shrink-0',
  'disabled:cursor-not-allowed disabled:opacity-50',
  'phone:min-h-tap',
]

/** A toned chip at rest ("Overspent 8"): a grey edge, so the tone's colour
 *  is the label's alone and says what the filter is about. */
export const CHIP_REST = 'border-edge-strong bg-transparent hover:not-disabled:bg-hover'

/** A plain chip at rest (a topic, "More filters"): drawn in the accent like
 *  every other pressable thing, an accent edge and no fill. */
export const CHIP_REST_PLAIN =
  'border-accent/40 bg-transparent text-accent hover:not-disabled:bg-accent/12'

/** On. A toned chip takes its tone's wash, the one contrast.test holds to
 *  AA. A plain chip fills solid with the accent, as a chosen segment does:
 *  on reads as filled everywhere. */
export const CHIP_ON: Record<Tone, string> = {
  ...TONE_WASH,
  neutral: 'bg-accent border-accent text-fg-inverse',
}

export { TONE_TEXT as CHIP_TEXT }
