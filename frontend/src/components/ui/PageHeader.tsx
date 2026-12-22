import { useEffect, useState, type ReactNode } from 'react'
import { createPortal } from 'react-dom'
import { ArrowLeft, ChevronLeft } from 'lucide-react'
import { Link, useLocation } from 'react-router-dom'
import { useIsMobile } from '../../hooks/useMediaQuery'
import { parentRoute } from '../../utils/routes'
import { cn } from './cn'

/** Where the app header puts a page's title on a phone; rendered by Header. */
export const PAGE_HEADER_SLOT_ID = 'header-page-slot'

export interface PageHeaderProps {
  /** The page's name. A string, so the phone chrome can show it. */
  title: string
  /** Rendered in place of the plain title on a desktop (an icon beside it). */
  titleNode?: ReactNode
  /** A back link. `true` derives the destination from the route (a register
   *  returns to Accounts); an object names it. */
  back?: true | { to: string; label: string }
  /** Inline after the title, on its row: a count, status badges, a fold
   *  control. Wraps under the title when the row runs out. */
  meta?: ReactNode
  /** A line under the title. */
  subtitle?: ReactNode
  /** Buttons for the page. At the end of the title row while the header is
   *  640px wide or more; on the last row below that. On a phone they share
   *  that row's width, at the tap floor. */
  actions?: ReactNode
  /** Under the title row, inside the band: what the page is about at a
   *  glance (an account's balance equation). Not for notices — those are
   *  Banners under the header. */
  children?: ReactNode
  /** Placement only (sticky, z-index). */
  className?: string
}

/**
 * The one page header: the page's name in a band, its actions beside it.
 *
 * The band is the header's own, edge to edge in `bg-chrome` with a hairline
 * under it, so the title is the first thing read on every page. It used to be
 * each page's job: Payees painted one, Accounts didn't, All transactions sat
 * flush against the app bar with its title clipped, and the account register
 * built a second header around this one.
 *
 * It fits the space it is GIVEN, not the window: the band is a container, and
 * below `@md` (640px — what a half-width window leaves beside the sidebar)
 * the actions take a row of their own and a long title truncates, with the
 * full name on hover. The account header broke at half width because its
 * balance row could neither wrap nor shrink; a media query on the window
 * cannot see that the sidebar took half the room.
 *
 * On a phone the title and the back chevron move into the app header's slot
 * (see Header), so the page's own band holds only what a phone still needs —
 * meta, subtitle, actions, body — and a page with none of those spends no
 * band at all.
 */
export function PageHeader({
  title,
  titleNode,
  back,
  meta,
  subtitle,
  actions,
  children,
  className,
}: PageHeaderProps) {
  const isMobile = useIsMobile()
  const { pathname } = useLocation()
  const [slot, setSlot] = useState<HTMLElement | null>(null)

  // The slot is a sibling rendered by Header in the same commit; it exists by
  // the time effects run. Pages outside the shell (the budget picker,
  // System with no budget open) have no slot and keep their band. Looked up on the next frame so the
  // first paint is the in-page band, never a flash of an empty header.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      setSlot(isMobile ? document.getElementById(PAGE_HEADER_SLOT_ID) : null)
    })
    return () => cancelAnimationFrame(frame)
  }, [isMobile, pathname])

  const backLink = back === true ? { to: parentRoute(pathname), label: 'Back' } : back ? back : null

  const inChrome = isMobile && slot !== null

  const chrome =
    inChrome &&
    createPortal(
      <div className="flex min-w-0 flex-1 items-center gap-xs">
        {backLink && (
          <Link
            to={backLink.to}
            className="-ml-sm inline-flex size-tap shrink-0 items-center justify-center rounded-sm text-fg-secondary"
            aria-label={backLink.label === 'Back' ? 'Back' : `Back to ${backLink.label}`}
          >
            <ChevronLeft size={22} />
          </Link>
        )}
        <h1 className="min-w-0 truncate text-md font-semibold text-fg">{title}</h1>
      </div>,
      slot
    )

  const hasBand = !inChrome || meta || subtitle || actions || children
  if (!hasBand) return <>{chrome}</>

  return (
    <>
      {chrome}
      <header
        data-slot="page-header"
        className={cn(
          '@container shrink-0 border-b border-edge bg-chrome px-lg py-sm phone:px-md',
          className
        )}
      >
        {!inChrome && backLink && (
          <Link
            to={backLink.to}
            className="-ml-xs inline-flex w-fit items-center gap-xs rounded-sm px-xs text-sm text-fg-muted hover:bg-hover hover:text-fg phone:min-h-tap"
          >
            <ArrowLeft className="size-icon" aria-hidden />
            <span>{backLink.label}</span>
          </Link>
        )}
        {/* One wrapping row. At 640px of header or more: the title and the
            actions share the first line, the body takes the next. Below it,
            the actions go last, so the figures stay with the name they
            belong to rather than behind a row of buttons. */}
        <div className="flex flex-wrap items-center gap-x-md gap-y-sm">
          <div className="min-w-0 flex-[1_1_auto]">
            <div data-slot="title-row" className="flex flex-wrap items-center gap-x-md gap-y-xs">
              {!inChrome && (
                <h1
                  className="min-w-0 max-w-full truncate text-xl font-semibold text-fg [&_svg]:mr-sm [&_svg]:inline [&_svg]:align-[-0.1em]"
                  title={title}
                >
                  {titleNode ?? title}
                </h1>
              )}
              {meta && (
                <div className="flex min-w-0 flex-wrap items-center gap-sm text-sm text-fg-muted">
                  {meta}
                </div>
              )}
            </div>
            {subtitle && <div className="mt-2xs text-sm text-fg-muted">{subtitle}</div>}
          </div>
          {actions && (
            <div
              data-slot="actions"
              className="order-last flex basis-full flex-wrap items-center gap-sm @md:order-none @md:ms-auto @md:basis-auto phone:[&>*]:min-h-tap phone:[&>*]:flex-[1_1_auto]"
            >
              {actions}
            </div>
          )}
          {children && (
            <div data-slot="body" className="min-w-0 basis-full">
              {children}
            </div>
          )}
        </div>
      </header>
    </>
  )
}
