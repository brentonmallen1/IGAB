import { aiActivityTabPath } from '../../pages/AIActivityPage/aiActivityTabs'

/** Where what the assistant keeps is listed, read and forgotten. */
export const MEMORY_PAGE = aiActivityTabPath('memory')

/** "3 things kept", or "Nothing kept yet"; null until the list is in. */
export function keptLine(count: number | undefined): string | null {
  if (count === undefined) return null
  if (count === 0) return 'Nothing kept yet'
  return count === 1 ? '1 thing kept' : `${count} things kept`
}
