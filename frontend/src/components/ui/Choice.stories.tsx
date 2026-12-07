import type { Meta, StoryObj } from '@storybook/react-vite'
import { useState } from 'react'
import { Checkbox, CheckboxField, RadioGroup, SegmentedControl, Switch } from './Choice'
import { Field } from './Field'
import { PanelTabs, Tabs } from './Tabs'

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

export const CheckboxFields: Story = {
  render: function Render() {
    const [a, setA] = useState(true)
    const [b, setB] = useState(false)
    return (
      <div className="flex max-w-[480px] flex-col gap-md">
        <CheckboxField label="Closed" checked={a} onCheckedChange={setA} />
        <CheckboxField
          label="Back up this budget before restoring"
          hint="A snapshot is taken first, so the restore can be undone by restoring it. The box sits on the first line however long the words run."
          checked={b}
          onCheckedChange={setB}
        />
        <CheckboxField label="Unavailable" checked={false} onCheckedChange={() => {}} disabled />
      </div>
    )
  },
}

export const RadioGroups: Story = {
  render: function Render() {
    const [v, setV] = useState<'all' | 'structure'>('all')
    return (
      <RadioGroup
        className="max-w-[480px]"
        label="What to copy"
        value={v}
        onValueChange={setV}
        options={[
          {
            value: 'all',
            label: 'Everything',
            hint: 'Transactions, assignments, schedules and history.',
          },
          {
            value: 'structure',
            label: 'Structure only',
            hint: 'Accounts, categories, targets and payees, with the register emptied.',
          },
        ]}
      />
    )
  },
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

function Entry() {
  const [tab, setTab] = useState<'manual' | 'describe' | 'receipt'>('manual')
  return (
    <div className="max-w-[520px]">
      <Tabs
        label="Entry method"
        fill
        value={tab}
        onValueChange={setTab}
        options={[
          { value: 'manual', label: 'Manual entry' },
          { value: 'describe', label: 'Describe it' },
          { value: 'receipt', label: 'From receipt', inactive: true },
        ]}
      />
    </div>
  )
}

export const TabRow: Story = { render: () => <Entry /> }

function Panel() {
  const [tab, setTab] = useState<'envelope' | 'watch' | 'notes'>('envelope')
  return (
    <div className="max-w-[420px] rounded-md bg-sunken">
      <PanelTabs
        label="Item settings"
        value={tab}
        onValueChange={setTab}
        tabs={[
          {
            value: 'envelope',
            label: 'Envelope',
            content: <p className="m-0 text-sm text-fg">Available this month · $474.00</p>,
          },
          {
            value: 'watch',
            label: 'Price watch',
            content: <p className="m-0 text-sm text-fg">Checked weekly</p>,
          },
          {
            value: 'notes',
            label: 'Notes',
            content: <p className="m-0 text-sm text-fg">Flick locks, not twist locks</p>,
          },
        ]}
      />
    </div>
  )
}

export const TabbedPanel: Story = { render: () => <Panel /> }
