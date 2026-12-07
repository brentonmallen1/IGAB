import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import { useState } from 'react'
import {
  ActionChip,
  Banner,
  Button,
  CheckboxField,
  ChipRemove,
  DateChip,
  Fab,
  Field,
  IconButton,
  Input,
  LockedValue,
  MediaSlot,
  PanelTabs,
  QuantityInput,
  RadioGroup,
  SearchInput,
  SegmentedControl,
  Select,
  SelectChip,
  Switch,
  Tabs,
  ToggleChip,
} from '.'
import { Combobox } from '../common/Combobox/Combobox'

/**
 * What the primitives promise beyond their look — each is a bug some
 * hand-rolled control in this app shipped with.
 */

describe('Field', () => {
  it('names the control by its label and describes it by its hint', () => {
    render(
      <Field label="Payee" hint="As it reads in the register.">
        <Input />
      </Field>
    )
    const input = screen.getByRole('textbox', { name: 'Payee' })
    expect(input).toHaveAccessibleDescription('As it reads in the register.')
    expect(input).not.toHaveAttribute('aria-invalid')
  })

  it('an error replaces the hint, marks the control invalid and is announced', () => {
    render(
      <Field label="Amount" hint="In dollars." error="Enter an amount, like 12.50">
        <Input />
      </Field>
    )
    const input = screen.getByRole('textbox', { name: 'Amount' })
    expect(input).toHaveAttribute('aria-invalid', 'true')
    expect(input).toHaveAccessibleDescription('Enter an amount, like 12.50')
    expect(screen.queryByText('In dollars.')).not.toBeInTheDocument()
    expect(screen.getByRole('alert')).toHaveTextContent('Enter an amount')
  })

  it('an action beside the label is not part of the control’s name', () => {
    render(
      <Field label="Type" action={<IconButton label="What do types mean?" icon={<span />} />}>
        <Select>
          <option>Checking</option>
        </Select>
      </Field>
    )
    expect(screen.getByRole('combobox', { name: 'Type' })).toBeInTheDocument()
    expect(screen.getByRole('button', { name: 'What do types mean?' })).toBeInTheDocument()
  })

  it('wires a Select and a Switch the same way', () => {
    render(
      <>
        <Field label="Account">
          <Select>
            <option>Sapphire Visa</option>
          </Select>
        </Field>
        <Field inline label="Sync enabled" hint="Last synced: never">
          <Switch />
        </Field>
      </>
    )
    expect(screen.getByRole('combobox', { name: 'Account' })).toBeInTheDocument()
    expect(screen.getByRole('switch', { name: 'Sync enabled' })).toHaveAccessibleDescription(
      'Last synced: never'
    )
  })

  it('a group names its buttons together, not the first one alone', () => {
    // The paycheck stepper: a <label> would name only the − button.
    render(
      <Field group label="Paychecks this month" hint="Up to ten.">
        <IconButton label="Fewer paychecks" icon={<span />} />
        <span>2</span>
        <IconButton label="More paychecks" icon={<span />} />
      </Field>
    )
    const group = screen.getByRole('group', { name: 'Paychecks this month' })
    expect(group).toHaveAccessibleDescription('Up to ten.')
    expect(screen.getByRole('button', { name: 'Fewer paychecks' })).toBeInTheDocument()
    expect(document.querySelector('label')).toBeNull()
  })
})

