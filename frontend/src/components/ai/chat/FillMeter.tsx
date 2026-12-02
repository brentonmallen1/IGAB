import type { ChatFill } from './chatFill'
import { AUTO_SUMMARY_NOTE } from './standingNote'

/**
 * How full this chat is. A bar and a figure, quiet until the chat is nearly
 * full — it is there so the limit is never a surprise, not to be watched.
 */
export function FillMeter({ fill }: { fill: ChatFill }) {
  return (
    <span
      className={`chat-fill chat-fill--${fill.tone}`}
      role="img"
      aria-label={`This chat is ${fill.label}`}
      title={`How much of the model's memory this chat is using. ${AUTO_SUMMARY_NOTE}`}
    >
      <span className="chat-fill__bar">
        <span className="chat-fill__level" style={{ width: `${fill.percent}%` }} />
      </span>
      <span aria-hidden>{fill.label}</span>
    </span>
  )
}
