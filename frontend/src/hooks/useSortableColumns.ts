import { useCallback, useState, type KeyboardEvent } from 'react'

export type AriaSort = 'ascending' | 'descending' | undefined

/**
 * Click-to-sort column headers: which column, which way, and the props that
 * make a header operable by keyboard and legible to a screen reader.
 *
 * One implementation. The Liabilities report had this with `aria-sort`,
 * tabIndex and Enter/Space; the Payees page had a second, weaker one — a
 * `<span onClick>` a keyboard could not reach and a screen reader could not
 * tell was sorted.
 *
 * `firstDescending` is the direction a column starts in when it is first
 * picked: largest-first for a table of balances, smallest-first where the
 * interesting rows are the zeroes.
 */
export function useSortableColumns<K extends string>(
  initialKey: K,
  { firstDescending }: { firstDescending: boolean }
) {
  const [sortKey, setSortKey] = useState<K>(initialKey)
  const [sortDesc, setSortDesc] = useState(firstDescending)

  const toggleSort = useCallback(
    (key: K) => {
      if (sortKey === key) setSortDesc((d) => !d)
      else {
        setSortKey(key)
        setSortDesc(firstDescending)
      }
    },
    [sortKey, firstDescending]
  )

  const sortableProps = useCallback(
    (key: K) => ({
      tabIndex: 0,
      'aria-sort': (sortKey === key
        ? sortDesc
          ? 'descending'
          : 'ascending'
        : undefined) as AriaSort,
      onClick: () => toggleSort(key),
      onKeyDown: (e: KeyboardEvent) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          toggleSort(key)
        }
      },
    }),
    [sortKey, sortDesc, toggleSort]
  )

  return { sortKey, sortDesc, toggleSort, sortableProps }
}
