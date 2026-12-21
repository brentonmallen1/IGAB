from igab.api.v1.schemas.base import ApiModel
from igab.domain.receipt_crosscheck import MAX_VIEWS


class SuggestCategoryRequest(ApiModel):
    payee_name: str
    amount: float
    memo: str | None = None


class SuggestCategoryResponse(ApiModel):
    category_id: str | None
    category_name: str | None
    confidence: float


class SuggestRegexRequest(ApiModel):
    names: list[str]


class SuggestRegexResponse(ApiModel):
    #: Best first — most names covered, fewest other payees swallowed. Empty
    #: only for an empty request: the last candidate is derived from the names
    #: themselves and matches all of them by construction.
    patterns: list[str]


class InsightsResponse(ApiModel):
    insights: str


class WebLoaderCheckResponse(ApiModel):
    """How one way of loading pages did on a known page."""

    ok: bool
    via: str
    seconds: float | None = None
    title: str | None = None
    message: str | None = None


class AIStatusResponse(ApiModel):
    enabled: bool
    available: bool
    host: str | None
    model: str | None
    #: Raw ollama_vision_model setting (None when no override is set).
    vision_model: str | None
    #: The model receipt scans will actually use — the vision override when
    #: set, otherwise the main model. Resolved server-side so the UI never
    #: re-implements the fallback chain.
    receipt_model: str
    #: Whether that model supports vision, from the same /api/show probe the
    #: worker gates receipt scans on. None = unknown (Ollama unreachable, or
    #: too old to report capabilities) — never render that as "unsupported".
    receipt_model_vision: bool | None = None
    #: What that model advertises it can take, and what a scan will ask for.
    receipt_model_context_length: int | None = None
    receipt_num_ctx: int | None = None
    #: The assistant's model through its own fallback chain (override → main).
    chat_model: str
    #: Whether it can call tools, from the same probe the chat route gates
    #: on. None = unknown, never "unsupported".
    chat_model_tools: bool | None = None
    #: What the model advertises it can take, and what the app will ask for.
    chat_model_context_length: int | None = None
    chat_num_ctx: int | None = None
    #: How much the assistant may change: "none" (reads only), "confirm"
    #: (proposes; a person confirms each change) or "unasked" (some changes
    #: can apply without a confirmation). Worked out from the action settings
    #: in `ai.actions.trust`; the panel words its standing line from it.
    chat_trust: str
    #: How many photos one receipt is read from; a scan with more is refused.
    #: Served so the scan screens offer only what the server takes.
    receipt_max_views: int = MAX_VIEWS


class OllamaModelInfo(ApiModel):
    name: str
    size: int
    capabilities: list[str]
    context_length: int | None = None


class OllamaModelsResponse(ApiModel):
    models: list[OllamaModelInfo]
