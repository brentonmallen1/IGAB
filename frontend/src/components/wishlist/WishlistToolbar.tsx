import { Download, Flag, LayoutGrid, Plus, Rows3, Tags } from 'lucide-react'
import type { ReactNode } from 'react'
import type { WishlistView } from '../../stores/wishlistStore'
import { Surface } from '../common/Surface'
import {
  Button,
  IconButton,
  SearchInput,
  SegmentedControl,
  ToggleChip,
  type SegmentedOption,
} from '../ui'
import type { OwnerFilter } from './wishOwner'
import type { GroupBy, PhoneView, WishSegment } from './wishlistView'

const GROUP_OPTIONS: SegmentedOption<GroupBy>[] = [
  { value: 'tag', label: 'Tag' },
  { value: 'vendor', label: 'Vendor' },
  { value: 'envelope', label: 'Envelope' },
  { value: 'whose', label: 'Whose' },
  { value: 'none', label: 'None' },
]

const VIEW_OPTIONS: SegmentedOption<WishlistView>[] = [
  {
    value: 'cards',
    label: (
      <>
        <LayoutGrid aria-hidden />
        Cards
      </>
    ),
  },
  {
    value: 'table',
    label: (
      <>
        <Rows3 aria-hidden />
        Table
      </>
    ),
  },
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

/** A label and the control it names, on one line. */
function Labelled({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex items-center gap-xs text-xs font-medium text-fg-secondary">
      <span aria-hidden>{label}</span>
      {children}
    </div>
  )
}

interface DesktopProps extends SearchProps {
  counts: Record<WishSegment, number>
  segment: WishSegment
  onSegment: (s: WishSegment) => void
  view: WishlistView
  onView: (v: WishlistView) => void
  priorityOnly: boolean
  onPriorityOnly: (on: boolean) => void
  whose: OwnerFilter
  whoseOptions: { value: OwnerFilter; label: string }[]
  onWhose: (w: OwnerFilter) => void
  groupBy: GroupBy
  onGroupBy: (g: GroupBy) => void
  /** Null when there is nothing shown to export. */
  onExport: (() => void) | null
  onAdd: () => void
  onManageTags: () => void
}

/**
 * The wishlist's tools on a desktop, in a chrome band under the header.
 * First row: which list, the search, cards or table, export, and Add item.
 * Second row, for the wanted list only: priority only, whose, what to group
 * by, and Manage tags.
 */
export function WishlistToolbar(props: DesktopProps) {
  const wanted = props.segment === 'wanted'
  return (
    <Surface variant="chrome" className="@container flex flex-col gap-sm px-lg py-sm">
      <div className="flex flex-wrap items-center gap-sm">
        <SegmentedControl
          label="Show"
          value={props.segment}
          onValueChange={props.onSegment}
          options={segmentOptions(props.counts)}
        />
        <Search
          query={props.query}
          onQuery={props.onQuery}
          className="order-last basis-full @lg:order-none @lg:flex-1 @lg:basis-0"
        />
        {wanted && (
          <SegmentedControl
            label="View"
            value={props.view}
            onValueChange={props.onView}
            options={VIEW_OPTIONS}
          />
        )}
        <IconButton
          variant="secondary"
          icon={<Download aria-hidden />}
          label={props.onExport === null ? 'Nothing shown to export' : 'Export CSV'}
          onClick={props.onExport ?? undefined}
          disabled={props.onExport === null}
        />
        <Button variant="primary" onClick={props.onAdd}>
          <Plus aria-hidden />
          Add item
        </Button>
      </div>
      {wanted && (
        <div className="flex flex-wrap items-center gap-x-md gap-y-sm">
          <ToggleChip
            pressed={props.priorityOnly}
            onClick={() => props.onPriorityOnly(!props.priorityOnly)}
          >
            <Flag aria-hidden />
            Priority only
          </ToggleChip>
          <Labelled label="Whose">
            <SegmentedControl
              size="sm"
              label="Whose"
              value={props.whose}
              onValueChange={props.onWhose}
              options={props.whoseOptions}
            />
          </Labelled>
          <Labelled label="Group by">
            <SegmentedControl
              size="sm"
              label="Group by"
              value={props.groupBy}
              onValueChange={props.onGroupBy}
              options={GROUP_OPTIONS}
            />
          </Labelled>
          <IconButton
            variant="secondary"
            className="ms-auto"
            icon={<Tags aria-hidden />}
            label="Manage tags"
            onClick={props.onManageTags}
          />
        </div>
      )}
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
