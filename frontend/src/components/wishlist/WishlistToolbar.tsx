import { Download, Flag, Grid2x2, Grid3x3, Group, Rows3, Square, Tags, Users } from 'lucide-react'
import type { CardSize, WishlistView } from '../../stores/wishlistStore'
import { Surface } from '../common/Surface'
import {
  IconButton,
  SearchInput,
  SegmentedControl,
  SelectChip,
  type SegmentedOption,
  type SelectChipOption,
} from '../ui'
import { ALL_ITEMS, EVERYONE, type OwnerFilter } from './wishOwner'
import type { GroupBy, PhoneView, WishSegment } from './wishlistView'

/** The chip's empty value is its default: SelectChip always draws the empty
 *  option first, labelled with the placeholder, so the default is that
 *  option rather than a second copy of it. */
const NO_GROUPING = 'No grouping'
const GROUP_OPTIONS: { value: GroupBy; label: string }[] = [
  { value: 'tag', label: 'By tag' },
  { value: 'vendor', label: 'By vendor' },
  { value: 'envelope', label: 'By envelope' },
  { value: 'whose', label: 'By whose' },
]

/** One choice for how the list is drawn: cards at one of three sizes, or the
 *  table. The size is a card's, so it shares the view's control rather than
 *  adding one that does nothing while the table shows. Icons by density. */
type Layout = CardSize | 'table'
const LAYOUT_OPTIONS: SegmentedOption<Layout>[] = [
  { value: 'big', label: <Square aria-hidden />, ariaLabel: 'Big cards', title: 'Big cards' },
  { value: 'medium', label: <Grid2x2 aria-hidden />, ariaLabel: 'Cards', title: 'Cards' },
  {
    value: 'small',
    label: <Grid3x3 aria-hidden />,
    ariaLabel: 'Small cards',
    title: 'Small cards',
  },
  { value: 'table', label: <Rows3 aria-hidden />, ariaLabel: 'Table', title: 'Table' },
]

const PHONE_OPTIONS: SegmentedOption<PhoneView>[] = [
  { value: 'priority', label: 'Priority' },
  { value: 'tag', label: 'By tag' },
  { value: 'vendor', label: 'By vendor' },
  { value: 'newest', label: 'Newest' },
]

function segmentOptions(counts: Record<WishSegment, number>): SegmentedOption<WishSegment>[] {
  const option = (value: WishSegment, word: string) => ({
    value,
    label: (
      <>
        {word} <span className="tabular-nums">{counts[value]}</span>
      </>
    ),
  })
  return [option('wanted', 'Wanted'), option('bought', 'Bought'), option('let_go', 'Let go')]
}

interface SearchProps {
  query: string
  onQuery: (q: string) => void
}

function Search({ query, onQuery, className }: SearchProps & { className?: string }) {
  return (
    <SearchInput
      aria-label="Search the wishlist"
      placeholder="Search items, vendors, notes"
      value={query}
      onChange={(e) => onQuery(e.target.value)}
      onClear={() => onQuery('')}
      className={className}
    />
  )
}

interface DesktopProps extends SearchProps {
  counts: Record<WishSegment, number>
  segment: WishSegment
  onSegment: (s: WishSegment) => void
  view: WishlistView
  onView: (v: WishlistView) => void
  cardSize: CardSize
  onCardSize: (size: CardSize) => void
  priorityOnly: boolean
  onPriorityOnly: (on: boolean) => void
  whose: OwnerFilter
  whoseOptions: SelectChipOption[]
  onWhose: (w: OwnerFilter) => void
  groupBy: GroupBy
  onGroupBy: (g: GroupBy) => void
  /** Null when there is nothing shown to export. */
  onExport: (() => void) | null
  onManageTags: () => void
}

/**
 * The wishlist's tools on a desktop: one row in a chrome band under the
 * header. Which list and the search lead; the wanted list's narrowing follows
 * as icon toggles and filter chips, then how it is drawn (three card sizes
 * or the table), the way the budget's and the reports'
 * filter bars narrow theirs; export and tags sit at the end. Add item and the
 * report are the page's actions, in the header beside the title.
 *
 * Two groups: which list and the search, then the narrowing and the tools.
 * From the container's `lg` width (900px) they share one row; below it the
 * second takes a row of its own, the search keeping the first.
 */
