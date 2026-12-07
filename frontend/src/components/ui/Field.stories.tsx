import type { Meta, StoryObj } from '@storybook/react-vite'
import { Field } from './Field'
import { Input, LockedValue, Select, Textarea } from './Input'
import { QuantityInput } from './QuantityInput'
import { SearchInput } from './SearchInput'
import { useState } from 'react'
import { Button } from './Button'

const meta: Meta<typeof Field> = { title: 'Primitives/Field', component: Field }
export default meta
type Story = StoryObj<typeof Field>

export const Stacked: Story = {
  render: () => (
    <div className="flex max-w-[420px] flex-col gap-md">
      <Field label="Payee" hint="As it should read in the register.">
        <Input placeholder="Harborstone Market" />
      </Field>
      <Field label="Amount" error="Enter an amount, like 12.50">
        <Input defaultValue="12..5" inputMode="decimal" />
      </Field>
      <Field label="Account">
        <Select defaultValue="checking">
          <option value="checking">Cascade Point Checking</option>
          <option value="visa">Sapphire Visa</option>
        </Select>
      </Field>
      <Field label="Memo">
        <Textarea placeholder="Optional" />
      </Field>
      <div className="flex justify-end gap-sm">
        <Button>Cancel</Button>
        <Button variant="primary">Save</Button>
      </div>
    </div>
  ),
}

/** The one field a form is about (a wishlist item's name): `size="lg"`,
 *  larger and semibold, above the ordinary fields it heads. */
export const Headline: Story = {
  render: () => (
    <div className="flex max-w-[420px] flex-col gap-md">
      <Field label="Item">
        <Input size="lg" defaultValue="Ultralight tent, 2-person" />
      </Field>
      <div className="grid grid-cols-2 gap-sm">
        <Field label="Vendor">
          <Input defaultValue="Trailhead Outfitters" />
        </Field>
        <Field label="Price">
          <Input defaultValue="389.00" inputMode="decimal" />
        </Field>
      </div>
    </div>
  ),
}

/** A settings row: label left, short control right. Stacks on a phone. */
export const Inline: Story = {
  render: () => (
    <div className="flex max-w-[640px] flex-col gap-md">
      <Field inline label="Week starts on" hint="Used by weekly targets and reports.">
        <Select defaultValue="mon" className="desktop:w-[180px]">
          <option value="sun">Sunday</option>
          <option value="mon">Monday</option>
        </Select>
      </Field>
    </div>
  ),
}

/** Same height as a Button of the same size, so a toolbar lines up. */
export const Toolbar: Story = {
  render: () => (
    <div className="flex flex-wrap items-center gap-sm">
      <Input size="sm" placeholder="Search payees" className="w-[220px]" aria-label="Search" />
      <Select size="sm" aria-label="Sort" className="w-[140px]">
        <option>Name</option>
        <option>Last used</option>
      </Select>
      <Button size="sm">Merge</Button>
    </div>
  ),
}

function Search() {
  const [q, setQ] = useState('category:"Dining Out"')
  return (
    <SearchInput
      aria-label="Search transactions"
      placeholder="Search transactions…"
      value={q}
      onChange={(e) => setQ(e.target.value)}
      onClear={() => setQ('')}
    />
  )
}

export const Search_and_locked: Story = {
  render: () => (
    <div className="flex max-w-[420px] flex-col gap-md">
      <Search />
      <Field label="Account" hint="Your bank feed decides which account this one lives in.">
        <LockedValue>Harborstone Checking</LockedValue>
      </Field>
    </div>
  ),
}

export const Quantity: Story = {
  render: function Render() {
    const [n, setN] = useState(2)
    return (
      <Field label="How many" hint="Stops at one and at the most wanted.">
        <QuantityInput value={n} onChange={setN} max={3} label="How many" />
      </Field>
    )
  },
}
