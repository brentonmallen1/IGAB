import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'
import { rulesWithContext, stripComments } from '../../../test-utils/cssRules'

/**
 * The backups table keeps its action cells as table cells.
 *
 * `.bkp-table__action` was `display: flex` on the <td>. That took the cell out
 * of the row: on a row made tall by a wrapped file name, the cell stayed short,
 * its rule sat out of line with its neighbours', and its buttons hung at the
 * top. Measured in headless Chrome; jsdom has no layout, so this pins the rules.
 */
const rules = rulesWithContext(
  stripComments(readFileSync(resolve(__dirname, 'BackupsPanel.css'), 'utf8'))
)
const bodyOf = (part: string) => rules.filter((r) => r.selector.includes(part)).map((r) => r.body)

describe('the backups table', () => {
  it('never turns an action cell into a flex box', () => {
    const action = bodyOf('bkp-table__action')
    expect(action.length).toBeGreaterThan(0)
    for (const body of action) expect(body).not.toMatch(/display\s*:/)
  })

  it('centres every cell on a tall row', () => {
    const td = rules.find((r) => r.selector.trim() === '.bkp-table td')?.body ?? ''
    expect(td).toMatch(/vertical-align:\s*middle/)
  })

  it('wraps a file name at its parts, not mid-word', () => {
    const name = bodyOf('td.bkp-table__name').join('\n')
    expect(name).not.toMatch(/overflow-wrap:\s*anywhere/)
  })
})
