import { BookmarkCheck } from 'lucide-react'
import { useForgetMemory, type ChatMemory } from '../../../api/aiChat'
import { useFormatters } from '../../../hooks/useFormatters'
import { memoryLine } from './memoryWording'
import './MemoryNote.css'

/**
 * Something the assistant just kept, said on the answer that kept it.
 *
 * Keeping is a write nobody pressed a button for, so it is never silent: the
 * line is here the moment it happens, with the way to undo it beside it.
 */
export function MemoryNote({ budgetId, memory }: { budgetId: string; memory: ChatMemory }) {
  const { formatMoney } = useFormatters()
  const forget = useForgetMemory(budgetId)

  if (forget.isSuccess) {
    return <p className="chat-memory chat-memory--gone">Forgotten.</p>
  }
  return (
    <p className="chat-memory">
      <BookmarkCheck size={12} aria-hidden className="chat-memory__icon" />
      <span className="chat-memory__text">
        <span className="chat-memory__label">Remembered</span> {memoryLine(memory, formatMoney)}
        {memory.note && <span className="chat-memory__why"> — “{memory.note}”</span>}
      </span>
      <button
        type="button"
        className="chat-memory__forget"
        onClick={() => forget.mutate(memory.id)}
        disabled={forget.isPending}
      >
        {forget.isPending ? 'Forgetting…' : 'Forget'}
      </button>
    </p>
  )
}
