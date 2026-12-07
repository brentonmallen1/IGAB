import type { Meta, StoryObj } from '@storybook/react-vite'
import { CircleSlash, Hourglass, ShoppingBag, Tag } from 'lucide-react'
import { Surface } from '../common/Surface'
import { Badge } from './Badge'
import { Facts } from './Facts'
import { MediaSlot } from './MediaSlot'
import { Meter } from './Meter'
import { Table, TableCell, TableGroupRow, TableHeaderCell, TableRow } from './Table'

const meta: Meta = { title: 'Primitives/Cards, tables and meters' }
export default meta
type Story = StoryObj

/** The card a list of things is drawn as: a picture slot, its facts, a
 *  meter. A marked one (a priority) takes the accent edge and says so. */
export const Cards: Story = {
  render: () => (
    <div className="grid max-w-[720px] grid-cols-2 gap-md">
      {[false, true].map((marked) => (
        <Surface
          key={String(marked)}
          as="article"
          pressable
          edge={marked ? 'accent' : undefined}
          className="flex flex-col overflow-hidden"
        >
          <MediaSlot
            size="card"
            badge={
              marked && (
                <Badge tone="accent" solid>
                  Priority
                </Badge>
              )
            }
          />
          <div className="flex flex-col gap-2xs px-md pt-sm pb-md">
            <span className="text-xs text-fg-muted">Trailhead Outfitters</span>
            <span className="text-base font-semibold text-fg">Ultralight tent</span>
            <Meter className="mt-xs" value={0.6} label="Cool-off" valueText="12 days left" />
            <span className="text-xs text-fg-secondary">Cooling off · 12 days left</span>
          </div>
        </Surface>
      ))}
    </div>
  ),
}

/** A light photo and a dark one, each with a solid badge pinned to its
 *  corner: the label keeps its own ground, so it reads on either. A wash
 *  badge took its colour from the picture and vanished on the light one. */
const PHOTO_LIGHT =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200"><rect width="500" height="200" fill="white"/><rect x="40" y="40" width="420" height="120" rx="12" fill="linen"/></svg>'
  )
const PHOTO_DARK =
  'data:image/svg+xml;utf8,' +
  encodeURIComponent(
    '<svg xmlns="http://www.w3.org/2000/svg" width="500" height="200"><rect width="500" height="200" fill="black"/><circle cx="250" cy="100" r="70" fill="dimgray"/></svg>'
  )

export const BadgesOnPictures: Story = {
  render: () => (
    <div className="grid max-w-[720px] grid-cols-2 gap-md">
      {[PHOTO_LIGHT, PHOTO_DARK].map((src) => (
        <div key={src} className="overflow-hidden rounded-md border border-edge">
          <MediaSlot
            size="card"
            src={src}
            alt="A product photo"
            badge={
              <Badge tone="accent" solid>
                Priority
              </Badge>
            }
          />
        </div>
      ))}
    </div>
  ),
}

export const Meters: Story = {
  render: () => (
    <div className="flex max-w-[320px] flex-col gap-md">
      {[0, 0.25, 0.6, 1].map((v) => (
        <Meter key={v} value={v} label="Cool-off" valueText={`${Math.round(v * 100)}%`} />
      ))}
    </div>
  ),
}

/** Facts: a label over each value, side by side, for a few short ones; one
 *  to a line, label and figure at either end, for a figure beside a picker. */
export const FactLists: Story = {
  render: () => (
    <div className="flex max-w-[480px] flex-col gap-lg">
      <div className="flex flex-col gap-xs">
        <span className="text-lg font-semibold text-fg">28 days left</span>
        <Meter value={0.07} label="Cool-off" valueText="28 days left" />
        <Facts
          items={[
            { label: 'Added', value: 'Dec 4' },
            { label: 'Cool-off', value: '30 days' },
            { label: 'Ends', value: 'Jan 3' },
          ]}
        />
      </div>
      <Facts layout="list" items={[{ label: 'Available this month', value: '$420.00' }]} />
    </div>
  ),
}

/** A page's headline figures: a strip of columns split by hairlines, each a
 *  titled heading with its icon, one large figure, and a note under it. */
export const FactStrip: Story = {
  render: () => (
    <Facts
      layout="strip"
      items={[
        { icon: <Hourglass aria-hidden />, label: 'Cooling off', value: '5', note: 'of 8 wanted' },
        {
          icon: <Tag aria-hidden />,
          label: 'Wanted altogether',
          value: '$2,306',
          note: 'at today’s prices',
        },
        {
          icon: <ShoppingBag aria-hidden />,
          label: 'Bought this year',
          value: '8',
          note: '7 after the cool-off',
        },
        {
          icon: <CircleSlash aria-hidden />,
          label: 'Not spent this year',
          value: '$812',
          note: '4 things let go',
        },
      ]}
    />
  ),
}

export const PictureSlots: Story = {
  render: () => (
    <div className="flex max-w-[720px] flex-col gap-md">
      <div className="w-[280px] overflow-hidden rounded-md border border-edge">
        <MediaSlot size="card" />
      </div>
      <div className="flex items-center gap-md">
        <MediaSlot size="picture" />
        <MediaSlot size="row" />
        <MediaSlot size="thumb" />
      </div>
      {/* Tinted by each thing's id: every chart colour of the theme. */}
      <div className="flex flex-wrap items-center gap-md">
        {['tent', 'poles', 'desk', 'arm', 'keyboard', 'guitar', 'oven', 'knife'].map((seed) => (
          <MediaSlot key={seed} size="picture" tintSeed={seed} />
        ))}
      </div>
    </div>
  ),
}

/** A table read across. The marked row (a priority) has the accent edge,
 *  and says so in words for a screen reader; a heading row starts a group. */
export const Tables: Story = {
  render: () => (
    <Table
      label="Wanted"
      className="max-w-[720px]"
      head={
        <>
          <TableHeaderCell>Item</TableHeaderCell>
          <TableHeaderCell>Vendor</TableHeaderCell>
          <TableHeaderCell align="end">Price</TableHeaderCell>
          <TableHeaderCell>Waiting because</TableHeaderCell>
        </>
      }
    >
      <TableGroupRow colSpan={4}>
        Home office <span className="ms-xs font-normal text-fg-muted">2 items · $669.00</span>
      </TableGroupRow>
      <TableRow marked>
        <TableCell>
          <span className="flex items-center gap-sm font-semibold">
            <MediaSlot size="thumb" />
            Standing desk frame <span className="sr-only">(priority)</span>
          </span>
        </TableCell>
        <TableCell quiet>Lumen Home</TableCell>
        <TableCell align="end">$540.00</TableCell>
        <TableCell quiet clip>
          Trying a box on the desk for a month, to see whether standing sticks.
        </TableCell>
      </TableRow>
      <TableRow>
        <TableCell>
          <span className="flex items-center gap-sm font-semibold">
            <MediaSlot size="thumb" />
            Monitor arm
          </span>
        </TableCell>
        <TableCell quiet>Bytewise</TableCell>
        <TableCell align="end">$129.00</TableCell>
        <TableCell quiet clip>
          Only if the desk happens.
        </TableCell>
      </TableRow>
    </Table>
  ),
}
