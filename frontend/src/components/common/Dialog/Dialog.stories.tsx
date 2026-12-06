import type { Meta, StoryObj } from '@storybook/react-vite'
import { Button } from '../../ui'
import { Dialog } from './Dialog'
import { DialogSection } from './DialogLayout'

const meta: Meta<typeof Dialog> = { title: 'Overlays/Dialog', component: Dialog }
export default meta
type Story = StoryObj<typeof Dialog>

/** A plain dialog: the title and Close. */
export const Plain: Story = {
  render: () => (
    <Dialog
      title="Rename tag"
      onClose={() => {}}
      historyKey="story-plain"
      width="sm"
      footer={
        <>
          <Button>Cancel</Button>
          <Button variant="primary">Rename</Button>
        </>
      }
    >
      <DialogSection title="Name" />
    </Dialog>
  ),
}

/** A dialog about one thing: where it is from above its name, its facts
 *  under it, and controls about the whole of it beside it. On a phone the
 *  three open the sheet's body. */
export const AboutOneThing: Story = {
  render: () => (
    <Dialog
      title="Trekking poles"
      eyebrow="Trailhead Outfitters"
      description="trailhead.example/poles-carbon"
      headerActions={<Button size="sm">Edit</Button>}
      onClose={() => {}}
      historyKey="story-item"
      width="lg"
    >
      <DialogSection title="Why you’re waiting">
        Borrowing Sam’s first, to see if I use them on more than one hike.
      </DialogSection>
    </Dialog>
  ),
}
