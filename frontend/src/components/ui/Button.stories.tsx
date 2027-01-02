import type { Meta, StoryObj } from '@storybook/react-vite'
import { Download, Pencil, Plus, RefreshCw, RotateCw, Trash2, X } from 'lucide-react'
import { Button } from './Button'
import { Fab, IconButton } from './IconButton'

const meta: Meta<typeof Button> = {
  title: 'Primitives/Button',
  component: Button,
  args: { children: 'Save', variant: 'primary', size: 'md' },
}
export default meta
type Story = StoryObj<typeof Button>

export const Playground: Story = {}

/** One of each. At most one primary per view or dialog. */
export const Variants: Story = {
  render: () => (
    <div className="flex flex-col gap-lg">
      {(['md', 'sm'] as const).map((size) => (
        <div key={size} className="flex flex-wrap items-center gap-sm">
          <Button size={size} variant="primary">
            Assign
          </Button>
          <Button size={size} variant="secondary">
            <Download /> Export
          </Button>
          <Button size={size} variant="danger">
            <Trash2 /> Delete
          </Button>
          <Button size={size} variant="ghost">
            <Plus /> Add category
          </Button>
          <Button size={size} variant="figure">
            $1,240.00
          </Button>
          <Button size={size} variant="link">
            See all transactions
          </Button>
        </div>
      ))}
    </div>
  ),
}

export const States: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-sm">
      <Button variant="primary" busy>
        Saving
      </Button>
      <Button variant="primary" disabled>
        Disabled
      </Button>
      <Button variant="secondary" disabled>
        Disabled
      </Button>
    </div>
  ),
}

/** The dialog footer: Cancel then the action, the action rightmost. */
export const DialogFooter: Story = {
  render: () => (
    <div className="flex max-w-[420px] bg-overlay justify-end gap-sm rounded-md border border-edge p-md">
      <Button variant="secondary">Cancel</Button>
      <Button variant="primary">Move money</Button>
    </div>
  ),
}

export const IconButtons: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-xs">
      <IconButton label="Edit" icon={<Pencil />} />
      <IconButton label="Sync now" icon={<RefreshCw />} />
      <IconButton label="Delete" icon={<Trash2 />} variant="danger" />
      <IconButton label="Remove this row" icon={<Trash2 />} variant="remove" />
      <IconButton label="Add" icon={<Plus />} size="sm" />
    </div>
  ),
}

/** On a photo: the receipt viewer's toolbar and a thumbnail's delete. The
 *  colours are fixed, because the ground is the picture, not the theme. */
export const OnMedia: Story = {
  render: () => (
    <div className="flex items-start justify-between gap-xs rounded-md bg-[linear-gradient(135deg,#f4f1ea,#9a8f7a)] p-sm">
      <div className="flex gap-xs">
        <IconButton variant="media" label="Rotate" icon={<RotateCw />} noTooltip />
        <IconButton variant="media" label="Download" icon={<Download />} noTooltip />
      </div>
      <IconButton variant="media" size="sm" label="Delete" icon={<Trash2 />} noTooltip />
      <IconButton variant="media" label="Close" icon={<X />} noTooltip />
    </div>
  ),
}

/** The phone bar's +: one per screen, at the thumb's home position. */
export const FloatingAction: Story = {
  render: () => <Fab label="Add transaction" icon={<Plus />} />,
}
