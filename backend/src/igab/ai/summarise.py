"""Folding the oldest part of a conversation into a running summary.

One unstreamed model call, never thinking, with a capped length: this runs in
front of the user's question, so it has to be quick and it has to end.
Recorded in the call log like every other call (feature ``chat_summary``).
"""

from igab.ai.context import AICallContext
from igab.ai.gateway import AIGateway
from igab.ai.history import Turn, said
from igab.integrations.ollama.client import OllamaClient

#: The summary's length cap. Long enough for the figures and decisions of a
#: long chat, short enough that summarising always frees room.
SUMMARY_TOKENS = 500

_PROMPT = """\
You are compressing the older part of a conversation between a person and \
their budgeting assistant, so the assistant can keep going without it.

Write a summary the assistant can rely on. Keep, exactly as written:
- every money amount, with the envelope, account, payee or month it belongs to
- what the person asked for, decided, or said they intend to do
- anything the person said about themselves or their plans
- who asked or said each thing, wherever a message starts with a name

Leave out pleasantries and how the assistant looked things up. Plain \
sentences or short bullet points, no headings. Do not add anything that was \
not said.
{previous}
Conversation to summarise:
{transcript}
"""


def _transcript(turns: list[Turn]) -> str:
    # A named question already says who is speaking; "Person: Sam: …" would
    # read as Sam being quoted by somebody else.
    who = {"user": "Person", "assistant": "Assistant"}
    return "\n\n".join(
        said(t) if t.speaker else f"{who.get(t.role, t.role)}: {t.content}" for t in turns
    )


def build_prompt(turns: list[Turn], previous: str | None) -> str:
    earlier = (
        f"\nSummary of what came before this part (fold it in):\n{previous}\n" if previous else ""
    )
    return _PROMPT.format(previous=earlier, transcript=_transcript(turns))


async def summarise(
    *,
    gateway: AIGateway,
    client: OllamaClient,
    turns: list[Turn],
    previous: str | None,
    context: AICallContext,
    think: bool | None,
    options: dict,
    timeout: float,
) -> str:
    """The new running summary: ``previous`` with ``turns`` folded in.

    Raises whatever the call raises, and ``ValueError`` on an empty reply —
    the caller decides what a failed summary costs (nothing: the turn goes
    ahead without it).
    """
    raw = await gateway.complete(
        context=context,
        client=client,
        prompt=build_prompt(turns, previous),
        think=think,
        options={**options, "num_predict": SUMMARY_TOKENS, "temperature": 0},
        timeout=timeout,
    )
    text = raw.strip()
    if not text:
        raise ValueError("the model returned an empty summary")
    return text