describe('Button', () => {
  it('does not submit the form it sits in unless it says so', () => {
    const onSubmit = vi.fn((e: React.FormEvent) => e.preventDefault())
    render(
      <form onSubmit={onSubmit}>
        <Button>Cancel</Button>
        <Button type="submit">Save</Button>
      </form>
    )
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    expect(onSubmit).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('button', { name: 'Save' }))
    expect(onSubmit).toHaveBeenCalledOnce()
  })

  it('while busy: still focusable and named, but a press does nothing', () => {
    const onClick = vi.fn()
    render(
      <Button busy onClick={onClick}>
        Saving
      </Button>
    )
    const button = screen.getByRole('button', { name: 'Saving' })
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })

  it('asChild styles a link without nesting a button in it', () => {
    render(
      <Button asChild variant="link">
        <a href="/accounts">All accounts</a>
      </Button>
    )
    const link = screen.getByRole('link', { name: 'All accounts' })
    expect(link.querySelector('button')).toBeNull()
  })

  it('says its variant, and reaches the tap floor on a phone in every one', () => {
    // dialog-btn and settings-btn each carried their own 44px phone floor,
    // and only where someone had remembered to write it.
    for (const variant of ['primary', 'secondary', 'danger', 'ghost'] as const) {
      const { unmount } = render(<Button variant={variant}>Go</Button>)
      const button = screen.getByRole('button', { name: 'Go' })
      expect(button).toHaveAttribute('data-variant', variant)
      expect(button).toHaveClass('phone:min-h-tap')
      unmount()
    }
    render(<Button>Cancel</Button>)
    expect(screen.getByRole('button', { name: 'Cancel' })).toHaveAttribute(
      'data-variant',
      'secondary'
    )
  })
})

describe('IconButton', () => {
  it('is named by its label, not its icon', () => {
    render(<IconButton label="Delete" icon={<svg />} noTooltip />)
    expect(screen.getByRole('button', { name: 'Delete' })).toBeInTheDocument()
  })

  it('while busy: named, focusable, and a press does nothing (busy never reaches the DOM)', () => {
    const onClick = vi.fn()
    render(<IconButton label="Find duplicates" icon={<svg />} busy onClick={onClick} noTooltip />)
    const button = screen.getByRole('button', { name: 'Find duplicates' })
    expect(button).not.toBeDisabled()
    expect(button).toHaveAttribute('aria-busy', 'true')
    expect(button).not.toHaveAttribute('busy')
    fireEvent.click(button)
    expect(onClick).not.toHaveBeenCalled()
  })
})

describe('SegmentedControl', () => {
  it('moves to the pressed option, and pressing the chosen one leaves it chosen', () => {
    const onValueChange = vi.fn()
    render(
      <SegmentedControl
        label="Period"
        value="6m"
        onValueChange={onValueChange}
        options={[
          { value: '3m', label: '3 months' },
          { value: '6m', label: '6 months' },
        ]}
      />
    )
    expect(screen.getByRole('radiogroup', { name: 'Period' })).toBeInTheDocument()
    fireEvent.click(screen.getByRole('radio', { name: '6 months' }))
    expect(onValueChange).not.toHaveBeenCalled()
    fireEvent.click(screen.getByRole('radio', { name: '3 months' }))
    expect(onValueChange).toHaveBeenCalledWith('3m')
  })

  it('an option can be disabled, and its title says why', () => {
    const onValueChange = vi.fn()
    render(
      <SegmentedControl
        label="Money"
        value="cash"
        onValueChange={onValueChange}
        options={[
          { value: 'cash', label: 'Cash' },
          {
            value: 'ef',
            label: 'Emergency fund',
            disabled: true,
            title: 'No emergency fund chosen',
          },
        ]}
      />
    )
    const ef = screen.getByRole('radio', { name: 'Emergency fund' })
    expect(ef).toBeDisabled()
    expect(ef).toHaveAttribute('title', 'No emergency fund chosen')
    fireEvent.click(ef)
    expect(onValueChange).not.toHaveBeenCalled()
  })
})

describe('CheckboxField', () => {
  function Box({ onChange = () => {} }: { onChange?: (c: boolean) => void }) {
    const [on, setOn] = useState(false)
    return (
      <CheckboxField
        label="Back up first"
        hint="A copy is saved before anything is replaced."
        checked={on}
        onCheckedChange={(c) => {
          setOn(c)
          onChange(c)
        }}
      />
    )
  }

  it('is named by its sentence, described by its hint, and the words tick it', () => {
    const onChange = vi.fn()
    render(<Box onChange={onChange} />)
    const box = screen.getByRole('checkbox', { name: 'Back up first' })
    expect(box).toHaveAccessibleDescription('A copy is saved before anything is replaced.')
    fireEvent.click(screen.getByText('Back up first'))
    expect(box).toBeChecked()
    // A plain boolean, never Radix's 'indeterminate'.
    expect(onChange).toHaveBeenLastCalledWith(true)
  })
})

