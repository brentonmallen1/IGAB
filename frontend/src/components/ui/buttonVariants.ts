import { cva } from 'class-variance-authority'

/**
 * The one button. docs/design-system.md § Buttons says which variant a
 * situation takes; in short:
 *
 *   primary    the one action a view or dialog exists for — at most one
 *   secondary  every other action with a label (Cancel, Export, Add)
 *   danger     an action that deletes or cannot be taken back
 *   ghost      quiet actions inside dense UI: toolbars, rows, card headers
 *   link       an action that reads as part of a sentence
 *   bar        an action on a solid accent bar (selection, reconcile);
 *              barPrimary for that bar's one finishing action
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
    // A toggle (aria-pressed) that is on: the accent, which is for state.
    'aria-pressed:border-accent aria-pressed:text-accent',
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
        secondary: 'border-edge-strong bg-transparent text-fg hover:not-disabled:bg-hover',
        danger: 'border-negative bg-transparent text-negative hover:not-disabled:bg-negative/10',
        ghost:
          'bg-transparent text-fg-secondary hover:not-disabled:bg-hover hover:not-disabled:text-fg',
        link: 'border-0 bg-transparent text-accent underline-offset-2 hover:not-disabled:underline',
        // On a solid accent bar (the floating selection bar, the reconcile
        // bar): a dark wash on the accent, the label in the canvas colour.
        // Two stylesheets held byte-identical copies of this (fsb__btn and
        // reconcile-bar__btn).
        bar: 'border-0 bg-[rgba(0,0,0,0.15)] text-[var(--bg-primary)] hover:not-disabled:bg-[rgba(0,0,0,0.25)]',
        // The bar's one finishing action: the canvas colour as its fill, so it
        // is the brightest thing on the bar.
        barPrimary:
          'border-0 bg-[var(--bg-primary)] font-semibold text-accent hover:not-disabled:bg-[color-mix(in_srgb,var(--bg-primary)_85%,var(--color-accent))]',
      },
      size: {
        sm: 'h-control-sm px-sm text-xs',
        md: 'h-control px-md text-sm',
      },
    },
    // After the size, so it wins: a link is the height of its line, and it is
    // part of a sentence, so it owes no tap floor of its own.
    compoundVariants: [{ variant: 'link', className: 'h-auto px-0 phone:min-h-0' }],
    defaultVariants: { variant: 'secondary', size: 'md' },
  }
)
