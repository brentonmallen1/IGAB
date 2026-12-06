import { useEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { ArrowDown, Send, SlidersHorizontal, Square } from 'lucide-react'
import { useIsMobile, useIsTouch } from '../../../hooks/useMediaQuery'
import { useAppStore } from '../../../stores/appStore'
import { useUIStore } from '../../../stores/uiStore'
import { useAIStatus } from '../../../api/ai'
import { useConversation, useSummariseConversation } from '../../../api/aiChat'
import { apiErrorMessage } from '../../../api/client'
import { BottomSheet } from '../../common/BottomSheet/BottomSheet'
import { useChatStream } from './useChatStream'
import { describePage } from './pageContext'
import { AnswerCard } from './AnswerCard'
import { ChatLoadError, ChatTranscript, UserMessage } from './ChatTranscript'
import { FillMeter } from './FillMeter'
import { ModelPicker } from './ModelPicker'
import { chatFill } from './chatFill'
import { effectiveModel, modelToSend } from './chatModel'
import { AUTO_SUMMARY_NOTE, standingNote } from './standingNote'
import { isAtBottom } from './stickToBottom'
import { answersBefore, answersButLast } from './chatFold'
import { askedBefore, isRecallKey, recall, type RecallAt } from './composerRecall'
import { useCurrentUser } from '../../../api/auth'
import type { ChatTab } from './chatTabs'
import { Button, IconButton } from '../../ui'

const EXAMPLES = [
  'Why is Groceries overspent this month?',
  'Where did most of my money go in August?',
  'Who did I pay the most this year?',
  'Am I on track compared to what I budgeted?',
]

/**
 * One conversation: its history, the answer in flight, and the composer.
 *
 * Every open tab mounts one of these and the inactive ones are hidden, not
 * unmounted — the stream driving an answer lives in this component's hook,
 * and unmounting it would silently drop a reply that was still arriving
 * while you read another tab.
 */
export function ChatThread({
  budgetId,
  tab,
  active,
}: {
  budgetId: string | null
  tab: ChatTab
  active: boolean
}) {
  const assignConversation = useUIStore((s) => s.assignChatConversation)
  const labelTab = useUIStore((s) => s.labelChatTab)
  const setTabModel = useUIStore((s) => s.setChatTabModel)
  const setAnswering = useUIStore((s) => s.setChatTabAnswering)
  const collapseAnswers = useUIStore((s) => s.collapseAnswers)
  const moveAnswerCollapsed = useUIStore((s) => s.moveAnswerCollapsed)
  const newTab = useUIStore((s) => s.newChatTab)
  const summarise = useSummariseConversation(budgetId)
  const selectedMonth = useAppStore((s) => s.selectedMonth)
  const { pathname } = useLocation()
  const isTouch = useIsTouch()
  const isMobile = useIsMobile()
  const { data: status } = useAIStatus()

  const [draft, setDraft] = useState('')
  // Which past question the up arrow put in the composer, if any.
  const [recallAt, setRecallAt] = useState<RecallAt>(null)
  const meId = useCurrentUser().data?.id
  const [optionsOpen, setOptionsOpen] = useState(false)
  const { turn, send, cancel } = useChatStream(budgetId)
  const {
    data: conversation,
    error: loadError,
    refetch: reload,
  } = useConversation(budgetId, tab.conversationId)
  const composer = useRef<HTMLTextAreaElement>(null)
  const scroller = useRef<HTMLDivElement>(null)
  const bottom = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const foldedChats = useUIStore((s) => s.foldedChats)
  const markChatFolded = useUIStore((s) => s.markChatFolded)
  // Read by the size observer, which outlives a render; kept in step by an
  // effect rather than written during render.
  const arriving = useRef(false)
  useEffect(() => {
    arriving.current = turn.streaming
  }, [turn.streaming])
  // Whether to keep following new content. Set on scroll, read on update — a
  // ref rather than state so tracking the scroll position does not re-render
  // the thread on every wheel event.
  const following = useRef(true)

  const pageContext = useMemo(
    () => describePage({ pathname, selectedMonth }),
    [pathname, selectedMonth]
  )

  // Also runs on becoming the visible tab: scrollIntoView is a no-op while
  // the thread is hidden, so an answer that finished in the background would
  // otherwise land with its end below the fold.
  useEffect(() => {
    if (active && following.current) bottom.current?.scrollIntoView({ block: 'end' })
  }, [active, turn.answer, turn.tools.length, conversation?.messages.length])

  // Content grows after the effect above has run: an answer's markdown
  // settling, earlier answers folding as a new one starts. Following the
  // size keeps the newest message in view, but only while an answer is
  // arriving: opening an earlier card at rest must not throw it out of view.
  useEffect(() => {
    const el = scroller.current
    const inner = content.current
    if (!active || !el || !inner || typeof ResizeObserver === 'undefined') return
    const watch = new ResizeObserver(() => {
      if (following.current && arriving.current) el.scrollTop = el.scrollHeight
    })
    watch.observe(inner)
    return () => watch.disconnect()
  }, [active])

  // Opening a stored chat folds all but its last answer, so it opens on the
  // latest exchange rather than a wall of earlier ones. Once per chat, kept
  // in the store: a refetch, or closing and reopening the panel, leaves what
  // the person opened open.
  useEffect(() => {
    if (!conversation || foldedChats.has(conversation.id)) return
    markChatFolded(conversation.id)
    collapseAnswers(answersButLast(conversation.messages))
  }, [conversation, foldedChats, markChatFolded, collapseAnswers])

  // Landing the caret where you type — but only with a pointer. On touch
  // this would raise the keyboard over a sheet the user has not read yet,
  // and it would race BottomSheet's own initialFocus.
  useEffect(() => {
    if (active && !isTouch) composer.current?.focus()
  }, [active, isTouch])

  // A fresh chat learns its conversation id from the server's first event;
  // the tab follows it so the persisted history can load into this thread.
  useEffect(() => {
    if (turn.conversationId && turn.conversationId !== tab.conversationId) {
      assignConversation(tab.key, turn.conversationId)
    }
  }, [turn.conversationId, tab.conversationId, tab.key, assignConversation])

  // The chat list says which open chats are answering; this is how it knows.
  useEffect(() => {
    setAnswering(tab.key, turn.streaming)
    return () => setAnswering(tab.key, false)
  }, [tab.key, turn.streaming, setAnswering])

  // The arriving answer folds under a stand-in id, since its message has none
  // yet. Once it has one, whatever the person did to the card goes with it.
  const pendingId = `pending:${tab.key}`
  useEffect(() => {
    if (turn.messageId) moveAnswerCollapsed(pendingId, turn.messageId)
  }, [turn.messageId, pendingId, moveAnswerCollapsed])

  const model = effectiveModel({
    tabModel: tab.model,
    conversationModel: conversation?.model,
    defaultModel: status?.chat_model,
  })
  // A pick the server has not been told about yet rides on the next message.
  const pendingModel = modelToSend({ tabModel: tab.model, conversationModel: conversation?.model })

  async function submit(e: React.FormEvent) {
    e.preventDefault()
    const message = draft.trim()
    if (!message || turn.streaming) return
    setDraft('')
    setRecallAt(null)
    await ask(message)
  }

  /** Send a question: typed, asked again from an answer, or retried. One
   *  path, so each folds the earlier answers and follows the new one. */
  async function ask(message: string) {
    if (turn.streaming) return
    // Asking again: the earlier answers fold, and the view follows the new one
    // even if it had been scrolled up to re-read something.
    // The answer just given folds too, though its refetch may not have
    // brought it into the history yet.
    collapseAnswers([...answersBefore(history), ...(turn.messageId ? [turn.messageId] : [])])
    following.current = true
    if (!tab.conversationId) labelTab(tab.key, message)
    // A new answer starts open, whatever became of the last one in its place
    // (one that failed never got a message to hand its state to).
    moveAnswerCollapsed(pendingId, null)
    await send(message, { conversationId: tab.conversationId, pageContext, model: pendingModel })
  }

  // A question put back in the box to change; the box is where it is sent.
  function editQuestion(question: string) {
    setDraft(question)
    setRecallAt(null)
    composer.current?.focus()
  }

  // Shown when the view is scrolled away from the newest message.
  const [awayFromLatest, setAwayFromLatest] = useState(false)
  function toLatest() {
    const el = scroller.current
    if (!el) return
    el.scrollTop = el.scrollHeight
    following.current = true
    setAwayFromLatest(false)
  }

  const history = conversation?.messages ?? []
  const asked = askedBefore(history, meId, turn.question)
  // The live turn is authoritative until the persisted one actually arrives.
  // Keying on `streaming` alone made the answer vanish the instant the stream
  // ended and reappear a round trip later, when the invalidated conversation
  // query came back.
  const landed = turn.messageId !== null && history.some((m) => m.id === turn.messageId)
  const showPending = turn.question !== '' && !landed
  // The server writes the user's message before it starts streaming, so once
  // the refetch lands it is in both places. Draw it once.
  const questionInHistory = history.some((m) => m.role === 'user' && m.content === turn.question)

  // The answer that just arrived until it has landed, the stored reading
  // after — which is also what a requested summary brings down.
  const fill = chatFill({
    live: landed || !turn.usage ? null : turn.usage,
    stored: conversation ? { fill: conversation.fill, nearlyFull: conversation.nearly_full } : null,
  })
  const canSummarise = Boolean(tab.conversationId) && !turn.streaming && !summarise.isPending
  const summariseError = apiErrorMessage(
    summarise.error,
    'This chat could not be summarised. Nothing was changed.'
  )
  // Drawn in the notice on a desktop and in the options sheet on a phone,
  // where a sheet's buttons are full size.
  const summariseNow = (
    <Button
      size={isMobile ? 'md' : 'sm'}
      onClick={() => tab.conversationId && summarise.mutate(tab.conversationId)}
      busy={summarise.isPending}
      disabled={!canSummarise && !summarise.isPending}
    >
      Summarise now
    </Button>
  )
  const summariseFailed = summarise.isError && <p className="chat-full__error">{summariseError}</p>

  function sendButton() {
    return turn.streaming ? (
      <IconButton
        variant="secondary"
        size="sm"
        label="Stop generating"
        icon={<Square />}
        onClick={cancel}
      />
    ) : (
      <IconButton
        type="submit"
        variant="primary"
        size="sm"
        label="Send question"
        icon={<Send />}
        disabled={!draft.trim()}
      />
    )
  }

  return (
    <div
      className="chat-thread"
      hidden={!active}
      role="tabpanel"
      id={`chat-thread-${tab.key}`}
      aria-labelledby={`chat-tab-${tab.key}`}
    >
      {turn.toolsAvailable === false && (
        <p className="chat-panel__notice">
          This model can’t look anything up, so it’s answering from the conversation alone. Pick a
          model that supports tools in System → AI.
        </p>
      )}

      <div className="chat-thread__view">
        <div
          className="chat-panel__scroll"
          ref={scroller}
          onScroll={() => {
            const el = scroller.current
            if (!el) return
            following.current = isAtBottom(el)
            // Only on a change, so reading by scrolling does not re-render.
            if (awayFromLatest === following.current) setAwayFromLatest(!following.current)
          }}
        >
          <div className="chat-panel__flow" ref={content}>
            {history.length === 0 && !showPending && !loadError && (
              <div className="chat-panel__empty">
                <p className="chat-panel__empty-lead">Try asking:</p>
                {/* Real questions, not topics: naming a subject teaches nobody the
                shape of a question that works. */}
                <ul className="chat-panel__examples">
                  {EXAMPLES.map((example) => (
                    <li key={example}>
                      <button
                        type="button"
                        data-raw-control="option"
                        onClick={() => setDraft(example)}
                      >
                        {example}
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}

            <ChatTranscript
              messages={history}
              summarisedThrough={conversation?.summarised_through_message_id}
              summary={conversation?.summary}
              onEditQuestion={editQuestion}
              // The stored answer is the latest only once the one drawn live
              // has landed; until then that one offers Ask again itself.
              onAskAgain={showPending || turn.streaming ? undefined : (q) => void ask(q)}
            />

            {showPending && (
              <>
                {!questionInHistory && (
                  <UserMessage onEdit={() => editQuestion(turn.question)}>
                    {turn.question}
                  </UserMessage>
                )}
                <AnswerCard
                  id={pendingId}
                  content={turn.answer}
                  thinking={turn.thinking || null}
                  thinkingMs={turn.thinkingMs}
                  tools={turn.tools}
                  grounding={turn.grounding}
                  actions={turn.actions}
                  memories={turn.memories}
                  live={turn.streaming}
                  onAskAgain={
                    turn.streaming || turn.error ? undefined : () => void ask(turn.question)
                  }
                  working={turn.summarising ? 'Summarising earlier messages…' : null}
                >
                  {turn.error && (
                    <div className="chat-msg__error">
                      <span>{turn.error}</span>
                      <Button
                        size="sm"
                        className="chat-msg__retry"
                        onClick={() => void ask(turn.question)}
                      >
                        Try again
                      </Button>
                    </div>
                  )}
                </AnswerCard>
              </>
            )}
            {/* Below what is shown, so it also reads right after a refetch
            fails: the history above is then out of date. */}
            {loadError && <ChatLoadError error={loadError} onRetry={() => void reload()} />}
            <div ref={bottom} />
          </div>
        </div>
        {awayFromLatest && (
          <Button size="sm" className="chat-thread__latest" onClick={toLatest}>
            <ArrowDown aria-hidden />
            Latest
          </Button>
        )}
      </div>

      {/* Said once the chat is nearly full, with both ways out. Desktop only:
          a phone has the same in its options sheet, flagged by a dot. */}
      {!isMobile && fill?.tone === 'warn' && (
        <div className="chat-full" role="status">
          <p>This chat is nearly full. {AUTO_SUMMARY_NOTE} Detail from early on may be lost.</p>
          <div className="chat-full__actions">
            {summariseNow}
            <Button size="sm" onClick={newTab}>
              Start a new chat
            </Button>
          </div>
          {summariseFailed}
        </div>
      )}

      <form className={`chat-composer ${isMobile ? 'chat-composer--phone' : ''}`} onSubmit={submit}>
        {/* A phone has one row to spare above the keyboard, so everything
            that is not typing or sending waits behind this button. */}
        {isMobile && (
          <IconButton
            size="sm"
            noTooltip
            className="chat-composer__options"
            onClick={() => setOptionsOpen(true)}
            label={
              fill?.tone === 'warn'
                ? 'Chat options. This chat is nearly full.'
                : 'Chat options: the model, and what the assistant may do'
            }
            icon={
              <>
                <SlidersHorizontal />
                {fill?.tone === 'warn' && <span className="chat-composer__flag" aria-hidden />}
              </>
            }
          />
        )}
        <div className="chat-composer__box">
          <textarea
            ref={composer}
            data-raw-control="in-place"
            className="chat-composer__input"
            value={draft}
            onChange={(e) => {
              setDraft(e.target.value)
              setRecallAt(null)
            }}
            onKeyDown={(e) => {
              const direction = e.key === 'ArrowUp' ? 'up' : e.key === 'ArrowDown' ? 'down' : null
              if (direction && !e.shiftKey && !e.altKey && !e.metaKey && !e.ctrlKey) {
                const el = e.currentTarget
                const step =
                  isRecallKey({
                    direction,
                    draft,
                    recalled: recallAt === null ? null : (asked[recallAt] ?? null),
                    caretStart: el.selectionStart,
                    caretEnd: el.selectionEnd,
                  }) && recall(asked, recallAt, direction)
                if (step) {
                  e.preventDefault()
                  setDraft(step.text)
                  setRecallAt(step.at)
                  return
                }
              }
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault()
                void submit(e as unknown as React.FormEvent)
              }
            }}
            placeholder="Ask about your budget"
            rows={isMobile ? 1 : 2}
            aria-label="Ask a question about your budget"
            aria-describedby={isMobile ? undefined : 'chat-send-hint'}
          />
          {!isMobile && (
            <div className="chat-composer__row">
              <ModelPicker value={model} onChange={(m) => setTabModel(tab.key, m)} />
              {fill && <FillMeter fill={fill} />}
              <span className="chat-composer__gap" />
              {sendButton()}
            </div>
          )}
        </div>
        {isMobile && sendButton()}
      </form>

      {isMobile && optionsOpen && (
        <BottomSheet
          open
          onClose={() => setOptionsOpen(false)}
          title="Chat options"
          historyKey="ai-chat-options"
        >
          <div className="chat-options">
            <label className="chat-options__row" htmlFor={`chat-model-${tab.key}`}>
              <span>
                Model
                <span className="chat-options__hint">For this chat only</span>
              </span>
              <ModelPicker
                id={`chat-model-${tab.key}`}
                value={model}
                onChange={(m) => setTabModel(tab.key, m)}
              />
            </label>
            {fill && (
              <div className="chat-options__row chat-options__row--stack">
                <div className="chat-options__split">
                  <span>How full this chat is</span>
                  <FillMeter fill={fill} />
                </div>
                <span className="chat-options__hint">{AUTO_SUMMARY_NOTE}</span>
                <div className="chat-full__actions">{summariseNow}</div>
                {summariseFailed}
              </div>
            )}
            <div className="chat-options__row">
              <span>
                What it may do
                <span className="chat-options__hint">{standingNote(status?.chat_trust)}</span>
              </span>
            </div>
            <div className="chat-options__row">
              <Button
                onClick={() => {
                  collapseAnswers(answersBefore(history))
                  setOptionsOpen(false)
                }}
              >
                Collapse all answers
              </Button>
            </div>
          </div>
        </BottomSheet>
      )}
    </div>
  )
}