describe('RadioGroup', () => {
  function Scope() {
    const [v, setV] = useState<'all' | 'structure'>('all')
    return (
      <RadioGroup
        label="What to copy"
        value={v}
        onValueChange={setV}
        options={[
          { value: 'all', label: 'Everything' },
          { value: 'structure', label: 'Structure only', hint: 'The register is emptied.' },
        ]}
      />
    )
  }

  it('is one named group; an option is named by its words and described by its hint', () => {
    render(<Scope />)
    expect(screen.getByRole('radiogroup', { name: 'What to copy' })).toBeInTheDocument()
    const structure = screen.getByRole('radio', { name: 'Structure only' })
    expect(structure).toHaveAccessibleDescription('The register is emptied.')
    expect(screen.getByRole('radio', { name: 'Everything' })).toBeChecked()
    fireEvent.click(screen.getByText('Structure only'))
    expect(structure).toBeChecked()
    expect(screen.getByRole('radio', { name: 'Everything' })).not.toBeChecked()
  })
})

describe('Banner', () => {
  it('is silent on load, and announced when it arrives because of an action', () => {
    const { rerender } = render(<Banner tone="negative">Sync failed</Banner>)
    expect(screen.queryByRole('alert')).not.toBeInTheDocument()
    rerender(
      <Banner tone="negative" live>
        Sync failed
      </Banner>
    )
    expect(screen.getByRole('alert')).toHaveTextContent('Sync failed')
    rerender(
      <Banner tone="info" live>
        Synced
      </Banner>
    )
    expect(screen.getByRole('status')).toHaveTextContent('Synced')
  })

  it('on a phone its actions wrap under the words and reach the tap floor', () => {
    // What PendingReviewBanner.css used to promise on its own (tapTargets
    // read it): a View button pushed off the edge, or 24px tall on a phone.
    render(<Banner actions={<Button size="sm">View</Button>}>4 transactions to review.</Banner>)
    const button = screen.getByRole('button', { name: 'View' })
    expect(button.parentElement).toHaveClass('flex-wrap')
    expect(button.parentElement?.parentElement).toHaveClass('flex-wrap')
    expect(button).toHaveClass('phone:min-h-tap')
  })

  it('offers a dismiss only when it can be dismissed', () => {
    const onDismiss = vi.fn()
    const { rerender } = render(<Banner>Note</Banner>)
    expect(screen.queryByRole('button', { name: 'Dismiss' })).not.toBeInTheDocument()
    rerender(<Banner onDismiss={onDismiss}>Note</Banner>)
    fireEvent.click(screen.getByRole('button', { name: 'Dismiss' }))
    expect(onDismiss).toHaveBeenCalledOnce()
  })
})

describe('Field with a house picker', () => {
  // The editor's Category and Account pickers sat beside 32px Inputs at
  // their own 26px with their own corners, and their visible labels named
  // nothing (aria-label carried the name, the <label> pointed nowhere).
  it('names the Combobox by its label and gives it the field look', () => {
    render(
      <Field label="Category" hint="Where the money went.">
        <Combobox value={null} options={[{ id: 'c1', label: 'Groceries' }]} onChange={() => {}} />
      </Field>
    )
    const input = screen.getByRole('combobox', { name: 'Category' })
    expect(input).toHaveAccessibleDescription('Where the money went.')
    expect(input.parentElement).toHaveClass('h-control', 'rounded-control', 'combobox__field')
  })

  it('leaves a Combobox outside a Field with its own look', () => {
    render(<Combobox value={null} options={[]} onChange={() => {}} aria-label="Category" />)
    expect(screen.getByRole('combobox').parentElement).toHaveClass('combobox__trigger')
  })

  it('hides the label from sight, not from a screen reader', () => {
    render(
      <Field label="Split amount" hideLabel>
        <Input />
      </Field>
    )
    expect(screen.getByRole('textbox', { name: 'Split amount' })).toBeInTheDocument()
    expect(screen.getByText('Split amount')).toHaveClass('sr-only')
  })
})

