import type { Transaction } from '../../../types'

/**
 * Arriving at a transaction must show that transaction.
 *
 * Every "show me this row" path in the app — the budget page's peek modal,
 * the command palette, the AI activity list — navigates to
 * `?highlight=<id>` and trusts the register to put that row on screen. Two
 * pieces of register state could silently refuse:
 *
 * 1. **A search that is still running.** `transactionSearchQuery` is
 *    register-scoped state living in a global store, and it feeds the SERVER
 *    query — so a leftover search does not merely hide the row, the row is
 *    never fetched. The register then draws "No transactions match your
 *    search" over the thing you just asked to see.
 * 2. **A collapsed section.** `Collapsible` renders no children while shut,
 *    so a pending or needs-review row inside one is absent from the DOM
 *    entirely — the highlight effect's `querySelector` fallback finds
 *    nothing, and neither does the reader. Pending starts collapsed by
 *    default and the fold is persisted, so this is the common case rather
 *    than the odd one.
 *
 * The two are fixed differently on purpose. The search is *cleared*: it is
 * leftover state, and a register showing an unrelated filter is wrong
 * whatever brought you there. The fold is *overridden for as long as the
 * highlight lasts* and never written — a fold is a standing choice the
 * person made, and spending it to show one row would mean they have to
 * refold the section afterwards. Derived, not stored, the same way
 * `resolveHeaderCollapsed` derives the account header's fold rather than
 * writing one.
 */

/** Does this section hold the highlighted row? */
export function holdsHighlight(
  rows: readonly Pick<Transaction, 'id'>[],
  highlightId: string | null | undefined
): boolean {
  return highlightId != null && rows.some((r) => r.id === highlightId)
}

/**
 * Whether a register section renders open, from the stored fold and whether
 * it is hiding the row somebody navigated here to see.
 *
 * One spelling for all three sections. Written inline at each `Collapsible`
 * it would be three copies of one rule, and the third is exactly the one
 * that gets forgotten.
 */
export function sectionOpen(
  collapsed: ReadonlySet<string>,
  section: string,
  rows: readonly Pick<Transaction, 'id'>[],
  highlightId: string | null | undefined
): boolean {
  return holdsHighlight(rows, highlightId) || !collapsed.has(section)
}

/**
 * Whether the Upcoming section renders open.
 *
 * A phone starts it folded and a desktop starts it open: on a 390pt screen
 * the sample checking account's six scheduled rows put its first real
 * transaction below the fold. Each viewport keeps its own choice (the phone's
 * in `phoneUpcomingOpen`), so folding it on a phone never folds it on the
 * desktop. Scheduled rows are never a highlight target, so there is no
 * highlight to reveal here.
 */
export function upcomingOpen(
  collapsed: ReadonlySet<string>,
  phoneOpen: boolean,
  isMobile: boolean
): boolean {
  return isMobile ? phoneOpen : sectionOpen(collapsed, 'upcoming', [], null)
}

/**
 * Should the register drop the search it is carrying?
 *
 * **An arrival, not a state.** Written as a standing condition — "there is a
 * highlight and there is a search" — it is true again every time the person
 * types, because the highlight stays in the URL until they select a row. The
 * search box then empties itself keystroke by keystroke, which is a far worse
 * bug than the one this was added to fix.
 *
 * So the caller remembers which highlight it has already acted on and passes
 * it back. One drop per arrival: the row somebody clicked outranks the search
 * left over from last time, and nothing after that.
 *
 * Returning false on an empty query matters too: the effect calling this
 * writes to a global store, and "clear a search that is already clear" is a
 * write that re-renders every consumer of it.
 */
export function shouldDropSearch(
  query: string,
  highlightId: string | null | undefined,
  alreadyDroppedFor: string | null
): boolean {
  return highlightId != null && highlightId !== alreadyDroppedFor && query.trim() !== ''
}

/**
 * How many pages the register will pull looking for a row it was sent to.
 *
 * At a hundred rows a page that is ten thousand transactions — far past any
 * register somebody scrolls, and the loop stops the moment the row arrives,
 * so the cost is only paid when the row genuinely is not here. The cap is
 * what keeps a stale link (a deleted transaction, an id from another budget)
 * from walking an entire account one request at a time.
 */
export const HIGHLIGHT_PAGE_BUDGET = 100

/**
 * Should the register fetch another page to find the row it was sent to?
 *
 * The third way "show me this transaction" silently failed, and the one that
 * only appears on a real account: the register pages newest-first, so a row
 * from four months ago is not in the first page and the scroll effect looks
 * for an index that does not exist yet. Nothing errors. The reader gets the
 * top of the register and no explanation.
 *
 * An options object rather than five positional booleans, because four of
 * these are booleans and their order is exactly the kind of thing that is
 * wrong for a year.
 */
export function shouldPageForHighlight({
  highlightId,
  isLoaded,
  pagesLoaded,
  hasNextPage,
  isFetching,
}: {
  highlightId: string | null | undefined
  /** Is the row already among the pages in hand? */
  isLoaded: boolean
  hasNextPage: boolean
  isFetching: boolean
  pagesLoaded: number
}): boolean {
  if (highlightId == null || isLoaded) return false
  if (!hasNextPage || isFetching) return false
  return pagesLoaded < HIGHLIGHT_PAGE_BUDGET
}

/**
 * Should the register select the row it was sent to?
 *
 * Arriving used to flash the row for two seconds and leave nothing behind:
 * look away while the register pages and scrolls, and the one row you asked
 * for is anonymous again. Selecting it keeps it marked and puts the action
 * bar under it, which is usually why somebody followed the link.
 *
 * **Not on a phone.** There a selection is a mode — a tap toggles rows
 * instead of opening one — so arriving selected would turn "tap to open the
 * transaction I was sent to" into a deselect. The phone keeps the flash.
 *
 * **Once per arrival**, for the same reason as `shouldDropSearch`: the
 * highlight stays in the URL until the reader acts on a row, so a standing
 * "there is a highlight" would re-select the row every time they clicked
 * away from it. And only once the row is in hand — selecting an id that is
 * not loaded shows an action bar for a row nobody can see.
 */
export function shouldSelectOnArrival({
  highlightId,
  isLoaded,
  isMobile,
  alreadySelectedFor,
}: {
  highlightId: string | null | undefined
  /** Is the row already among the pages in hand? */
  isLoaded: boolean
  isMobile: boolean
  alreadySelectedFor: string | null
}): boolean {
  if (highlightId == null || isMobile) return false
  return isLoaded && highlightId !== alreadySelectedFor
}

/**
 * Should the register scroll to the row it was sent to?
 *
 * **Once per arrival**, like the two above it, and this is the one whose
 * standing form did the most damage. The scroll ran from an effect keyed on
 * the row list, and the list is rebuilt every time a page loads or a query
 * refetches — so with a highlight still in the address, scrolling away from
 * the row loaded the next page, which rebuilt the list, which put the row
 * back in the middle of the screen. The register could not be scrolled.
 *
 * Only once the row can be found: a row still on a page that has not loaded
 * is not an arrival yet, and must not spend the one scroll.
 */
export function shouldScrollToHighlight({
  highlightId,
  isLocated,
  alreadyScrolledFor,
}: {
  highlightId: string | null | undefined
  /** Is the row in the list or the DOM, so there is somewhere to scroll to? */
  isLocated: boolean
  alreadyScrolledFor: string | null
}): boolean {
  if (highlightId == null) return false
  return isLocated && highlightId !== alreadyScrolledFor
}
