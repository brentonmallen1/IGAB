import type { HTMLAttributes, ReactNode } from 'react'
import { useStuck } from './useStuck'

export type SurfaceVariant = 'raised' | 'sunken' | 'chrome'

type SurfaceElement =
  'div' | 'section' | 'header' | 'aside' | 'nav' | 'article' | 'footer' | 'dl' | 'ul'

export interface SurfaceProps extends Omit<HTMLAttributes<HTMLElement>, 'title'> {
  as?: SurfaceElement
  /**
   * raised — a card or section on the page canvas (default)
   * sunken — an inset region inside a raised card: scroll wells, table bodies
   * chrome — a toolbar, filter bar, page header or sticky table header
   */
  variant?: SurfaceVariant
  /** Chrome that pins inside its scroll container; gains a shadow once pinned. */
  sticky?: boolean
  /**
   * Pin the HEADER ROW instead of the whole surface, so the section's own
   * body scrolls under its title and the title releases when the section
   * ends. A folded section's control stays reachable while you are inside
   * it, without following you into the next one.
   *
   * Offset with `--surface-sticky-top` where something else is already
   * pinned above (the budget grid's filter bar); it defaults to 0.
   */
  stickyHeader?: boolean
  /** Dashed outline for a secondary affordance ("Try a sample budget"). */
  dashed?: boolean
  /**
   * The accent edge all round: a card the person marked (a wishlist
   * priority). State, so the accent (design rule 4); say it in words on the
   * card as well. Drawn inside the border box, so a marked card is the same
   * size as its neighbours.
   */
  edge?: 'accent'
  /**
   * The whole card opens something (a link stretched over it). Its edge
   * firms up under the pointer, the one hover a card has.
   */
  pressable?: boolean
  /** Renders a header row; `title` uses the shared section-label typography. */
  title?: ReactNode
  /** Right-aligned controls in the header row. Requires `title` or `header`. */
  actions?: ReactNode
  /** Free-form header content when `title` is not enough. */
  header?: ReactNode
  /** Extra class on the header row. */
  headerClassName?: string
  children?: ReactNode
}

/**
 * The wiring for the `.surface` rules in themes/base.css (variants, the
 * stuck-shadow toggle, header slots). Every page-level card, well and bar goes through
 * here so "what a section looks like" has a single definition.
 */
export function Surface({
  as = 'div',
  variant = 'raised',
  sticky = false,
  stickyHeader = false,
  dashed = false,
  edge,
  pressable = false,
  title,
  actions,
  header,
  headerClassName,
  className,
  children,
  ...rest
}: SurfaceProps) {
  const { ref, stuck } = useStuck<HTMLDivElement>(sticky)
  // The same sentinel trick, on the header rather than the surface — so a
  // pinned header says "content is passing underneath" the one way this app
  // says it.
  const { ref: headerRef, stuck: headerStuck } = useStuck<HTMLDivElement>(stickyHeader)
  // Every element in SurfaceElement takes the same HTMLAttributes; typing the
  // tag as 'div' keeps the ref and spread props on one element type.
  const Tag = as as 'div'
  const classes = [
    'surface',
    `surface--${variant}`,
    sticky ? 'surface--sticky' : '',
    sticky && stuck ? 'surface--stuck' : '',
    dashed ? 'surface--dashed' : '',
    pressable ? 'surface--pressable' : '',
    edge === 'accent' ? 'surface--edge-accent' : '',
    className ?? '',
  ]
    .filter(Boolean)
    .join(' ')
  const hasHeader = title != null || header != null

  return (
    <Tag ref={ref} className={classes} {...rest}>
      {hasHeader && (
        <div
          ref={headerRef}
          className={[
            'surface__header',
            stickyHeader ? 'surface__header--sticky' : '',
            stickyHeader && headerStuck ? 'surface__header--stuck' : '',
            headerClassName ?? '',
          ]
            .filter(Boolean)
            .join(' ')}
        >
          {header ?? <span className="section-label surface__title">{title}</span>}
          {actions != null && <div className="surface__actions">{actions}</div>}
        </div>
      )}
      {children}
    </Tag>
  )
}
