import { useState } from 'react'
import { Trash2 } from 'lucide-react'
import { useForgetAllMemories, useForgetMemory, useMemories } from '../../../api/aiChat'
import { useCurrentUser } from '../../../api/auth'
import { useFormatters } from '../../../hooks/useFormatters'
import { confirmAsync } from '../../../stores/confirmStore'
import { someoneElse } from '../../../components/ai/chat/chatPeople'
import { memoryKind, memoryLine } from '../../../components/ai/chat/memoryWording'

/**
 * Everything the assistant keeps between conversations, to read and to
 * delete.
 *
 * It is the household's memory, so this lists all of it whoever it came
 * from, and anyone can make it forget. Nothing here can be edited: a memory
 * is something a person said, and the way to change it is to say it again.
 */
export function MemoryTab({ budgetId }: { budgetId: string }) {
  const [search, setSearch] = useState('')
  const { data, isLoading } = useMemories(budgetId, search.trim())
  const forget = useForgetMemory(budgetId)
  const forgetEverything = useForgetAllMemories(budgetId)
  const meId = useCurrentUser().data?.id
  const { formatMoney, formatDate } = useFormatters()

  if (isLoading && !data) return <div className="ai-activity__empty">Loading…</div>
  const memories = data?.memories ?? []

  async function forgetAll() {
    const ok = await confirmAsync({
      title: 'Forget everything?',
      message:
        'The assistant will lose everything it has kept for this budget. Your chats are not affected. This cannot be undone.',
      confirmLabel: 'Forget everything',
      destructive: true,
    })
    if (ok) forgetEverything.mutate()
  }

  return (
    <div className="ai-activity__list scroll-fill">
      {data && !data.enabled && (
        <p className="ai-memory__off" role="note">
          Memory is switched off in System → AI, so the assistant is not keeping anything new or
          using what is below. It is still here to review or delete.
        </p>
      )}

      <div className="ai-memory__bar">
        <input
          type="search"
          className="ai-memory__search"
          placeholder="Search what it remembers"
          aria-label="Search what the assistant remembers"
          value={search}
          onChange={(e) => setSearch(e.target.value)}
        />
        {memories.length > 0 && !search.trim() && (
          <button
            type="button"
            className="ai-memory__forget-all"
            onClick={() => void forgetAll()}
            disabled={forgetEverything.isPending}
          >
            Forget everything
          </button>
        )}
      </div>

      {memories.length === 0 ? (
        <div className="ai-activity__empty">
          {search.trim()
            ? `Nothing it remembers matches “${search.trim()}”.`
            : 'Nothing kept yet. When you tell the assistant about a plan, or what you decided about something you were thinking of buying, it keeps a note of it here.'}
        </div>
      ) : (
        <ul className="ai-memory__list">
          {memories.map((memory) => {
            const from = someoneElse(memory, meId)
            return (
              <li key={memory.id} className="ai-memory__row">
                <div className="ai-memory__what">
                  <span className="ai-memory__kind">{memoryKind(memory)}</span>
                  <span className="ai-memory__line">{memoryLine(memory, formatMoney)}</span>
                  {memory.note && <span className="ai-memory__note">“{memory.note}”</span>}
                  {memory.url && (
                    <a
                      className="ai-memory__link"
                      href={memory.url}
                      target="_blank"
                      rel="noopener noreferrer"
                    >
                      {memory.url}
                    </a>
                  )}
                  <span className="ai-memory__meta">
                    {from ? `${from} · ` : ''}
                    {memory.updated_at ? formatDate(memory.updated_at.slice(0, 10)) : ''}
                  </span>
                </div>
                <button
                  type="button"
                  className="ai-memory__forget"
                  onClick={() => forget.mutate(memory.id)}
                  disabled={forget.isPending}
                  aria-label={`Forget ${memory.text}`}
                  title="Forget this"
                >
                  <Trash2 size={13} />
                </button>
              </li>
            )
          })}
        </ul>
      )}

      {data && memories.length >= data.limit && (
        <p className="ai-memory__limit">
          This is as much as it keeps ({data.limit}). The next thing it remembers will replace the
          one that was said longest ago.
        </p>
      )}
    </div>
  )
}
