import { act, fireEvent, render, screen } from '@testing-library/react'
import { beforeEach, describe, expect, it, vi } from 'vitest'

const toastError = vi.hoisted(() => vi.fn())
vi.mock('react-hot-toast', () => ({ default: { error: toastError } }))

import { TagPicker } from './TagPicker'

beforeEach(() => toastError.mockReset())

function typeNewTag(name: string) {
  fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
  fireEvent.change(screen.getByLabelText('Search or create a tag'), { target: { value: name } })
}

describe('creating a tag from the picker', () => {
  it('selects the tag it made', async () => {
    const onChange = vi.fn()
    render(
      <TagPicker
        selectedTagIds={[]}
        tags={[]}
        onChange={onChange}
        allowCreate
        onCreateTag={async (name) => ({ id: 't-new', name, color_slot: null })}
      />
    )
    typeNewTag('Camping')
    await act(async () => {
      fireEvent.mouseDown(screen.getByText('Create "Camping"'))
    })
    expect(onChange).toHaveBeenCalledWith(['t-new'])
  })

  // The register's callers never caught a refused create, and the
  // wishlist's toasted its own: one message now, said here for all of them.
  it('says why a create was refused, and keeps the typed name to fix', async () => {
    const onChange = vi.fn()
    render(
      <TagPicker
        selectedTagIds={[]}
        tags={[]}
        onChange={onChange}
        allowCreate
        onCreateTag={() =>
          Promise.reject({ response: { data: { detail: 'A tag named Camping already exists' } } })
        }
      />
    )
    typeNewTag('Camping')
    await act(async () => {
      fireEvent.mouseDown(screen.getByText('Create "Camping"'))
    })
    expect(toastError).toHaveBeenCalledWith('A tag named Camping already exists')
    expect(onChange).not.toHaveBeenCalled()
    expect(screen.getByLabelText('Search or create a tag')).toHaveValue('Camping')
  })
})

// The picker's search box is portaled to the body, outside the dialog that
// holds the picker. The dialog's focus trap pulled focus straight back, so in
// a wishlist item nothing could be typed and no tag could be made.
describe('inside a dialog', () => {
  it('lets the search box keep focus', async () => {
    const { Modal } = await import('../Modal/Modal')
    render(
      <Modal onClose={() => {}}>
        <div role="dialog">
          <TagPicker selectedTagIds={[]} tags={[]} onChange={() => {}} allowCreate />
        </div>
      </Modal>
    )
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Add tag' }))
    })
    const search = screen.getByLabelText('Search or create a tag')
    await act(async () => {
      search.focus()
      await new Promise((r) => setTimeout(r, 0))
    })
    expect(document.activeElement).toBe(search)
  })
})