describe('LockedValue', () => {
  // A reconciled row's Cleared box was a div with an aria-label of its own,
  // so the visible "Cleared" above it labelled nothing.
  it('is named by the Field and says why it is locked', () => {
    render(
      <Field label="Account" hint="Bank-fed rows stay in their account.">
        <LockedValue>Harborstone Checking</LockedValue>
      </Field>
    )
    const value = screen.getByLabelText('Account')
    expect(value).toHaveTextContent('Harborstone Checking')
    expect(value).toHaveAccessibleDescription('Bank-fed rows stay in their account.')
  })
})

describe('Tabs', () => {
  function Entry({ inactive = false, onPick = vi.fn() }) {
    const [tab, setTab] = useState<'manual' | 'receipt'>('manual')
    return (
      <Tabs
        label="Entry method"
        value={tab}
        onValueChange={(t) => {
          onPick(t)
          if (!(t === 'receipt' && inactive)) setTab(t)
        }}
        options={[
          { value: 'manual', label: 'Manual entry' },
          { value: 'receipt', label: 'From receipt', inactive },
        ]}
      />
    )
  }

  it('selects by click, with only the selected tab in the Tab order', () => {
    render(<Entry />)
    const receipt = screen.getByRole('tab', { name: 'From receipt' })
    expect(receipt).toHaveAttribute('tabindex', '-1')
    fireEvent.click(receipt)
    expect(receipt).toHaveAttribute('aria-selected', 'true')
    expect(receipt).toHaveAttribute('tabindex', '0')
  })

  it('moves focus with the arrows without opening a tab', () => {
    const onPick = vi.fn()
    render(<Entry onPick={onPick} />)
    const manual = screen.getByRole('tab', { name: 'Manual entry' })
    manual.focus()
    fireEvent.keyDown(manual, { key: 'ArrowRight' })
    expect(screen.getByRole('tab', { name: 'From receipt' })).toHaveFocus()
    expect(onPick).not.toHaveBeenCalled()
  })

  it('still reports a press on an inactive tab, so its owner can say why', () => {
    const onPick = vi.fn()
    render(<Entry inactive onPick={onPick} />)
    const receipt = screen.getByRole('tab', { name: 'From receipt' })
    expect(receipt).toHaveAttribute('aria-disabled', 'true')
    fireEvent.click(receipt)
    expect(onPick).toHaveBeenCalledWith('receipt')
    expect(receipt).toHaveAttribute('aria-selected', 'false')
  })
})

// PanelTabs made an id nothing referenced, gave its tabs no id or
// aria-controls, and named its panel by the group's label ("Item settings")
// instead of by the tab that was showing it.
describe('PanelTabs', () => {
  function Settings() {
    const [tab, setTab] = useState<'envelope' | 'notes'>('envelope')
    return (
      <PanelTabs
        label="Item settings"
        value={tab}
        onValueChange={setTab}
        tabs={[
          { value: 'envelope', label: 'Envelope', content: <p>Hobbies</p> },
          { value: 'notes', label: 'Notes', content: <p>Flick locks</p> },
        ]}
      />
    )
  }

  it('the selected tab controls the panel, and the panel is named by that tab', () => {
    render(<Settings />)
    const envelope = screen.getByRole('tab', { name: 'Envelope' })
    const notes = screen.getByRole('tab', { name: 'Notes' })
    const panel = screen.getByRole('tabpanel', { name: 'Envelope' })
    expect(envelope.id).not.toBe('')
    expect(notes.id).not.toBe('')
    expect(envelope.id).not.toBe(notes.id)
    expect(envelope).toHaveAttribute('aria-controls', panel.id)
    expect(notes).not.toHaveAttribute('aria-controls')
    expect(panel).toHaveAttribute('aria-labelledby', envelope.id)
    expect(panel).not.toHaveAttribute('aria-label')

    fireEvent.click(notes)
    const shown = screen.getByRole('tabpanel', { name: 'Notes' })
    expect(shown).toHaveTextContent('Flick locks')
    expect(notes).toHaveAttribute('aria-controls', shown.id)
    expect(shown).toHaveAttribute('aria-labelledby', notes.id)
  })

  it('a plain row of tabs, with no panel to point at, claims none', () => {
    render(
      <Tabs
        label="Entry method"
        value="manual"
        onValueChange={vi.fn()}
        options={[{ value: 'manual', label: 'Manual entry' }]}
      />
    )
    const tab = screen.getByRole('tab', { name: 'Manual entry' })
    expect(tab).not.toHaveAttribute('aria-controls')
    expect(tab).not.toHaveAttribute('id')
  })
})

