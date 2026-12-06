import type { Meta, StoryObj } from '@storybook/react-vite'

/**
 * The scale every primitive draws from, in the theme picked in the toolbar.
 * The values are the palette's own custom properties; nothing here is a
 * copy of them.
 */
const meta: Meta = { title: 'Foundations/Tokens' }
export default meta
type Story = StoryObj

const SURFACES = [
  ['canvas', 'bg-canvas', 'The page'],
  ['raised', 'bg-raised', 'Cards, sections'],
  ['sunken', 'bg-sunken', 'Wells inside a card'],
  ['chrome', 'bg-chrome', 'Toolbars, sticky headers'],
  ['overlay', 'bg-overlay', 'Dialogs, popovers'],
] as const

const TEXT = [
  ['fg', 'text-fg', 'Body text, figures'],
  ['fg-secondary', 'text-fg-secondary', 'Labels, supporting text'],
  ['fg-muted', 'text-fg-muted', 'Hints, placeholders, meta'],
] as const

const STATE = [
  ['accent', 'bg-accent', 'Your attention; the primary action'],
  ['positive', 'bg-positive', 'Funded, done, money in'],
  ['warning', 'bg-warning', 'A decision is coming'],
  ['negative', 'bg-negative', 'Wrong, short, overspent'],
  ['info', 'bg-info', 'Worth knowing'],
] as const

const SPACING = [
  ['2xs', 'w-2xs', '2px'],
  ['xs', 'w-xs', '4px'],
  ['sm', 'w-sm', '8px'],
  ['md', 'w-md', '16px'],
  ['lg', 'w-lg', '24px'],
  ['xl', 'w-xl', '32px'],
] as const

const TYPE = [
  ['display', 'text-display', '28px — a page’s one headline figure'],
  ['xl', 'text-xl', '22px'],
  ['lg', 'text-lg', '18px — page title'],
  ['md', 'text-md', '15px'],
  ['base', 'text-base', '14px — body'],
  ['sm', 'text-sm', '13px — controls, table text'],
  ['xs', 'text-xs', '11px — meta, badges'],
  ['2xs', 'text-2xs', '10px — caps labels only'],
] as const

function Row({ name, note, children }: { name: string; note: string; children: React.ReactNode }) {
  return (
    <div className="flex items-center gap-md border-b border-edge py-sm">
      {children}
      <code className="w-[120px] text-xs text-fg">{name}</code>
      <span className="text-xs text-fg-muted">{note}</span>
    </div>
  )
}

export const Colour: Story = {
  render: () => (
    <div className="grid max-w-[960px] gap-xl desktop:grid-cols-2">
      <section>
        <h2 className="mb-sm text-lg font-semibold text-fg">Surfaces</h2>
        {SURFACES.map(([name, cls, note]) => (
          <Row key={name} name={name} note={note}>
            <span className={`${cls} size-xl rounded-sm border border-edge-strong`} />
          </Row>
        ))}
        <h2 className="mt-lg mb-sm text-lg font-semibold text-fg">Text</h2>
        {TEXT.map(([name, cls, note]) => (
          <Row key={name} name={name} note={note}>
            <span className={`${cls} w-xl text-lg font-semibold`}>Aa</span>
          </Row>
        ))}
      </section>
      <section>
        <h2 className="mb-sm text-lg font-semibold text-fg">State — colour means something</h2>
        {STATE.map(([name, cls, note]) => (
          <Row key={name} name={name} note={note}>
            <span className={`${cls} size-xl rounded-sm`} />
          </Row>
        ))}
      </section>
    </div>
  ),
}

export const Spacing: Story = {
  render: () => (
    <div className="max-w-[480px]">
      {SPACING.map(([name, cls, px]) => (
        <Row key={name} name={name} note={px}>
          <span className={`${cls} h-md rounded-sm bg-accent`} />
        </Row>
      ))}
    </div>
  ),
}

export const Type: Story = {
  render: () => (
    <div className="max-w-[720px]">
      {TYPE.map(([name, cls, note]) => (
        <Row key={name} name={name} note={note}>
          <span className={`${cls} w-[220px] truncate text-fg`}>$1,284.50</span>
        </Row>
      ))}
    </div>
  ),
}
