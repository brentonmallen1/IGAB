import { ESLint } from 'eslint'
import { describe, expect, it } from 'vitest'

// A block that overrides `no-restricted-syntax` replaces the whole list, so a
// block that respells it drops every rule it forgets. The viewport-exempt
// block did, and left the register outside the money rule.
const HAND_ROLLED = 'export const total = (n: number) => `$${n.toFixed(2)}`\n'

async function messagesFor(filePath: string) {
  const eslint = new ESLint({ cwd: process.cwd() })
  const [result] = await eslint.lintText(HAND_ROLLED, { filePath })
  return result.messages.filter((m) => m.ruleId === 'no-restricted-syntax')
}

describe('the money rule reaches every app file', () => {
  it.each([
    'src/components/transactions/TransactionTable/TransactionTable.tsx',
    'src/hooks/useAppViewport.ts',
    'src/components/transactions/MergePair/MergePair.tsx',
  ])('refuses hand-formatted money in %s', async (filePath) => {
    expect((await messagesFor(filePath)).length).toBeGreaterThan(0)
  })
})