describe('SearchInput', () => {
  it('offers a clear button only while there is text', () => {
    const onClear = vi.fn()
    const { rerender } = render(
      <SearchInput
        aria-label="Search transactions"
        value=""
        onClear={onClear}
        onChange={() => {}}
      />
    )
    expect(screen.queryByRole('button', { name: 'Clear search' })).not.toBeInTheDocument()
    rerender(
      <SearchInput
        aria-label="Search transactions"
        value="rent"
        onClear={onClear}
        onChange={() => {}}
      />
    )
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(onClear).toHaveBeenCalledOnce()
    expect(screen.getByRole('searchbox', { name: 'Search transactions' })).toHaveClass('h-control')
  })
})

describe('Button on an accent bar', () => {
  // fsb__btn and reconcile-bar__btn were byte-identical copies in two
  // stylesheets; the selection bar and the reconcile bar now share one.
  it('is a variant, readable by tests', () => {
    render(
      <>
        <Button variant="bar">Archive</Button>
        <Button variant="barPrimary">Finish reconciling</Button>
      </>
    )
    expect(screen.getByRole('button', { name: 'Archive' })).toHaveAttribute('data-variant', 'bar')
    expect(screen.getByRole('button', { name: 'Finish reconciling' })).toHaveAttribute(
      'data-variant',
      'barPrimary'
    )
  })

  it('fills a pressed toggle with the accent, as every "on" is', () => {
    render(<IconButton label="Show split lines" icon={<span />} aria-pressed />)
    expect(screen.getByRole('button', { name: 'Show split lines' })).toHaveClass(
      'aria-pressed:bg-accent',
      'aria-pressed:text-fg-inverse'
    )
  })
})

describe('SelectChip', () => {
  it('disabled, the select ignores input and the title says why', () => {
    render(
      <SelectChip
        value=""
        onChange={() => {}}
        groups={[{ label: '', options: [{ value: 'v1', label: 'Household' }] }]}
        placeholder="View"
        emptyLabel="Default groups"
        title="This report doesn't roll up by groups"
        ariaLabel="View"
        disabled
      />
    )
    const select = screen.getByRole('combobox', { name: 'View' })
    expect(select).toBeDisabled()
    expect(select).toHaveAttribute('title', "This report doesn't roll up by groups")
  })
})