export function WishlistToolbar(props: DesktopProps) {
  const wanted = props.segment === 'wanted'
  return (
    <Surface variant="chrome" className="@container px-lg py-sm">
      <div className="flex flex-col gap-sm @lg:flex-row @lg:items-center">
        <div className="flex min-w-0 flex-1 items-center gap-sm">
          <SegmentedControl
            label="Show"
            value={props.segment}
            onValueChange={props.onSegment}
            options={segmentOptions(props.counts)}
          />
          <Search query={props.query} onQuery={props.onQuery} className="min-w-0 flex-1" />
        </div>
        <div className="flex items-center gap-sm">
          {wanted && (
            <>
              <IconButton
                variant="secondary"
                icon={<Flag aria-hidden />}
                label="Priorities only"
                aria-pressed={props.priorityOnly}
                onClick={() => props.onPriorityOnly(!props.priorityOnly)}
              />
              <SelectChip
                icon={Users}
                value={props.whose === EVERYONE ? '' : props.whose}
                onChange={(v) => props.onWhose(v === '' ? EVERYONE : v)}
                groups={[
                  { label: '', options: props.whoseOptions.filter((o) => o.value !== EVERYONE) },
                ]}
                placeholder={ALL_ITEMS}
                active={props.whose !== EVERYONE}
                title="Whose items to show"
                ariaLabel="Whose"
              />
              <SelectChip
                icon={Group}
                value={props.groupBy === 'none' ? '' : props.groupBy}
                onChange={(v) => props.onGroupBy(v === '' ? 'none' : (v as GroupBy))}
                groups={[{ label: '', options: GROUP_OPTIONS }]}
                placeholder={NO_GROUPING}
                active={props.groupBy !== 'none'}
                title="Group the list"
                ariaLabel="Group by"
              />
              <SegmentedControl
                label="View"
                value={props.view === 'table' ? 'table' : props.cardSize}
                onValueChange={(v) => {
                  if (v === 'table') return props.onView('table')
                  props.onCardSize(v)
                  props.onView('cards')
                }}
                options={LAYOUT_OPTIONS}
              />
            </>
          )}
          <div className="ms-auto flex items-center gap-sm">
            <IconButton
              variant="secondary"
              icon={<Download aria-hidden />}
              label={props.onExport === null ? 'Nothing shown to export' : 'Export CSV'}
              onClick={props.onExport ?? undefined}
              disabled={props.onExport === null}
            />
            <IconButton
              variant="secondary"
              icon={<Tags aria-hidden />}
              label="Manage tags"
              onClick={props.onManageTags}
            />
          </div>
        </div>
      </div>
    </Surface>
  )
}

interface PhoneProps extends SearchProps {
  counts: Record<WishSegment, number>
  segment: WishSegment
  onSegment: (s: WishSegment) => void
  phoneView: PhoneView
  onPhoneView: (v: PhoneView) => void
}

/**
 * The same tools on a phone (the Phone board): which list, a search box, and
 * for the wanted list one row of chips — priorities only, by tag, by vendor,
 * or newest first. Each row scrolls sideways rather than wrapping.
 */
export function PhoneWishlistToolbar(props: PhoneProps) {
  return (
    <Surface variant="chrome" className="flex flex-col gap-sm px-md py-sm">
      <SegmentedControl
        fill
        label="Show"
        value={props.segment}
        onValueChange={props.onSegment}
        options={segmentOptions(props.counts)}
      />
      <Search query={props.query} onQuery={props.onQuery} />
      {props.segment === 'wanted' && (
        <div className="overflow-x-auto">
          <SegmentedControl
            fill
            label="Show the wanted list"
            value={props.phoneView}
            onValueChange={props.onPhoneView}
            options={PHONE_OPTIONS}
          />
        </div>
      )}
    </Surface>
  )
}
