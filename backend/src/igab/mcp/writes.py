"""The MCP endpoint's one write: adding something to the wishlist.

"Remind me to wait on that camping stove" from an assistant outside the app
should land where the chat's own "add it" lands — so this is the chat's path,
not a copy of it. `WishlistService.add_said` is what a confirmed chat
proposal calls, and it is what this calls: the same checks, the same tag
matching, the same `create` under it, the same change-log record.

Why this write and no other: an item on the wishlist moves no money. It
names an envelope at most, and its cool-off starts the moment it is added;
the budget is never touched. Everything else an assistant could change
(moving money, setting an assigned amount) stays a chat proposal a person
confirms in the app.

**Gated by its own switch.** `mcp_add_wish` (Settings › MCP), on or off and
off by default; off refuses with a sentence saying where to turn it on. It
used to follow the chat's `add_wish` mode, which has an "Ask" that MCP
cannot honour — there is no Confirm button on the far side of MCP — so
"Ask" quietly meant "allow". A plain on/off says what it does. The caller
is the person's own assistant, acting on what they just said, with a key
they made.

**The item is the household's**, as every new item is unless someone makes
it one person's own; the change log says the key's person added it — the
same as the chat, where the person confirming is the one asking.
"""

from datetime import date
from decimal import Decimal
from typing import Any

import mcp.types as types
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import actions as rules
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.guide import wishlist as wish_rules
from igab.guide.wishlist_service import WishlistService
from igab.repositories.settings_repo import SettingsRepository
from igab.services.settings_service import SettingsService

NAME = "add_wishlist_item"

#: The arguments, in the registry's JSON Schema vocabulary. `price` and
#: `tags` mean what they mean to the chat's `propose_add_wish`.
PARAMETERS: dict[str, Any] = {
    "type": "object",
    "properties": {
        "name": {"type": "string", "description": "What it is, briefly."},
        "price": {"type": "number", "description": "What it costs. 0 if unknown."},
        "vendor": {"type": "string", "description": "The shop or brand. Omit if unknown."},
        "tags": {
            "type": "array",
            "items": {"type": "string"},
            "description": (
                "Names of tags already on the household's wishlist (list_wishes shows "
                "them). A name not on the list is left off, never made."
            ),
        },
        # "number", not "integer": 14.5 is refused, not quietly made 14.
        "cooling_days": {
            "type": "number",
            "description": "Whole days to wait before deciding. Omit for their usual cool-off.",
        },
        "why": {
            "type": "string",
            "description": "Their own reason for waiting, in their words. Omit if none.",
        },
        "notes": {"type": "string", "description": "Anything else worth keeping with it."},
        "url": {"type": "string", "description": "The product page, if there is one."},
        "today": {
            "type": "string",
            "description": (
                "Their date, YYYY-MM-DD: the cool-off counts from it. Omit to use "
                "today in UTC, which is already tomorrow in the evening west of it."
            ),
        },
    },
    "required": ["name"],
    "additionalProperties": False,
}

DESCRIPTION = (
    "Add something to the household's wishlist, so it waits out a cool-off "
    "instead of being bought now. Use it when they decide to wait on a purchase "
    "or ask to add something. It is theirs, its cool-off starts at once, and "
    "nothing in the budget changes. Refused when the household has not allowed "
    "an assistant to add to the wishlist."
)

#: Said when the switch is off, with where it is turned on.
OFF = (
    "Adding to the wishlist from a connected assistant is switched off. It is "
    "turned on in Settings › MCP, under “What a connected assistant may do” "
    "(Add to the wishlist). Nothing was added."
)


def tool(input_schema: dict[str, Any]) -> types.Tool:
    return types.Tool(name=NAME, description=DESCRIPTION, input_schema=input_schema)


def _today(value: Any) -> date | None:
    """Their date, or None for "not said" — which `add_said` dates by the
    one fallback for a caller with no date (`utils.clock.recorded_on`).
    ``ValueError`` for anything not a date."""
    if value in (None, ""):
        return None
    try:
        return date.fromisoformat(str(value))
    except ValueError:
        raise ValueError("today must be a date, YYYY-MM-DD.") from None


async def add_wishlist_item(
    session: AsyncSession, budget_id: Any, user_id: Any, args: dict[str, Any]
) -> dict[str, Any]:
    """Add the item, or say why not. Commits on success: the MCP request has
    no other unit of work to join."""
    allowed = await SettingsService(SettingsRepository(session)).get(rules.SETTING_MCP_ADD_WISH)
    if (allowed or "false").lower() != "true":
        return {"status": "not_added", "error": OFF}
    wishlist = WishlistService(session)
    # Up front, before reading what was asked for: the chat's order too.
    if not await wishlist.enabled(budget_id):
        return {"status": "not_added", "error": wish_rules.WISHLIST_OFF}
    try:
        # The chat's reading of the same arguments (`said_wish`). No text was
        # pasted here, so the link is the tool's own `url` argument; it still
        # meets the http(s) rule.
        said = rules.said_wish(args, notes_arg="notes", link=args.get("url"))
        today = _today(args.get("today"))
    except ValueError as exc:
        return {"status": "not_added", "error": str(exc)}
    try:
        added = await wishlist.add_said(budget_id, said, by=user_id, today=today)
    except (InvariantViolation, NotFoundError) as exc:
        # Refused before anything is written; the request's session closes
        # without a commit either way.
        return {"status": "not_added", "error": str(exc)}
    await session.commit()
    item = added["item"]
    out: dict[str, Any] = {
        "status": "added",
        "name": item["name"],
        "price": float(Decimal(item["price"])),
        "vendor": item["vendor"],
        "tags": added["tags"],
        "added_on": item["added_on"].isoformat(),
        "cooling_until": item["cooling_until"].isoformat() if item["cooling_until"] else None,
        "note": (
            "Added to the wishlist as the household's. Nothing in the budget changed. It can be "
            "undone in the app like any change."
        ),
    }
    if added["unknown_tags"]:
        out["tags_not_on_the_list"] = added["unknown_tags"]
        out["note"] += (
            " These tags are not on the household's list, so they were left off: "
            + ", ".join(added["unknown_tags"])
            + ". Tags are made on the Wishlist page."
        )
    return out