describe('colour: pressable things in the accent, "on" filled', () => {
  it('a remove button is grey until hovered, then red', () => {
    render(<IconButton variant="remove" label="Remove Car Loan" icon={<span />} />)
    const b = screen.getByRole('button', { name: 'Remove Car Loan' })
    expect(b).toHaveClass('text-fg-muted', 'hover:not-disabled:text-negative')
    expect(b).not.toHaveClass('text-accent')
  })

  it('a plain chip is accent at rest and filled when on', () => {
    const { rerender } = render(<ToggleChip pressed={false}>Housing</ToggleChip>)
    const chip = screen.getByRole('button', { name: 'Housing' })
    expect(chip).toHaveClass('text-accent', 'border-accent/40')
    rerender(<ToggleChip pressed>Housing</ToggleChip>)
    expect(chip).toHaveClass('bg-accent', 'text-fg-inverse')
  })

  // The first colour-pass mock painted every pressed chip in the accent, and
  // Overspent lost its red: a toned chip says what it is about in its tone.
  it('a toned chip keeps its tone, on or off', () => {
    const { rerender } = render(
      <ToggleChip pressed={false} tone="negative">
        Overspent 8
      </ToggleChip>
    )
    const chip = screen.getByRole('button', { name: 'Overspent 8' })
    expect(chip).toHaveClass('text-negative')
    expect(chip).not.toHaveClass('text-accent')
    rerender(
      <ToggleChip pressed tone="negative">
        Overspent 8
      </ToggleChip>
    )
    expect(chip).toHaveClass('text-negative', 'bg-negative/12')
    expect(chip).not.toHaveClass('bg-accent')
  })

  // The budget header's two overspent pills were hand-made (999px corners,
  // their own padding) beside chips drawn by the shared face.
  it('an action chip is a figure on the chip face, never pressed', () => {
    render(
      <>
        <ActionChip tone="negative">-$120.00 overspent</ActionChip>
        <ActionChip>-$50.00 overspent last month</ActionChip>
      </>
    )
    const now = screen.getByRole('button', { name: '-$120.00 overspent' })
    expect(now).toHaveClass('rounded-control', 'h-control-sm', 'text-negative', 'bg-negative/12')
    expect(now).not.toHaveAttribute('aria-pressed')
    const last = screen.getByRole('button', { name: '-$50.00 overspent last month' })
    // Settled, so calm: grey, not an alarm and not an invitation.
    expect(last).toHaveClass('text-fg-secondary', 'border-edge-strong')
    expect(last).not.toHaveClass('text-accent', 'text-negative')
  })

  // The phone account header's notice pill was a fourth hand-made pill.
  it('an action chip says its tone, on that tone’s wash', () => {
    render(
      <>
        <ActionChip tone="warning">2</ActionChip>
        <ActionChip tone="info">1</ActionChip>
      </>
    )
    const [warning, info] = screen.getAllByRole('button')
    expect(warning).toHaveAttribute('data-tone', 'warning')
    expect(warning).toHaveClass('text-warning', 'bg-warning/12')
    expect(info).toHaveAttribute('data-tone', 'info')
    expect(info).toHaveClass('text-info', 'bg-info/12')
  })

  // TagChip, the search chips and the report picker drew this ✕ three ways;
  // the tag chip's was a 12px target with no reach on a phone.
  it('a chip’s ✕ is named, in the chip’s colour, and reaches the tap floor', () => {
    const onClick = vi.fn()
    render(<ChipRemove label="Remove Groceries" onClick={onClick} />)
    const x = screen.getByRole('button', { name: 'Remove Groceries' })
    expect(x).toHaveAttribute('type', 'button')
    expect(x).toHaveClass('text-current', 'phone:after:-inset-[14px]')
    fireEvent.click(x)
    expect(onClick).toHaveBeenCalledOnce()
  })

  it('a date chip sets the day picked, and ignores a cleared picker', () => {
    const onChange = vi.fn()
    const { rerender } = render(
      <DateChip value="2026-09-29" onChange={onChange} pressed={false} aria-label="Date">
        Other
      </DateChip>
    )
    const input = screen.getByLabelText('Date')
    fireEvent.change(input, { target: { value: '2026-09-21' } })
    expect(onChange).toHaveBeenCalledWith('2026-09-21')
    // iOS's picker has a Clear; an empty day is not a day.
    onChange.mockClear()
    fireEvent.change(input, { target: { value: '' } })
    expect(onChange).not.toHaveBeenCalled()
    const face = input.closest('[data-slot="date-chip"]')
    expect(face).not.toHaveAttribute('data-pressed')
    expect(face).toHaveClass('text-accent')
    rerender(
      <DateChip value="2026-09-21" onChange={onChange} pressed aria-label="Date">
        21 Sep
      </DateChip>
    )
    expect(face).toHaveAttribute('data-pressed')
    expect(face).toHaveClass('bg-accent', 'text-fg-inverse')
  })
})

describe('Fab and the media look', () => {
  it('the floating + is a round primary, named by its label', () => {
    render(<Fab label="Add transaction" icon={<svg />} />)
    const fab = screen.getByRole('button', { name: 'Add transaction' })
    expect(fab).toHaveAttribute('data-variant', 'primary')
    expect(fab).toHaveAttribute('type', 'button')
    expect(fab).toHaveClass('bg-accent', 'rounded-full', 'size-[48px]')
  })

  // On a photo the theme is not the ground: a dark scrim and white, in every
  // theme, or a light theme's dark icon vanishes on a dark receipt.
  it('a button on a photo keeps its scrim in every theme', () => {
    render(<IconButton variant="media" label="Rotate" icon={<svg />} noTooltip />)
    const b = screen.getByRole('button', { name: 'Rotate' })
    expect(b).toHaveClass('bg-[rgba(0,0,0,0.55)]', 'text-[var(--overlay-text)]')
    expect(b).not.toHaveClass('text-accent')
  })
})

