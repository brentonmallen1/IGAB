import type { Wish, WishTag } from '../../api/wishlist'
import { exportFilename } from '../../utils/exportFile'
import type { WishSegment } from './wishlistView'

/**
 * The rows the page is showing, as a spreadsheet: one row per item (an item
 * under two tags is listed once, its tags joined), in the order shown.
 * Amounts stay numbers and days stay ISO dates, so a spreadsheet can add and
 * sort them; a blank is a fact not given (nothing paid said), never zero.
 */

export interface CsvContext {
  tags: WishTag[]
  ownerName: (ownerId: string | null) => string
}

type Row = Record<string, string | number | null>

function base(w: Wish, ctx: CsvContext, tagName: Map<string, string>): Row {
  return {
    Item: w.name,
    Vendor: w.vendor ?? '',
    Whose: ctx.ownerName(w.owner_user_id),
    // The price now, of one; the price typed is the edit form's.
    Price: w.price_now,
    Quantity: w.quantity,
    // Served (`line_total`), never multiplied here.
    Total: w.total_now,
    Tags: w.tag_ids
      .map((id) => tagName.get(id))
      .filter(Boolean)
      .join('; '),
    Added: w.added_on,
  }
}

function wantedRow(w: Wish): Row {
  return {
    Priority: w.is_priority ? 'Yes' : '',
    'Waiting because': w.wait_reason ?? '',
    'Comes out of': w.envelope?.name ?? '',
    'Cool-off ends': w.cooling.until ?? '',
    Link: w.url ?? '',
  }
}

function boughtRow(w: Wish): Row {
  return {
    Paid: w.paid,
    Bought: w.bought_on ?? '',
    'Days waited': w.ending?.days ?? null,
    'Days past the cool-off': w.ending?.vs_cooling ?? null,
  }
}

function letGoRow(w: Wish): Row {
  return {
    'Let go': w.let_go_on ?? '',
    'Days on the list': w.ending?.days ?? null,
    Why: w.let_go_reason ?? '',
  }
}

const SEGMENT_ROW: Record<WishSegment, (w: Wish) => Row> = {
  wanted: wantedRow,
  bought: boughtRow,
  let_go: letGoRow,
}

export function csvRows(items: Wish[], segment: WishSegment, ctx: CsvContext): Row[] {
  const tagName = new Map(ctx.tags.map((t) => [t.id, t.name]))
  return items.map((w) => ({ ...base(w, ctx, tagName), ...SEGMENT_ROW[segment](w) }))
}

const FILE_PART: Record<WishSegment, string> = {
  wanted: 'wanted',
  bought: 'bought',
  let_go: 'let-go',
}

/** igab-wishlist-wanted.csv, the reports' naming (`exportFilename`). */
export function csvFilename(segment: WishSegment): string {
  return exportFilename(`wishlist-${FILE_PART[segment]}`, 'csv')
}
