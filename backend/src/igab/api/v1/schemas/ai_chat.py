"""Wire shapes for the chat panel.

The page context is a discriminated union rather than a pre-rendered sentence.
The client knows which page it is on and the server decides what that means, so
an unknown `kind` is a 422 here rather than a blob nobody notices being ignored.
"""

import uuid
from datetime import date, datetime
from decimal import Decimal
from typing import Annotated, Literal

from pydantic import Field

from igab.ai.context_window import MODEL_NAME_MAX
from igab.api.v1.schemas.base import ApiModel


class BudgetPageContext(ApiModel):
    kind: Literal["budget"]
    month: str
    selected_category_names: list[str] = Field(default_factory=list, max_length=20)


class AccountPageContext(ApiModel):
    kind: Literal["account"]
    account_name: str | None = None


class ReportsPageContext(ApiModel):
    kind: Literal["reports"]
    tab: str


class SimplePageContext(ApiModel):
    """Pages whose identity is the whole context."""

    kind: Literal[
        "accounts",
        "transactions",
        "liabilities",
        "liability",
        "assets",
        "asset",
        "guide",
        "wishlist",
        "scheduled",
        "payees",
        "settings",
        "ai-activity",
        "activity",
        "import",
    ]


PageContext = Annotated[
    BudgetPageContext | AccountPageContext | ReportsPageContext | SimplePageContext,
    Field(discriminator="kind"),
]


class ChatRequest(ApiModel):
    message: str = Field(min_length=1, max_length=4000)
    conversation_id: uuid.UUID | None = None
    page_context: PageContext | None = None
    #: The browser's date. Report methods use the server clock internally, but
    #: anything the tool layer resolves itself must use the user's — near
    #: midnight the two disagree about what "this month" is.
    client_today: str | None = None
    #: The model for this conversation, when the user picked one in the panel.
    #: Kept on the conversation; omitted means "whatever it already uses".
    model: str | None = Field(default=None, min_length=1, max_length=MODEL_NAME_MAX)


class ChatMessageResponse(ApiModel):
    id: uuid.UUID
    role: str
    content: str
    thinking: str | None = None
    thinking_ms: int | None = None
    tool_calls: list[dict] | None = None
    grounding: dict | None = None
    created_at: datetime
    ai_call_id: uuid.UUID | None = None
    #: Who asked, on a question. The chat log is shared, so the panel names
    #: the writer when it is not the person looking. Null on answers.
    user_id: uuid.UUID | None = None
    user_name: str | None = None
    #: Changes this answer proposed, each with what became of it.
    actions: list["ChatActionResponse"] = Field(default_factory=list)
    #: What this answer kept in memory, and still does.
    memories: list["MemoryResponse"] = Field(default_factory=list)


class MemoryResponse(ApiModel):
    """Something the household told the assistant that it keeps. See
    `ai/memory.py` for the two kinds, and `services/ai_memory.served`."""

    id: uuid.UUID
    #: item | fact.
    kind: str
    text: str
    #: For an item: the price they said, if they did.
    amount: Decimal | None = None
    #: For an item: considering | waiting | bought | dropped.
    decision: str | None = None
    note: str | None = None
    #: For an item: the link they gave for it. http or https only.
    url: str | None = None
    #: Who it came from. The memory is the household's, so the panel names
    #: them when it is not the person looking.
    user_id: uuid.UUID | None = None
    user_name: str | None = None
    created_at: datetime | None = None
    updated_at: datetime | None = None


class MemoryListResponse(ApiModel):
    #: Whether the assistant is keeping anything at all right now.
    enabled: bool
    #: The most a budget keeps; past it the least recently touched give way.
    limit: int
    memories: list[MemoryResponse]


class ChatActionResponse(ApiModel):
    """A change the assistant proposed. Facts for the card to word; see
    `services/ai_actions.served`."""

    id: uuid.UUID
    #: One of `ai.actions.KINDS`.
    kind: str
    #: pending | applied | cancelled | failed.
    status: str
    #: Applied without asking, because the kind's setting allowed it.
    auto: bool
    amount: Decimal
    month: date
    from_name: str | None = None
    to_name: str | None = None
    #: For a new assigned amount: what it was.
    previous: Decimal | None = None
    #: For a new wish: its cooling-off in days (null = the household's usual)
    #: and the reason given for waiting.
    cooling_days: int | None = None
    #: For a new wish proposed in the chat: the page it was about, and the
    #: description written from the conversation for its notes.
    url: str | None = None
    description: str | None = None
    #: For a new wish: the vendor, and the tags it would carry, in the
    #: household's own spelling. None and [] on a proposal made before them.
    vendor: str | None = None
    tags: list[str] = []
    #: For a new wish, once applied: the wish it became, so the card can open
    #: it. Not proof it is still on the list — it may since have been bought,
    #: dropped or undone.
    wish_id: uuid.UUID | None = None
    note: str | None = None
    error: str | None = None
    #: The change-log batch to undo, once applied.
    batch_id: uuid.UUID | None = None


class ConversationFacts(ApiModel):
    """What is said about a conversation wherever one is served, listed or
    opened. One shape, so the two cannot come to disagree."""

    id: uuid.UUID
    title: str | None
    created_at: datetime
    updated_at: datetime
    #: Who started it. Null when that account can no longer be found.
    user_id: uuid.UUID | None = None
    user_name: str | None = None
    #: Null when the chat follows the assistant's default model.
    model: str | None = None
    #: How full the chat is, 0–1: the model's token count for the last round
    #: trip over the window it ran in (`ai/history.py`). Null until an answer
    #: has been measured.
    fill: float | None
    #: Whether that counts as nearly full. The server's verdict, because the
    #: server acts on it: the next turn summarises. Required — a path that
    #: forgot it would tell a full chat it has room.
    nearly_full: bool


class ConversationResponse(ConversationFacts):
    message_count: int = 0


class ConversationDetailResponse(ConversationFacts):
    #: The running summary the model is given in place of the older messages.
    #: Shown on request, so "what does it still know?" has an answer.
    summary: str | None = None
    #: The last message the running summary covers. Everything up to and
    #: including it reaches the model as a summary; null when nothing has been
    #: summarised. The messages themselves are all still here.
    summarised_through_message_id: uuid.UUID | None = None
    messages: list[ChatMessageResponse]


class AICallResponse(ApiModel):
    """One model round trip, as the activity log lists it."""

    id: uuid.UUID
    feature: str
    feature_label: str
    model: str
    endpoint: str
    status: str
    error: str | None
    round: int
    duration_ms: int | None
    prompt_tokens: int | None
    completion_tokens: int | None
    tool_call_count: int
    created_at: datetime


class AICallDetailResponse(AICallResponse):
    """Everything recorded about a call, for the transparency view."""

    system: str | None = None
    messages: list[dict] = Field(default_factory=list)
    response: str | None = None
    thinking: str | None = None
    tools: list[dict] = Field(default_factory=list)
    tool_trace: list[dict] = Field(default_factory=list)
    payload_pruned: bool = False


class AICallListResponse(ApiModel):
    calls: list[AICallResponse]
    total_count: int
