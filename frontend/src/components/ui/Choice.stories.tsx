import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { Checkbox, SegmentedControl, Switch } from './Choice'
import { Field } from './Field'

const meta: Meta = { title: 'Primitives/Choice' }
export default meta
type Story = StoryObj

export const Checkboxes: Story = {
  render: () => (
    <div className="flex flex-col gap-sm">
      {['Groceries', 'Dining out', 'Fuel'].map((name, i) => (
        <label key={name} className="flex cursor-pointer items-center gap-sm text-sm text-fg">
          <Checkbox defaultChecked={i === 0} /> {name}
        </label>
      ))}
      <label className="flex items-center gap-sm text-sm text-fg">
        <Checkbox checked="indeterminate" /> Some of them
      </label>
    </div>
  ),
}

export const Switches: Story = {
  render: () => (
    <div className="flex max-w-[560px] flex-col gap-md">
      <Field inline label="Sync enabled" hint="Last synced: today, 7:02">
        <Switch defaultChecked />
      </Field>
      <Field inline label="Hide amounts">
        <Switch />
      </Field>
      <Field inline label="Unavailable">
        <Switch disabled />
      </Field>
    </div>
  ),
}

function Period() {
  const [value, setValue] = useState<'3m' | '6m' | '12m' | 'all'>('6m')
  return (
    <div className="flex flex-col gap-md">
      <SegmentedControl
        label="Period"
        value={value}
        onValueChange={setValue}
        options={[
          { value: '3m', label: '3 months' },
          { value: '6m', label: '6 months' },
          { value: '12m', label: '12 months' },
          { value: 'all', label: 'All' },
        ]}
      />
      <SegmentedControl
        label="View"
        size="sm"
        value="list"
        onValueChange={() => {}}
        options={[
          { value: 'list', label: 'List' },
          { value: 'board', label: 'Board' },
        ]}
      />
    </div>
  )
}

export const Segmented: Story = { render: () => <Period /> }
