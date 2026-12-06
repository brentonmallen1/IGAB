import type { Meta, StoryObj } from '@storybook/react-vite'
import { Surface } from '../common/Surface'
import { Badge } from './Badge'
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
          <MediaSlot size="card" />
          <div className="flex flex-col gap-2xs px-md pt-sm pb-md">
            <span className="text-xs text-fg-muted">Trailhead Outfitters</span>
            <span className="text-base font-semibold text-fg">Ultralight tent</span>
            {marked && (
              <Badge tone="accent" className="w-fit">
                Priority
              </Badge>
            )}
            <Meter className="mt-xs" value={0.6} label="Cool-off" valueText="12 days left" />
            <span className="text-xs text-fg-secondary">Cooling off · 12 days left</span>
          </div>
        </Surface>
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
