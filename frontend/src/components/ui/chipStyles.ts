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

/** At rest: the secondary button's edge, no fill. */
export const CHIP_REST = 'border-edge-strong bg-transparent hover:not-disabled:bg-hover'

/** On (pressed, or carrying a choice): the tone's wash, the one contrast.test
 *  holds to AA. Neutral's wash is the sunken grey, so its edge darkens too or
 *  "on" would differ from "off" by a shade of grey alone. */
export const CHIP_ON: Record<Tone, string> = {
  ...TONE_WASH,
  neutral: 'bg-sunken border-fg-muted',
}

export { TONE_TEXT as CHIP_TEXT }
