import type { Meta, StoryObj } from '@storybook/react-vite'
import { Pencil, Plus, Upload } from 'lucide-react'
import { MemoryRouter } from 'react-router-dom'
import { Badge } from './Badge'
import { Button } from './Button'
import { IconButton } from './IconButton'
import { PageHeader } from './PageHeader'

const meta: Meta = {
  title: 'Primitives/PageHeader',
  decorators: [
    (Story) => (
      <MemoryRouter initialEntries={['/accounts/acc-1']}>
        <Story />
      </MemoryRouter>
    ),
  ],
}
export default meta
type Story = StoryObj

const accountActions = (
  <>
    <IconButton variant="secondary" label="Edit account" icon={<Pencil />} />
    <IconButton variant="secondary" label="Import transactions from CSV" icon={<Upload />} />
    <Button>Sync</Button>
    <Button variant="primary">Reconcile</Button>
  </>
)

const figures = (
  <p className="text-xl font-bold text-positive">
    $8,243.24 <span className="text-xs font-normal text-fg-muted">Working balance</span>
  </p>
)

export const ListPage: Story = {
  render: () => (
    <PageHeader
      title="Payees"
      meta={<span>52 payees</span>}
      actions={
        <Button variant="primary">
          <Plus aria-hidden />
          Add payee
        </Button>
      }
    />
  ),
}

export const DrillIn: Story = {
  render: () => (
    <PageHeader
      title="Checking"
      back
      meta={
        <>
          <Badge>On budget</Badge>
          <Badge tone="positive">Reconciled today</Badge>
        </>
      }
      actions={accountActions}
    >
      {figures}
    </PageHeader>
  ),
}

/** 560px of header: what a half-width window leaves beside the sidebar. The
 *  actions take the last row, after the figures, and a long name truncates. */
export const HalfWidth: Story = {
  render: () => (
    <div className="max-w-[560px] border border-edge">
      <PageHeader
        title="Harborstone Everyday Checking (joint)"
        back
        meta={<Badge>On budget</Badge>}
        actions={accountActions}
      >
        {figures}
      </PageHeader>
    </div>
  ),
}
