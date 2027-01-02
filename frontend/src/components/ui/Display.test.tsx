import { fireEvent, render, screen } from '@testing-library/react'
import { describe, expect, it, vi } from 'vitest'
import {
  Badge,
  MediaSlot,
  Meter,
  Table,
  TableCell,
  TableGroupRow,
  TableHeaderCell,
  TableRow,
} from '.'

/** What the display primitives promise beyond their look. */

describe('Meter', () => {
  it('is a named progress bar that reads its value in words', () => {
    render(<Meter value={0.6} label="Cool-off" valueText="12 days left" />)
    const bar = screen.getByRole('progressbar', { name: 'Cool-off' })
    expect(bar).toHaveAttribute('value', '60')
    expect(bar).toHaveAttribute('max', '100')
    expect(bar).toHaveAttribute('aria-valuetext', '12 days left')
  })

  it.each([
    [-0.5, '0'],
    [1.7, '100'],
    [Number.NaN, '0'],
  ])('clamps %s to %s rather than overflowing', (value, shown) => {
    render(<Meter value={value} label="Cool-off" />)
    expect(screen.getByRole('progressbar')).toHaveAttribute('value', shown)
  })
})

describe('MediaSlot', () => {
  it('without a picture is a quiet placeholder that says nothing', () => {
    const { container } = render(<MediaSlot size="card" />)
    expect(screen.queryByRole('img')).not.toBeInTheDocument()
    expect(container.querySelector('svg')).toHaveAttribute('aria-hidden', 'true')
  })

  it('with a picture shows it, named, and sends no referrer to wherever it is from', () => {
    render(<MediaSlot size="thumb" src="data:image/png;base64,AA==" alt="Ultralight tent" />)
    const img = screen.getByRole('img', { name: 'Ultralight tent' })
    expect(img).toHaveAttribute('referrerpolicy', 'no-referrer')
  })

  it('pins a badge to the picture’s corner, on its own solid ground', () => {
    render(
      <MediaSlot
        size="card"
        src="data:image/png;base64,AA=="
        alt="Ultralight tent"
        badge={
          <Badge tone="accent" solid>
            Priority
          </Badge>
        }
      />
    )
    const badge = screen.getByText('Priority').parentElement!
    // Filled, never the 12% wash a light photo swallowed.
    expect(badge).toHaveClass('bg-accent', 'text-fg-inverse')
    expect(badge).not.toHaveClass('bg-accent/12')
    expect(badge.parentElement).toHaveClass('absolute', 'top-sm')
  })

  it('the dialog picture is a square of its own size', () => {
    const { container } = render(<MediaSlot size="picture" />)
    expect(container.firstElementChild).toHaveClass('size-[128px]', 'rounded-md')
  })
})

describe('Table', () => {
  function rows(marked: boolean) {
    return render(
      <Table
        label="Wanted"
        head={
          <>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell align="end">Price</TableHeaderCell>
          </>
        }
      >
        <TableRow marked={marked}>
          <TableCell>Monitor arm</TableCell>
          <TableCell align="end">$129.00</TableCell>
        </TableRow>
      </Table>
    )
  }

  it('is a named table with column headers', () => {
    rows(false)
    const table = screen.getByRole('table', { name: 'Wanted' })
    expect(table).toBeInTheDocument()
    expect(screen.getAllByRole('columnheader').map((h) => h.textContent)).toEqual(['Item', 'Price'])
    expect(screen.getByRole('columnheader', { name: 'Price' })).toHaveClass('text-end')
  })

  it('draws the accent edge on a marked row only', () => {
    rows(true)
    const row = screen.getByRole('row', { name: /Monitor arm/ })
    expect(row).toHaveAttribute('data-marked', 'true')
    expect(row.className).toContain('edge-mark')
  })

  it('points a sorted column the way it reads, and only that one', () => {
    const sort = vi.fn()
    render(
      <Table
        label="t"
        head={
          <>
            <TableHeaderCell aria-sort="descending" onClick={sort}>
              Balance
            </TableHeaderCell>
            <TableHeaderCell aria-sort="ascending">Rate</TableHeaderCell>
            <TableHeaderCell>Name</TableHeaderCell>
          </>
        }
      >
        {null}
      </Table>
    )
    const heads = screen.getAllByRole('columnheader')
    expect(heads.map((h) => h.textContent)).toEqual(['Balance ↓', 'Rate ↑', 'Name'])
    fireEvent.click(heads[0])
    expect(sort).toHaveBeenCalledOnce()
  })

  it('sets a total row apart, puts a sub-line under its cell, and reddens a loss', () => {
    render(
      <Table label="t" head={<TableHeaderCell>Name</TableHeaderCell>}>
        <TableRow total>
          <TableCell sub="Everyday">All</TableCell>
          <TableCell negative>-$5.00</TableCell>
        </TableRow>
      </Table>
    )
    expect(screen.getByRole('row', { name: /All/ })).toHaveClass('border-edge-strong')
    expect(screen.getByText('Everyday')).toHaveClass('block', 'text-xs')
    expect(screen.getByRole('cell', { name: '-$5.00' })).toHaveClass('text-negative')
  })

  it('a clipped cell keeps its whole text as a title', () => {
    render(
      <Table label="t" head={<TableHeaderCell>Why</TableHeaderCell>}>
        <TableRow>
          <TableCell clip>Trying a box on the desk for a month.</TableCell>
        </TableRow>
      </Table>
    )
    expect(screen.getByTitle('Trying a box on the desk for a month.')).toHaveClass('truncate')
  })

  it('a group heading row spans every column of the one table', () => {
    render(
      <Table
        label="Wanted"
        head={
          <>
            <TableHeaderCell>Item</TableHeaderCell>
            <TableHeaderCell align="end">Price</TableHeaderCell>
          </>
        }
      >
        <TableGroupRow colSpan={2}>Outdoors</TableGroupRow>
        <TableRow>
          <TableCell>Trekking poles</TableCell>
          <TableCell align="end">$119.00</TableCell>
        </TableRow>
      </Table>
    )
    const heading = screen.getByText('Outdoors')
    expect(heading.tagName).toBe('TH')
    expect(heading).toHaveAttribute('colspan', '2')
    expect(screen.getAllByRole('table')).toHaveLength(1)
  })
})
