import type { Meta, StoryObj } from '@storybook/react-vite'
import { Landmark } from 'lucide-react'
import { Badge } from './Badge'
import { Banner } from './Banner'
import { Button } from './Button'
import type { Tone } from './tones'

const meta: Meta = { title: 'Primitives/Banner and Badge' }
export default meta
type Story = StoryObj

const TONES: Tone[] = ['neutral', 'info', 'accent', 'positive', 'warning', 'negative']

export const Banners: Story = {
  render: () => (
    <div className="flex max-w-[720px] flex-col gap-md">
      <Banner tone="info" title="3 possible duplicates" actions={<Button size="sm">Review</Button>}>
        Bank rows that look like ones you entered by hand.
      </Banner>
      <Banner tone="warning" title="Sapphire Visa payment due in 4 days">
        $1,240 is set aside; the statement balance is $1,380.
      </Banner>
      <Banner tone="negative" title="Sync failed" onDismiss={() => {}}>
        Harborstone asked to reconnect. Your other accounts synced.
      </Banner>
      <Banner tone="positive">Reconciled. The register matches the bank to the cent.</Banner>
      <Banner tone="accent" title="$420 ready to assign" />
      <Banner tone="neutral">Read-only: this month was imported from another app.</Banner>
    </div>
  ),
}

/** On each surface a banner can sit on: it must read as a notice on all of them. */
export const OnEverySurface: Story = {
  render: () => (
    <div className="grid gap-md desktop:grid-cols-2">
      {(
        [
          ['canvas', 'bg-canvas'],
          ['raised', 'bg-raised'],
          ['sunken', 'bg-sunken'],
          ['chrome', 'bg-chrome'],
        ] as const
      ).map(([s, bg]) => (
        <div key={s} className={`${bg} rounded-md border border-edge p-md`}>
          <p className="mb-sm text-xs text-fg-muted">{s}</p>
          <Banner tone="info">Bank-pending rows clear when the charge posts.</Banner>
        </div>
      ))}
    </div>
  ),
}

export const Badges: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-sm">
      {TONES.map((tone) => (
        <Badge key={tone} tone={tone}>
          {tone}
        </Badge>
      ))}
      <Badge tone="info" icon={<Landmark />}>
        Bank-pending
      </Badge>
    </div>
  ),
}