describe('Input look', () => {
  it('a bare input draws no box of its own, for a row that is the field', () => {
    render(
      <>
        <Input aria-label="Memo" look="bare" />
        <Input aria-label="Payee" />
      </>
    )
    const bare = screen.getByRole('textbox', { name: 'Memo' })
    expect(bare).toHaveClass('border-0', 'bg-transparent')
    expect(bare).not.toHaveClass('border-input-border', 'bg-input', 'h-control')
    expect(screen.getByRole('textbox', { name: 'Payee' })).toHaveClass('border-input-border')
  })

  it('the headline size is taller and sized through --control-font-size, not text-*', () => {
    render(<Input aria-label="Item" size="lg" />)
    const item = screen.getByRole('textbox', { name: 'Item' })
    expect(item).toHaveClass('h-tap', 'font-semibold', '[--control-font-size:var(--font-size-md)]')
    expect(item).not.toHaveClass('h-control')
    expect(item.className).not.toMatch(/\btext-(sm|base|md|lg)\b/)
  })
})

describe('QuantityInput', () => {
  function Counted({ max = 3 }: { max?: number }) {
    const [n, setN] = useState(1)
    return <QuantityInput value={n} onChange={setN} max={max} label="How many" />
  }

  it('steps, and stops at both ends', () => {
    render(<Counted />)
    const box = screen.getByLabelText('How many')
    expect(screen.getByRole('button', { name: 'One fewer' })).toBeDisabled()
    fireEvent.click(screen.getByRole('button', { name: 'One more' }))
    fireEvent.click(screen.getByRole('button', { name: 'One more' }))
    expect(box).toHaveValue('3')
    expect(screen.getByRole('button', { name: 'One more' })).toBeDisabled()
  })

  it('a typed number settles into range when the box is left; nonsense goes back', () => {
    render(<Counted />)
    const box = screen.getByLabelText('How many')
    fireEvent.change(box, { target: { value: '12' } })
    fireEvent.blur(box)
    expect(box).toHaveValue('3')
    fireEvent.change(box, { target: { value: 'lots' } })
    fireEvent.blur(box)
    expect(box).toHaveValue('3')
    fireEvent.change(box, { target: { value: '0' } })
    fireEvent.blur(box)
    expect(box).toHaveValue('1')
  })
})

describe('PanelTabs', () => {
  const tabs = [
    { value: 'a' as const, label: 'Short', content: <p>One line</p> },
    { value: 'b' as const, label: 'Tall', content: <button type="button">Deep</button> },
  ]

  it('draws every panel, the hidden ones inert and out of the accessibility tree', () => {
    render(<PanelTabs label="Settings" value="a" onValueChange={vi.fn()} tabs={tabs} />)
    expect(screen.getByRole('tabpanel')).toHaveTextContent('One line')
    const hidden = screen.getByText('Deep').closest('[inert]')
    expect(hidden).toHaveAttribute('aria-hidden', 'true')
    expect(screen.queryByRole('button', { name: 'Deep' })).not.toBeInTheDocument()
  })

  it('with one tab draws no strip', () => {
    render(<PanelTabs label="Settings" value="a" onValueChange={vi.fn()} tabs={[tabs[0]]} />)
    expect(screen.queryByRole('tablist')).not.toBeInTheDocument()
    expect(screen.getByText('One line')).toBeInTheDocument()
  })
})

describe('MediaSlot tint', () => {
  it('without a picture, one seed always gets one tint', () => {
    const { container, rerender } = render(<MediaSlot size="thumb" tintSeed="tent" />)
    const first = container.querySelector('[data-slot="media"]')!.getAttribute('data-tint')
    expect(first).not.toBeNull()
    rerender(<MediaSlot size="thumb" tintSeed="tent" />)
    expect(container.querySelector('[data-slot="media"]')!.getAttribute('data-tint')).toBe(first)
  })

  it('a picture is never tinted, and no seed is the plain well', () => {
    const { container, rerender } = render(
      <MediaSlot size="thumb" src="/p.webp" alt="Tent" tintSeed="tent" />
    )
    expect(container.querySelector('[data-tint]')).toBeNull()
    rerender(<MediaSlot size="thumb" />)
    expect(container.querySelector('[data-tint]')).toBeNull()
  })
})
