import { clsx, type ClassValue } from 'clsx'
import { extendTailwindMerge } from 'tailwind-merge'

/**
 * Joins class names, letting a later utility replace an earlier one of the
 * same kind: `cn('px-md', props.className)` with `px-sm` passed gives `px-sm`,
 * not both. A primitive's `className` prop is for layout around it (margins,
 * width, grid placement) — not for restyling it. A second look is a variant.
 *
 * tailwind-merge has to be told the scale names in themes/tailwind.css.
 * Without that it reads `text-display` and `text-fg` as the same kind of
 * class (both unknown, so both "colour") and drops the size.
 */
const twMerge = extendTailwindMerge({
  extend: {
    theme: {
      color: [
        'canvas',
        'raised',
        'sunken',
        'chrome',
        'overlay',
        'hover',
        'input',
        'fg',
        'fg-secondary',
        'fg-muted',
        'fg-inverse',
        'edge',
        'edge-strong',
        'input-border',
        'accent',
        'accent-hover',
        'positive',
        'negative',
        'warning',
        'info',
      ],
      spacing: ['px', '2xs', 'xs', 'sm', 'md', 'lg', 'xl', 'control-sm', 'control', 'tap', 'icon'],
      radius: ['sm', 'control', 'md', 'lg', 'full'],
      text: ['2xs', 'xs', 'sm', 'base', 'md', 'lg', 'xl', 'display'],
      shadow: ['raised', 'overlay', 'glow-accent'],
    },
  },
})

export function cn(...inputs: ClassValue[]): string {
  return twMerge(clsx(inputs))
}
