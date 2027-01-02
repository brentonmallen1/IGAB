import { cva } from 'class-variance-authority'
import { TONE_WASH } from './tones'

/**
 * The one button. docs/design-system.md § Buttons says which variant a
 * situation takes; in short:
 *
 *   primary    the one action a view or dialog exists for — at most one
 *   secondary  every other action with a label (Cancel, Export, Add)
 *   danger     an action that deletes or cannot be taken back
 *   ghost      quiet actions inside dense UI: toolbars, rows, card headers
 *   remove     the ✕ or bin beside one item that takes it out of a list
 *   link       an action that reads as part of a sentence
 *   figure     an amount in a table that opens the transactions behind it
 *
 * Everything pressable is drawn in the accent, so it reads as pressable
 * before the pointer finds it; solid accent fill is kept for the primary and
 * for whatever is ON (a pressed toggle, a chosen segment, a chip that is on).
 * The owner's colour pass (design-system.md, step 8): grey secondaries and
 * icons read as labels.
 *   bar        an action on a solid accent bar (selection, reconcile);
 *              barPrimary for that bar's one finishing action
 *   media      an action drawn on a photo (the receipt viewer)
 *
 * Hover changes the BACKGROUND, never opacity. `dialog-btn` faded to 0.8 on
 * hover, which drops accent-on-inverse text below AA in the lighter palettes
 * at the exact moment the person is about to press it.
 *
 * The focus ring is not set here: base.css draws one ring on every
 * focus-visible control, old and new, so they cannot disagree.
 */
export const buttonVariants = cva(
  [
    'inline-flex shrink-0 cursor-pointer items-center justify-center gap-xs',
    'whitespace-nowrap rounded-control border border-transparent font-medium',
    'transition-colors duration-150',
    'disabled:cursor-not-allowed disabled:opacity-50',
    'aria-busy:cursor-progress',
    // A toggle (aria-pressed) that is on: filled, as every "on" is.
    'aria-pressed:border-accent aria-pressed:bg-accent aria-pressed:text-fg-inverse',
    'aria-pressed:hover:not-disabled:bg-accent-hover',
    // An icon is sized from the label beside it; lucide's default 24px would
    // set the button's height instead.
    '[&_svg]:size-icon [&_svg]:shrink-0',
    // The touch floor: every control reaches --tap-min on a phone.
    'phone:min-h-tap',
  ],
  {
    variants: {
      variant: {
        primary:
          'bg-accent text-fg-inverse hover:not-disabled:bg-accent-hover border-accent hover:not-disabled:border-accent-hover shadow-glow-accent',
        // The accent's tinted box (the accent Banner's, held to AA by
        // contrast.test); on hover it fills, as the primary is.
        secondary: [
          TONE_WASH.accent,
          'text-accent hover:not-disabled:border-accent hover:not-disabled:bg-accent hover:not-disabled:text-fg-inverse',
        ],
        danger: 'border-negative bg-transparent text-negative hover:not-disabled:bg-negative/10',
        ghost: 'bg-transparent text-accent hover:not-disabled:bg-accent/12',
        // Grey until the pointer is on it, then red: it deletes, so it is
        // not drawn as an invitation, and says what it does when reached.
        remove:
          'bg-transparent text-fg-muted hover:not-disabled:bg-negative/12 hover:not-disabled:text-negative',
        link: 'border-0 bg-transparent text-accent underline-offset-2 hover:not-disabled:underline',
        // An amount stays an amount: body colour and its cell's weight, with a
        // dotted rule to say it opens. A grid of months is nothing but these,
        // and in the accent every figure would shout over the one that matters.
        figure:
          'border-0 bg-transparent text-inherit [font-weight:inherit] underline decoration-edge-strong decoration-dotted underline-offset-4 hover:not-disabled:text-accent hover:not-disabled:decoration-accent',
        // On a solid accent bar (the floating selection bar, the reconcile
        // bar): a dark wash on the accent, the label in the canvas colour.
        // Two stylesheets held byte-identical copies of this (fsb__btn and
        // reconcile-bar__btn).
        bar: 'border-0 bg-[rgba(0,0,0,0.15)] text-[var(--bg-primary)] hover:not-disabled:bg-[rgba(0,0,0,0.25)]',
        // The bar's one finishing action: the canvas colour as its fill, so it
        // is the brightest thing on the bar.
        barPrimary:
          'border-0 bg-[var(--bg-primary)] font-semibold text-accent hover:not-disabled:bg-[color-mix(in_srgb,var(--bg-primary)_85%,var(--color-accent))]',
        // On a photo (the receipt viewer, a thumbnail). The ground is the
        // picture, not the theme, so the colours are fixed: a dark scrim
        // and white, which read on any receipt. Lightbox and the thumbnail
        // each mixed their own (0.5/0.6/0.7 scrims, one with none at all).
        media:
          'border-0 bg-[rgba(0,0,0,0.55)] text-[var(--overlay-text)] hover:not-disabled:bg-[rgba(0,0,0,0.75)]',
      },
      size: {
        sm: 'h-control-sm px-sm text-xs',
        md: 'h-control px-md text-sm',
      },
    },
    // After the size, so it wins: a link or a figure is the height of its line,
    // and it is part of a sentence or a cell, so it owes no tap floor of its own.
    compoundVariants: [{ variant: ['link', 'figure'], className: 'h-auto px-0 phone:min-h-0' }],
    defaultVariants: { variant: 'secondary', size: 'md' },
  }
)
