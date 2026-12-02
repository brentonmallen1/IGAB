"""Which of a conversation's messages the model is sent, and which are
represented by a summary instead.

The panel used to replay the last twenty messages whatever their size. Twenty
one-line questions wasted most of a 32k window; twenty answers with tables in
them overflowed a small one, and Ollama truncates an overflow from the front —
the system prompt goes first. The rule here is by size: the newest messages
that fit a share of the window go verbatim, and anything older is folded into
a running summary.

Pure: messages and numbers in, a plan out. The model call that writes the
summary is `ai/summarise.py`; when to store it is the endpoint's.
"""

from dataclasses import dataclass, field

from igab.ai.context_window import CHARS_PER_TOKEN

#: The share of the window verbatim history may take. The rest is the system
#: prompt, the tool schema, this turn's tool results (a quarter each, see
#: `context_window.RESULT_SHARE`) and the answer.
HISTORY_SHARE = 0.4

#: How full a chat is, as a share of the window, before it counts as nearly
#: full. Two things follow from it and both are decided here: the next turn
#: summarises everything but the last exchange (`plan_turn`), and the panel is
#: told so (`nearly_full`, served as a flag — the client holds no threshold).
NEARLY_FULL = 0.8

#: Messages a requested summary leaves verbatim: the last exchange, so the
#: model still has the wording of what was just said.
KEEP_ON_REQUEST = 2

#: A message costs a little beyond its text: role and framing tokens.
_PER_MESSAGE = 4


@dataclass(frozen=True)
class Turn:
    """One stored message, as much of it as planning needs."""

    seq: int
    role: str
    content: str
    #: Who wrote it, for a question in a chat more than one person has
    #: written in. None everywhere else, which is the usual case.
    speaker: str | None = None


@dataclass
class HistoryPlan:
    #: Sent verbatim, oldest first.
    keep: list[Turn] = field(default_factory=list)
    #: Too old to fit and not yet summarised, oldest first. Empty when
    #: everything unsummarised fits.
    overflow: list[Turn] = field(default_factory=list)


def estimate_tokens(text: str) -> int:
    """Roughly what a piece of text costs. Leans high on purpose (figures and
    punctuation tokenize worse than prose): overestimating summarises a turn
    early, underestimating loses the system prompt."""
    return len(text) // CHARS_PER_TOKEN + _PER_MESSAGE


def history_budget(num_ctx: int) -> int:
    """How many tokens of verbatim history a window of ``num_ctx`` allows."""
    return int(num_ctx * HISTORY_SHARE)


def plan_history(
    turns: list[Turn],
    *,
    summarised_through: int | None,
    budget_tokens: int,
    keep_at_least: int = 1,
) -> HistoryPlan:
    """Split the unsummarised messages into what fits and what does not.

    Walks from the newest back, keeping messages until the budget is spent.
    ``keep_at_least`` newest messages are kept whatever they cost — the
    question being asked can never be the thing that is summarised away.
    Messages at or before ``summarised_through`` are already in the summary
    and appear in neither list.
    """
    live = [t for t in turns if summarised_through is None or t.seq > summarised_through]
    keep: list[Turn] = []
    spent = 0
    for turn in reversed(live):
        cost = estimate_tokens(turn.content)
        if len(keep) >= keep_at_least and spent + cost > budget_tokens:
            break
        keep.append(turn)
        spent += cost
    keep.reverse()
    return HistoryPlan(keep=keep, overflow=live[: len(live) - len(keep)])


def plan_turn(
    turns: list[Turn],
    *,
    summarised_through: int | None,
    window: int,
    context_tokens: int | None,
    context_window: int | None,
) -> HistoryPlan:
    """The plan for the next turn of a chat.

    Two things can send older messages to the summary. The estimate: the
    unsummarised messages no longer fit their share of the window. And the
    measurement: the last answer's round trip, by the model's own count, left
    the chat nearly full — which the estimate misses whenever the room went on
    lookups rather than on what was said. A nearly full chat keeps only the
    last exchange verbatim, exactly as asking for a summary does.

    The panel's "nearly full" notice says older messages are summarised
    automatically. Before the second rule that was only true by coincidence.
    """
    if nearly_full(context_tokens, context_window):
        return plan_history(
            turns,
            summarised_through=summarised_through,
            budget_tokens=0,
            keep_at_least=KEEP_ON_REQUEST,
        )
    return plan_history(
        turns, summarised_through=summarised_through, budget_tokens=history_budget(window)
    )


def as_messages(keep: list[Turn], summary: str | None) -> list[dict]:
    """The history as the model receives it: the summary of what came before,
    when there is one, then the kept messages."""
    out: list[dict] = []
    if summary:
        out.append(
            {
                "role": "system",
                "content": (
                    "Earlier in this conversation (a summary; the messages "
                    "themselves are no longer included):\n" + summary
                ),
            }
        )
    out.extend({"role": t.role, "content": said(t)} for t in keep)
    return out


def said(turn: Turn) -> str:
    """A message as the model reads it: led by its writer's name when the
    chat has more than one. The one place that label is written, so the live
    history and the transcript handed to the summary agree."""
    return f"{turn.speaker}: {turn.content}" if turn.speaker else turn.content


def fill(context_tokens: int | None, context_window: int | None) -> float | None:
    """How full the chat is, 0–1, or None when it has not been measured yet.

    From the model's own token counts for the last round trip — everything it
    was sent plus what it wrote — over the window that was requested. Capped
    at 1: a reading past the window means the front was truncated, and "112%
    full" is not a thing to show anyone.
    """
    if not context_tokens or not context_window:
        return None
    return min(1.0, context_tokens / context_window)


def nearly_full(context_tokens: int | None, context_window: int | None) -> bool:
    """Whether the last measured round trip left the chat nearly full. An
    unmeasured chat is not."""
    reading = fill(context_tokens, context_window)
    return reading is not None and reading >= NEARLY_FULL


def tokens_after_summary(
    context_tokens: int | None, removed: list[Turn], summary: str
) -> int | None:
    """The fill reading once ``removed`` has been replaced by ``summary``.

    An estimate, and only until the next answer measures it for real: without
    it the meter would go on saying "nearly full" after the person pressed the
    button that fixes that.
    """
    if context_tokens is None:
        return None
    freed = sum(estimate_tokens(t.content) for t in removed)
    return max(0, context_tokens - freed + estimate_tokens(summary))
