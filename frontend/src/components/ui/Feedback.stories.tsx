import type { Meta, StoryObj } from '@storybook/react-vite'
import { Heart, Landmark } from 'lucide-react'
import { AttentionDot } from '../common/AttentionDot/AttentionDot'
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
      <Banner
        tone="warning"
        solid
        title="3 possible duplicates"
        actions={
          <Button variant="barPrimary" size="sm">
            Review
          </Button>
        }
      >
        Solid: it holds reconciling back until it is answered.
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
      {TONES.map((tone) => (
        <Badge key={`solid-${tone}`} tone={tone} solid>
          {tone} solid
        </Badge>
      ))}
    </div>
  ),
}

const clear = { uncategorized_count: 0, unapproved_count: 0, pending_count: 0 }

/** The attention dot (`common/AttentionDot`): never a count, named for what
 *  is waiting. An account's, by what waits on it — rows to file, to approve,
 *  still pending; a clear one draws nothing. Or one named by its caller,
 *  like the wishlist's when a watched price reached its mark. */
export const AttentionDots: Story = {
  render: () => (
    <div className="flex flex-col gap-sm text-sm text-fg">
      {[
        { name: 'Harborstone Checking', counts: { ...clear, uncategorized_count: 3 } },
        { name: 'Sapphire Visa', counts: { ...clear, unapproved_count: 5 } },
        { name: 'Cascade Point HYSA', counts: { ...clear, pending_count: 1 } },
        { name: 'Cash', counts: clear },
      ].map((a) => (
        <span key={a.name} className="flex items-center gap-sm">
          {a.name}
          <AttentionDot counts={a.counts} />
        </span>
      ))}
      <span className="flex items-center gap-sm">
        <Heart size={16} aria-hidden />
        Wishlist
        <AttentionDot tone="info" label="A price you’re watching reached your mark" />
      </span>
    </div>
  ),
}
