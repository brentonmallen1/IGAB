import { useId, type ReactNode } from 'react'
import { Surface } from '../Surface'

/**
 * A titled group of fields inside a dialog.
 *
 * The owner, of the wishlist's add form: "the font makes it all look the
 * same; it's hard to know what's important". A section heading is a step up
 * from a field label (text-base, semibold, body colour) and a description a
 * step down (text-xs, muted), so a form reads as three or four groups rather
 * than a dozen equal lines.
 */
export function DialogSection({
  title,
  description,
  actions,
  children,
  className,
}: {
  title: ReactNode
  /** One line under the title: what this group decides. */
  description?: ReactNode
  /** Right-aligned controls in the title row ("Set up", "Edit"). */
  actions?: ReactNode
  children?: ReactNode
  className?: string
}) {
  const id = useId()
  return (
    <section
      className={['dialog-section', className].filter(Boolean).join(' ')}
      aria-labelledby={id}
    >
      <div className="dialog-section__head">
        <div className="dialog-section__titles">
          <h4 id={id} className="dialog-section__title">
            {title}
          </h4>
          {description && <p className="dialog-section__description">{description}</p>}
        </div>
        {actions && <div className="dialog-section__actions">{actions}</div>}
      </div>
      {children !== undefined && <div className="dialog-section__body">{children}</div>}
    </section>
  )
}

/**
 * Two columns for a dialog with groups: what the person writes or reads in the
 * main column, settings and secondary groups on a sunken panel beside it.
 *
 * Side by side once the dialog itself is 720px wide or more (a container
 * query on the panel, not the window: a `lg` dialog in a narrow window is
 * narrow too), one column above the other below that and on a phone, main
 * first.
 */
export function DialogColumns({
  children,
  aside,
  asideLabel,
}: {
  children: ReactNode
  /** The sunken side panel: DialogSections, separated by hairlines. */
  aside: ReactNode
  /** Names the side panel for a screen reader when it has no heading of its own. */
  asideLabel?: string
}) {
  return (
    <div className="dialog-columns">
      <div className="dialog-columns__main">{children}</div>
      <Surface
        as="aside"
        variant="sunken"
        className="dialog-columns__aside"
        aria-label={asideLabel}
      >
        {aside}
      </Surface>
    </div>
  )
}
