"""The wishlist: things wanted, waited on, then bought or let go.

Orchestration only. The rules are in `guide/wishlist.py` (pure); an
envelope's balance is the budget page's (`BudgetService.get_category_balance`)
and is only ever READ here. The wishlist never creates an envelope, writes a
goal or moves money: an item names the envelope it would come out of so the
list can say whether it is fundable, and that is all.

Every mutation records into the change log, so ⌘Z takes it back — the global
undo is LIFO over the log, and a domain invisible to it makes ⌘Z silently
revert something older and unrelated. Bought, let go and put back are fields
on the item, so the generic update inverse undoes them. The one write that is
NOT recorded is `noticed`: it is a read receipt, and ⌘Z after opening an item
must undo the person's last edit, not un-open the item.

The price watch's own bookkeeping — `next_check_on`, `last_check_error` — is
written beside the person's edits but is not theirs: setting a cadence sets
the first check (`first_check_on`), and the checks move it on
(`services/price_checks.py`). Neither is in the change log's snapshot.
"""

import uuid
from collections.abc import Iterable
from dataclasses import asdict, replace
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from pathlib import PurePosixPath
from typing import Any

from sqlalchemy import delete, func, insert, or_, select
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.ext.asyncio import AsyncSession

from igab.ai import web
from igab.db.models import (
    Account,
    Budget,
    BudgetMember,
    Category,
    CategoryGroup,
    ChangeLog,
    PageSnapshot,
    Payee,
    Transaction,
    WishlistItem,
    WishlistTag,
    wishlist_item_tags,
    wishlist_mark_seen,
)
from igab.domain.dates import month_start
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.domain.money import quantize_cents
from igab.domain.price_seen import NOTE_MAX as PRICE_NOTE_MAX
from igab.guide.detection import budget_service_from
from igab.guide.repo import GuideRepository, set_state_recorded
from igab.guide.service import DEFAULT_PREFS, PREFS_KEY
from igab.guide.wishlist import (
    CANDIDATE_WINDOW_DAYS,
    DEFAULT_COOLING_DAYS,
    LET_GO_REASON_MAX,
    MAX_COOLING_DAYS,
    NOT_REACHED,
    WAIT_REASON_MAX,
    WISH_NAME_MAX,
    WISH_NOTES_MAX,
    WISH_QUANTITY_MAX,
    WISH_TAG_MAX,
    WISH_URL_MAX,
    WISH_VENDOR_MAX,
    WISHLIST_OFF,
    CandidateInput,
    DotInput,
    FigureInput,
    MarkState,
    Range,
    SaidWish,
    ShareInput,
    SimilarInput,
    added_on,
    check_bought_on,
    check_bought_quantity,
    check_wanted_quantity,
    cooling_length,
    cooling_state,
    cooling_until_for,
    dot_visible_to,
    ending_of,
    ending_preview,
    first_check_on,
    line_total,
    link_error,
    mark_is_for,
    mark_state,
    price_now,
    priority_share,
    put_back_cooling,
    rank_purchase_candidates,
    similar_items,
    tags_named,
    wishlist_figures,
    words_error,
)
from igab.repositories.category_filters import IS_ASSIGNABLE
from igab.repositories.settings_repo import SettingsRepository
from igab.repositories.txn_filters import MATCHABLE_ROW, NOT_DELETED, OUTFLOW_ROW
from igab.services import web_reader
from igab.services.budget_service import BudgetService
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.services.page_snapshots import PageSnapshotService, trail_of
from igab.services.settings_service import SettingsService
from igab.services.wishlist_pictures import WishlistPictures
from igab.utils.clock import recorded_on, today_server_local

#: How many rows "Search the register…" lists.
SEARCH_LIMIT = 20

SETTINGS_KEY = "wishlist"
DEFAULT_SETTINGS: dict[str, int] = {"cooling_days": DEFAULT_COOLING_DAYS}

#: The limits the forms validate against, served so none spells its own.
LIMITS: dict[str, int] = {
    "max_cooling_days": MAX_COOLING_DAYS,
    "max_name": WISH_NAME_MAX,
    "max_vendor": WISH_VENDOR_MAX,
    "max_url": WISH_URL_MAX,
    "max_notes": WISH_NOTES_MAX,
    "max_wait_reason": WAIT_REASON_MAX,
    "max_let_go_reason": LET_GO_REASON_MAX,
    "max_tag": WISH_TAG_MAX,
    "max_price_note": PRICE_NOTE_MAX,
    "max_quantity": WISH_QUANTITY_MAX,
}


async def wishlist_settings(session: AsyncSession, budget_id: uuid.UUID) -> dict[str, int]:
    """The wishlist's settings, defaults filled in. Keys a budget stored
    before they were retired (`review_after_days`) are ignored."""
    stored = (await GuideRepository(session).state(budget_id)).get(SETTINGS_KEY, {})
    return {
        **DEFAULT_SETTINGS,
        **{k: int(v) for k, v in stored.items() if k in DEFAULT_SETTINGS},
    }


async def wishlist_enabled(session: AsyncSession, budget_id: uuid.UUID) -> bool:
    """Whether the budget shows the wishlist (a Guide preference, on unless
    switched off). The service's switch and the price watch's, one reading."""
    prefs = (await GuideRepository(session).state(budget_id)).get(PREFS_KEY, {})
    return bool(prefs.get("wishlist", DEFAULT_PREFS["wishlist"]))


def item_mark(
    item: WishlistItem, readings: list[PageSnapshot], envelope: dict[str, Any] | None
) -> MarkState:
    """Whether the item's mark is reached, from its readings (newest first,
    as `PageSnapshotService.for_wishes` gathers them) and the envelope it
    would come out of as the budget page reads it — the one call behind the
    item's served `mark` and the menu dot."""
    if item.mark_kind == "none":
        return NOT_REACHED
    return mark_state(
        status=item.status,
        kind=item.mark_kind,
        value=item.mark_value,
        mark_from=item.mark_from,
        readings=[(r.seen_at, r.price) for r in readings],
        available=envelope["available"] if envelope else None,
        quantity=item.quantity,
    )


Readings = dict[uuid.UUID, list[PageSnapshot]]


async def priced(
    session: AsyncSession, budget_id: uuid.UUID, items: list[WishlistItem]
) -> tuple[Readings, dict[uuid.UUID, Decimal]]:
    """Each item's readings (newest first, `PageSnapshotService.for_wishes`)
    and its price now (`price_now`) — the one way any path learns what an
    item costs today, so the page, the report, the figures and the chat
    cannot each answer it their own way."""
    seen = await PageSnapshotService(session).for_wishes(budget_id, [(i.id, i.url) for i in items])
    currency = await session.scalar(select(Budget.currency_code).where(Budget.id == budget_id))
    prices = {i.id: _price_now(i, seen.get(i.id, []), currency or "USD") for i in items}
    return seen, prices


def _price_now(item: WishlistItem, readings: list[PageSnapshot], currency: str) -> Decimal:
    trail = trail_of(readings)
    return price_now(
        Decimal(item.price or 0),
        trail["price"] if trail else None,
        trail["currency"] if trail else None,
        currency,
    )


def figure_input(item: WishlistItem, price: Decimal) -> FigureInput:
    """An item as the figures and the report read it — one spelling, shared
    by the page's figures and the Wishlist report. `price` is its price now
    (`priced`), of one; the figures read what they all cost."""
    return FigureInput(
        id=item.id,
        name=item.name,
        status=item.status,
        price=line_total(price, item.quantity),
        paid=item.paid,
        owner_user_id=item.owner_user_id,
        added_on=added_on(item.added_on, item.created_at),
        cooling_until=item.cooling_until,
        bought_on=item.bought_on,
        let_go_on=item.let_go_on,
        let_go_reason=item.let_go_reason,
    )


def figures_out(items: Iterable[FigureInput], window: Range, today: date) -> dict[str, Any]:
    """The figures as served — the page's and the report's, one spelling."""
    return {"range": window, **asdict(wishlist_figures(items, window, today))}


async def live_items(session: AsyncSession, budget_id: uuid.UUID) -> list[WishlistItem]:
    """Every item not deleted, oldest first."""
    rows = await session.execute(
        select(WishlistItem)
        .where(WishlistItem.budget_id == budget_id, ~WishlistItem.is_deleted)
        .order_by(WishlistItem.created_at, WishlistItem.id)
    )
    return list(rows.scalars().all())


class WishlistService:
    def __init__(
        self, session: AsyncSession, *, budget_service: BudgetService | None = None
    ) -> None:
        self.session = session
        self.budget = budget_service or budget_service_from(session)
        self.guide = GuideRepository(session)
        self.changes = ChangeRecorder(session)
        self.pictures = WishlistPictures()
        #: Who is looking, when someone is: whether an item's mark is theirs
        #: to be told about (`mark_is_for`). None for the assistant, MCP and
        #: the scheduler, to whom no mark is ever shown.
        self.viewer: uuid.UUID | None = None

    # ── switch and settings ──────────────────────────────────────────────────

    async def enabled(self, budget_id: uuid.UUID) -> bool:
        return await wishlist_enabled(self.session, budget_id)

    async def require_enabled(self, budget_id: uuid.UUID) -> None:
        if not await self.enabled(budget_id):
            raise InvariantViolation(WISHLIST_OFF)

    async def settings(self, budget_id: uuid.UUID) -> dict[str, int]:
        return await wishlist_settings(self.session, budget_id)

    async def set_settings(self, budget_id: uuid.UUID, changes: dict[str, int]) -> dict[str, int]:
        merged = {**(await self.settings(budget_id)), **changes}
        await set_state_recorded(self.guide, self.changes, budget_id, SETTINGS_KEY, merged)
        return merged

    # ── reading ──────────────────────────────────────────────────────────────

    async def overview(
        self, budget_id: uuid.UUID, today: date | None = None, window: Range = "year"
    ) -> dict[str, Any]:
        """Items, tags, figures and limits, for the reader's `today` — the
        browser's day, never the server's, which is already tomorrow every
        evening west of UTC. Reads only: nothing here writes."""
        today = recorded_on(None, today)
        settings = await self.settings(budget_id)
        # Whether pages are read at all: without it a cadence checks nothing,
        # and the item says what to switch on.
        reads_links = await web_reader.reads_links(
            SettingsService(SettingsRepository(self.session))
        )
        if not await self.enabled(budget_id):
            return {
                "enabled": False,
                "items": [],
                "tags": [],
                "figures": figures_out([], window, today),
                "settings": settings,
                "limits": LIMITS,
                "reads_links": reads_links,
            }
        items = await live_items(self.session, budget_id)
        _, prices = await priced(self.session, budget_id, items)
        return {
            "enabled": True,
            "items": await self._rows(budget_id, items, today),
            "tags": await self.list_tags(budget_id),
            "figures": figures_out([figure_input(i, prices[i.id]) for i in items], window, today),
            "settings": settings,
            "limits": LIMITS,
            "reads_links": reads_links,
        }

    async def _restart_mark(self, budget_id: uuid.UUID, item: WishlistItem) -> None:
        """A mark set or changed counts from the price as it stands now:
        "down 20%" is down from the latest price seen — its page's, or one
        entered by hand — and from the price on the item only while nothing
        has been seen. Any other kind needs no starting price."""
        if item.mark_kind != "drop_pct":
            item.mark_from = None
            return
        _, prices = await priced(self.session, budget_id, [item])
        item.mark_from = prices[item.id]

    async def _rows(
        self, budget_id: uuid.UUID, items: list[WishlistItem], today: date
    ) -> list[dict[str, Any]]:
        """Every item as served, with the facts the server decides: its
        envelope, the priority it shares one with, its cool-off and the
        price seen. `items` may be a subset; the priorities it is compared
        with are always the whole list."""
        if not items:
            return []
        everything = await live_items(self.session, budget_id)
        envelopes = await self._envelopes(everything, today)
        tags = await self._tag_ids([i.id for i in items])
        seen, prices = await priced(self.session, budget_id, everything)
        linked = await self._transactions(
            budget_id, [i.transaction_id for i in items if i.transaction_id]
        )
        shares = [_share_input(i, prices[i.id]) for i in everything]
        out = []
        for item in items:
            envelope = envelopes.get(item.category_id) if item.category_id else None
            share = priority_share(
                _share_input(item, prices[item.id]),
                shares,
                envelope["available"] if envelope else None,
            )
            readings = seen.get(item.id, [])
            mark = item_mark(item, readings, envelope)
            out.append(
                {
                    **_fields(item),
                    "price_now": prices[item.id],
                    "total_now": line_total(prices[item.id], item.quantity),
                    "transaction": linked.get(item.transaction_id) if item.transaction_id else None,
                    "tag_ids": tags.get(item.id, []),
                    "envelope": envelope,
                    "priority_share": share.__dict__ if share else None,
                    "cooling": cooling_state(item.cooling_until, today).__dict__,
                    "price_seen": trail_of(readings),
                    "ending": _ending(item),
                    "mark": {
                        "reached": mark.reached,
                        "reached_at": mark.reached_at,
                        # Only to someone the item is theirs to be told
                        # about: see `mark_is_for`.
                        "for_viewer": mark_is_for(self.viewer, item.owner_user_id),
                    },
                }
            )
        return out

    async def _envelopes(
        self, items: list[WishlistItem], today: date
    ) -> dict[uuid.UUID, dict[str, Any]]:
        """The envelopes the items name, as the budget page reads them this
        month. A category deleted since is absent — the item reads "No
        envelope" (its FK is SET NULL for a hard delete; a soft one leaves
        the id, and this is what reads it as gone)."""
        ids = {i.category_id for i in items if i.category_id is not None}
        if not ids:
            return {}
        rows = await self.session.execute(
            select(Category.id, Category.name).where(
                Category.id.in_(ids),
                Category.is_deleted == False,  # noqa: E712
            )
        )
        month = month_start(today)
        out: dict[uuid.UUID, dict[str, Any]] = {}
        for category_id, name in rows.all():
            balance = await self.budget.get_category_balance(category_id, month)
            out[category_id] = {
                "category_id": category_id,
                "name": name,
                "available": quantize_cents(balance.available),
            }
        return out

    async def _tag_ids(self, item_ids: list[uuid.UUID]) -> dict[uuid.UUID, list[uuid.UUID]]:
        if not item_ids:
            return {}
        rows = await self.session.execute(
            select(wishlist_item_tags.c.wish_id, wishlist_item_tags.c.tag_id)
            .join(WishlistTag, WishlistTag.id == wishlist_item_tags.c.tag_id)
            .where(wishlist_item_tags.c.wish_id.in_(item_ids), ~WishlistTag.is_deleted)
            .order_by(func.lower(WishlistTag.name))
        )
        out: dict[uuid.UUID, list[uuid.UUID]] = {}
        for wish_id, tag_id in rows.all():
            out.setdefault(wish_id, []).append(tag_id)
        return out

    async def item_out(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, today: date | None = None
    ) -> dict[str, Any]:
        item = await self.get_item(budget_id, item_id)
        [row] = await self._rows(budget_id, [item], recorded_on(None, today))
        return row

    async def get_item(self, budget_id: uuid.UUID, item_id: uuid.UUID) -> WishlistItem:
        """A live item of this budget, or NotFoundError."""
        item = await self.session.get(WishlistItem, item_id)
        if item is None or item.budget_id != budget_id or item.is_deleted:
            raise NotFoundError("Wishlist item", str(item_id))
        return item

    # ── checks ───────────────────────────────────────────────────────────────

    async def _checked_owner(
        self, budget_id: uuid.UUID, user_id: uuid.UUID | None
    ) -> uuid.UUID | None:
        """An item belongs to someone who can use this budget, or to the
        household (None)."""
        if user_id is None:
            return None
        member = await self.session.get(BudgetMember, (budget_id, user_id))
        if member is None:
            raise InvariantViolation("An item can belong only to someone who uses this budget.")
        return user_id

    async def _checked_category(
        self, budget_id: uuid.UUID, category_id: uuid.UUID | None
    ) -> uuid.UUID | None:
        """The envelope an item may name as the one it would come out of.

        `IS_ASSIGNABLE` is the shared rule — the same one the pickers filter
        on — applied here because the client filtering it was the only thing
        enforcing it. An API or MCP caller could otherwise name an income
        category or a card's set-aside, and the list would then read a
        card's money as able to pay for a bicycle.
        """
        if category_id is None:
            return None
        category = await self.session.get(Category, category_id)
        if category is None or category.budget_id != budget_id or category.is_deleted:
            raise NotFoundError("Category", str(category_id))
        offerable = await self.session.scalar(
            select(Category.id)
            .join(CategoryGroup, Category.category_group_id == CategoryGroup.id)
            .where(Category.id == category_id, IS_ASSIGNABLE)
        )
        if offerable is None:
            raise InvariantViolation(
                f"'{category.name}' is not an envelope you budget into — pick another"
            )
        return category.id

    async def _checked_tags(
        self, budget_id: uuid.UUID, tag_ids: list[uuid.UUID]
    ) -> list[uuid.UUID]:
        wanted = sorted(set(tag_ids), key=str)
        if not wanted:
            return []
        found = set(
            (
                await self.session.execute(
                    select(WishlistTag.id).where(
                        WishlistTag.id.in_(wanted),
                        WishlistTag.budget_id == budget_id,
                        ~WishlistTag.is_deleted,
                    )
                )
            ).scalars()
        )
        missing = [t for t in wanted if t not in found]
        if missing:
            raise NotFoundError("Wishlist tag", str(missing[0]))
        return wanted

    # ── items ────────────────────────────────────────────────────────────────

    async def create(
        self,
        budget_id: uuid.UUID,
        data: dict[str, Any],
        *,
        added_by: uuid.UUID | None = None,
        picture: bytes | None = None,
    ) -> dict[str, Any]:
        """A new item, cooling off from today. It is the household's unless
        ``data`` names a member in ``owner_user_id``: an item belongs to one
        person only when it is theirs, so the household is the default — for
        the form, the chat and MCP alike. ``added_by`` is who the change log
        says added it. ``picture`` is its photo, kept with it in the one
        recorded change. Touches nothing in the budget."""
        await self.require_enabled(budget_id)
        owner = await self._checked_owner(budget_id, data.get("owner_user_id"))
        # The person's today, not the server's: the day the item was added,
        # which every later "N days after added" edit counts from.
        added = recorded_on(None, data.get("client_today"))
        cooling_days = data.get("cooling_days")
        if cooling_days is None:
            cooling_days = (await self.settings(budget_id))["cooling_days"]
        category_id = await self._checked_category(budget_id, data.get("category_id"))
        tag_ids = await self._checked_tags(budget_id, data.get("tag_ids") or [])
        cadence = data.get("check_cadence") or "off"
        url = _blank_none(data.get("url"))
        _refuse_link(url)

        item_id = uuid.uuid4()
        # Before the row: the file is named after the item, and a picture
        # that cannot be read refuses the add rather than half-making it.
        picture_path = (
            await self.pictures.store(budget_id, item_id, picture) if picture is not None else None
        )
        with self.changes.batch() as batch_id:
            item = WishlistItem(
                id=item_id,
                budget_id=budget_id,
                picture_path=picture_path,
                name=data["name"].strip(),
                vendor=_blank_none(data.get("vendor")),
                owner_user_id=owner,
                url=url,
                notes=data.get("notes"),
                wait_reason=_blank_none(data.get("wait_reason")),
                price=quantize_cents(Decimal(data.get("price") or 0)),
                quantity=_checked_quantity(data.get("quantity")),
                category_id=category_id,
                status="wanted",
                added_on=added,
                cooling_until=cooling_until_for(added, cooling_days),
                cooling_days=max(0, cooling_days),
                check_cadence=cadence,
                next_check_on=first_check_on(cadence, today_server_local()),
                mark_kind=data.get("mark_kind") or "none",
                mark_value=data.get("mark_value"),
            )
            _drop_mark_without_envelope(item)
            await self._restart_mark(budget_id, item)
            self.session.add(item)
            await self.session.flush()
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_item",
                entity_id=item.id,
                action="create",
                after=snapshot("wishlist_item", item),
            )
            if tag_ids:
                await self._set_tags(budget_id, item, tag_ids)
            if data.get("is_priority"):
                await self._prioritise(budget_id, item, True)
        out = await self.item_out(budget_id, item.id, added)
        # For a picture chosen in the add form, sent once the item exists:
        # it joins this batch, so the add undoes as one (`set_picture`).
        out["change_batch"] = batch_id
        return out

    async def add_said(
        self,
        budget_id: uuid.UUID,
        said: SaidWish,
        *,
        by: uuid.UUID | None,
        today: date | None,
    ) -> dict[str, Any]:
        """Add an item asked for in words: the one path the chat and the MCP
        both take, so neither is a copy of the other.

        Through `create`, the form's own path: it is the household's, cooling off from
        `today` (their day; the server's when None), recorded in the change
        log as `by`'s, and nothing in the budget is touched. Tags are matched
        by name (`tags_named`); a name not on the list is ignored, never
        made, and returned in ``unknown_tags`` so the reply can say so.
        Words too long are refused (`words_error`), never cut.
        """
        problem = words_error(
            name=said.name,
            vendor=said.vendor,
            wait_reason=said.wait_reason,
            url=said.url,
            notes=said.notes,
        )
        if problem:
            raise InvariantViolation(problem)
        tags = tags_named(
            said.tags, [(t["id"], t["name"]) for t in await self.list_tags(budget_id)]
        )
        self.changes.actor_user_id = by
        item = await self.create(
            budget_id,
            {
                "name": said.name,
                "price": said.price,
                "vendor": said.vendor,
                "tag_ids": tags.ids,
                "cooling_days": said.cooling_days,
                "wait_reason": said.wait_reason,
                "url": said.url,
                "notes": said.notes,
                "client_today": today,
            },
            added_by=by,
        )
        return {"item": item, "tags": tags.names, "unknown_tags": tags.unknown}

    async def update(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        data: dict[str, Any],
        *,
        picture: bytes | None = None,
    ) -> dict[str, Any]:
        """Edit what the form edits. Status moves through its own endpoints
        (bought, let go, put back), so an edit never ends an item. The
        priority moves only when `is_priority` is sent, in the same batch. A new
        ``picture`` replaces the old in the same recorded change."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        if "url" in data:
            _refuse_link(_blank_none(data["url"]))
        day = recorded_on(None, data.get("client_today"))
        before = snapshot("wishlist_item", item)
        if picture is not None:
            replaced = item.picture_path
            item.picture_path = await self.pictures.store(budget_id, item.id, picture)
            self.pictures.retire(replaced)

        with self.changes.batch():
            mark_before = (item.mark_kind, item.mark_value)
            cadence_before = item.check_cadence
            _apply_words(item, data)
            if "category_id" in data:
                if data["category_id"] != item.category_id:
                    item.category_id = await self._checked_category(budget_id, data["category_id"])
            # After the envelope, in the same record: clearing the envelope
            # clears the mark with it, and ⌘Z restores both.
            _drop_mark_without_envelope(item)
            if (item.mark_kind, item.mark_value) != mark_before:
                await self._restart_mark(budget_id, item)
            if item.check_cadence != cadence_before:
                item.next_check_on = first_check_on(item.check_cadence, today_server_local())
            if "owner_user_id" in data and data["owner_user_id"] != item.owner_user_id:
                # Checked only when it changes: an item kept by someone who
                # has since left still saves its other edits.
                item.owner_user_id = await self._checked_owner(budget_id, data["owner_user_id"])
                if item.is_priority:
                    # A priority is its owner's; it does not travel with the
                    # item to someone who may already have one.
                    item.is_priority = False
            await self.session.flush()
            await self._record_update(budget_id, item, before)
            if data.get("tag_ids") is not None:
                await self._set_tags(
                    budget_id, item, await self._checked_tags(budget_id, data["tag_ids"])
                )
            if data.get("is_priority") is not None:
                # After the owner: a priority is taken among its new owner's.
                await self._prioritise(budget_id, item, data["is_priority"])
        return await self.item_out(budget_id, item.id, day)

    async def _record_update(
        self, budget_id: uuid.UUID, item: WishlistItem, before: dict[str, Any]
    ) -> None:
        after = snapshot("wishlist_item", item)
        # `snapshots_match` returns the fields that DIFFER: non-empty means
        # something changed, and only then is there an edit to record.
        if snapshots_match(after, before):
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_item",
                entity_id=item.id,
                action="update",
                before=before,
                after=after,
            )

    async def delete(self, budget_id: uuid.UUID, item_id: uuid.UUID) -> None:
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        # Soft, never session.delete: a hard-deleted row is beyond undo's
        # reach — the flag is what lets ⌘Z bring the item back exactly.
        before = snapshot("wishlist_item", item)
        item.is_deleted = True
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_item",
            entity_id=item.id,
            action="delete",
            before=before,
        )

    async def bought(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        *,
        on: date,
        paid: Decimal | None,
        quantity: int | None = None,
        transaction_id: uuid.UUID | None = None,
        today: date | None = None,
    ) -> dict[str, Any]:
        """`quantity` of it were bought on `on`, for `paid` all together if
        they said, as the register's `transaction_id` if they linked one.

        All of them (or `quantity` not said) ends the item as bought. Fewer
        is a partial purchase: a bought row is split off for those — its own
        date, price paid and link, pointing back by `bought_from_id` — and
        the item stays wanted for the rest, keeping its priority and its
        cool-off. One batch, so ⌘Z takes the purchase back whole.

        Nothing reaches the register. A linked transaction is only pointed
        at: it is never written, and its category, amount and memo stay as
        they were."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        day = recorded_on(None, today)
        if item.status != "wanted":
            raise InvariantViolation("Only an item still wanted can be marked bought")
        try:
            check_bought_on(on, added_on(item.added_on, item.created_at), day)
            taken = check_bought_quantity(quantity, item.quantity)
        except ValueError as exc:
            raise InvariantViolation(str(exc)) from exc
        link = await self._checked_transaction(budget_id, transaction_id)
        price_paid = quantize_cents(paid) if paid is not None else None
        if taken == item.quantity:
            before = snapshot("wishlist_item", item)
            item.status = "bought"
            item.bought_on = on
            item.paid = price_paid
            item.transaction_id = link
            item.is_priority = False
            await self.session.flush()
            await self._record_update(budget_id, item, before)
            return await self.item_out(budget_id, item.id, day)

        # The split row has no price readings of its own (they are keyed by
        # the item it came from), so it takes the last price seen: buying
        # some and buying all then read the same price.
        _, prices = await priced(self.session, budget_id, [item])
        with self.changes.batch():
            purchase = WishlistItem(
                id=uuid.uuid4(),
                budget_id=budget_id,
                name=item.name,
                vendor=item.vendor,
                owner_user_id=item.owner_user_id,
                url=item.url,
                notes=item.notes,
                wait_reason=item.wait_reason,
                price=prices[item.id],
                quantity=taken,
                category_id=item.category_id,
                # The file is shared, never copied: pictures are retired,
                # not deleted, so either row going leaves the other's.
                picture_path=item.picture_path,
                status="bought",
                added_on=item.added_on,
                cooling_until=item.cooling_until,
                cooling_days=item.cooling_days,
                bought_on=on,
                paid=price_paid,
                transaction_id=link,
                bought_from_id=item.id,
                check_cadence="off",
                mark_kind="none",
            )
            self.session.add(purchase)
            await self.session.flush()
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_item",
                entity_id=purchase.id,
                action="create",
                after=snapshot("wishlist_item", purchase),
            )
            tags = (await self._tag_ids([item.id])).get(item.id, [])
            if tags:
                await self._set_tags(budget_id, purchase, tags)
            before = snapshot("wishlist_item", item)
            item.quantity -= taken
            await self.session.flush()
            await self._record_update(budget_id, item, before)
        return await self.item_out(budget_id, purchase.id, day)

    async def _checked_transaction(
        self, budget_id: uuid.UUID, transaction_id: uuid.UUID | None
    ) -> uuid.UUID | None:
        """A live register row of this budget a purchase may point at."""
        if transaction_id is None:
            return None
        found = await self.session.scalar(
            select(Transaction.id).where(
                Transaction.id == transaction_id,
                Transaction.budget_id == budget_id,
                NOT_DELETED,
            )
        )
        if found is None:
            raise NotFoundError("Transaction", str(transaction_id))
        return found

    async def _transactions(
        self, budget_id: uuid.UUID, ids: list[uuid.UUID]
    ) -> dict[uuid.UUID, dict[str, Any]]:
        """The linked register rows, as a purchase shows them. A deleted one
        is absent and the purchase reads as unlinked."""
        if not ids:
            return {}
        rows = await self.session.execute(
            select(
                Transaction.id,
                Transaction.account_id,
                Transaction.date,
                Transaction.amount,
                Payee.name,
                Account.name,
            )
            .join(Account, Account.id == Transaction.account_id)
            .outerjoin(Payee, Payee.id == Transaction.payee_id)
            .where(Transaction.id.in_(set(ids)), Transaction.budget_id == budget_id, NOT_DELETED)
        )
        return {
            tid: {
                "id": tid,
                "account_id": account_id,
                "on": on,
                "amount": quantize_cents(amount),
                "payee": payee,
                "account": account,
            }
            for tid, account_id, on, amount, payee, account in rows.all()
        }

    async def purchase_candidates(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        *,
        on: date,
        quantity: int | None,
        query: str | None = None,
    ) -> list[dict[str, Any]]:
        """Register spending this purchase might be. Without `query`, the
        likeliest few around `on` (`rank_purchase_candidates`); with one,
        the newest spending whose payee or memo holds it, any date — the
        dialog's "Search the register…"."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        try:
            taken = check_bought_quantity(quantity, item.quantity)
        except ValueError as exc:
            raise InvariantViolation(str(exc)) from exc
        base = (
            select(Transaction.id, Transaction.date, Transaction.amount, Payee.name)
            .outerjoin(Payee, Payee.id == Transaction.payee_id)
            .where(Transaction.budget_id == budget_id, MATCHABLE_ROW, OUTFLOW_ROW)
        )
        if query and query.strip():
            needle = f"%{query.strip()}%"
            rows = await self.session.execute(
                base.where(or_(Payee.name.ilike(needle), Transaction.memo.ilike(needle)))
                .order_by(Transaction.date.desc(), Transaction.id)
                .limit(SEARCH_LIMIT)
            )
            ids = [r[0] for r in rows.all()]
        else:
            window = timedelta(days=CANDIDATE_WINDOW_DAYS)
            rows = await self.session.execute(
                base.where(Transaction.date.between(on - window, on + window))
            )
            _, prices = await priced(self.session, budget_id, [item])
            ids = rank_purchase_candidates(
                [
                    CandidateInput(id=tid, on=day, amount=-amount, payee=payee)
                    for tid, day, amount, payee in rows.all()
                ],
                on=on,
                expected=line_total(prices[item.id], taken),
                vendor=item.vendor,
            )
        found = await self._transactions(budget_id, ids)
        return [found[i] for i in ids if i in found]

    async def let_go(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        *,
        reason: str | None,
        today: date | None = None,
    ) -> dict[str, Any]:
        """Let it go today — money wanted and not spent."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        day = recorded_on(None, today)
        if item.status != "wanted":
            raise InvariantViolation("Only an item still wanted can be let go")
        before = snapshot("wishlist_item", item)
        item.status = "let_go"
        item.let_go_on = day
        item.let_go_reason = _blank_none(reason)
        item.is_priority = False
        await self.session.flush()
        await self._record_update(budget_id, item, before)
        return await self.item_out(budget_id, item.id, day)

    async def put_back(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, *, today: date | None = None
    ) -> dict[str, Any]:
        """Back on the list as if just added today: `added_on` moves to
        today and a fresh cool-off of its original length starts
        (`put_back_cooling`). ⌘Z restores the first date with the rest."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        day = recorded_on(None, today)
        if item.status != "let_go":
            raise InvariantViolation("Only an item that was let go can be put back")
        before = snapshot("wishlist_item", item)
        # The stored length, untouched: putting back again never grows it.
        item.added_on = day
        item.cooling_until = put_back_cooling(item.cooling_days, day)
        item.status = "wanted"
        item.let_go_on = None
        item.let_go_reason = None
        await self.session.flush()
        await self._record_update(budget_id, item, before)
        return await self.item_out(budget_id, item.id, day)

    async def set_priority(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, *, on: bool, today: date | None = None
    ) -> dict[str, Any]:
        """Make this its owner's priority, or stop it being one.

        Each owner has one — the household counting as an owner of its own
        (`uq_wishlist_priority_per_owner`). Setting a new one replaces the
        old, and the answer names the one it took over from so the page can
        say so. One batch: ⌘Z puts both back.
        """
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        day = recorded_on(None, today)
        replaced = await self._prioritise(budget_id, item, on)
        return {
            "item": await self.item_out(budget_id, item.id, day),
            "replaced": (
                await self.item_out(budget_id, replaced.id, day) if replaced is not None else None
            ),
        }

    async def _prioritise(
        self, budget_id: uuid.UUID, item: WishlistItem, on: bool
    ) -> WishlistItem | None:
        """Make `item` its owner's priority, or stop it being one, in one
        batch — joining the caller's when it has one, so an add or an edit
        that also takes the priority undoes as one. Returns the item it took
        over from."""
        replaced: WishlistItem | None = None
        with self.changes.batch():
            if on and not item.is_priority:
                if item.status != "wanted":
                    raise InvariantViolation("Only an item still wanted can be a priority")
                owner = (
                    WishlistItem.owner_user_id.is_(None)
                    if item.owner_user_id is None
                    else WishlistItem.owner_user_id == item.owner_user_id
                )
                replaced = (
                    await self.session.execute(
                        select(WishlistItem).where(
                            WishlistItem.budget_id == budget_id,
                            owner,
                            WishlistItem.is_priority,
                            WishlistItem.status == "wanted",
                            ~WishlistItem.is_deleted,
                            WishlistItem.id != item.id,
                        )
                    )
                ).scalar_one_or_none()
                if replaced is not None:
                    previous = snapshot("wishlist_item", replaced)
                    replaced.is_priority = False
                    # Before the new one is set: the index would refuse two.
                    await self.session.flush()
                    await self._record_update(budget_id, replaced, previous)
            if on != item.is_priority:
                before = snapshot("wishlist_item", item)
                item.is_priority = on
                await self.session.flush()
                await self._record_update(budget_id, item, before)
        return replaced

    async def set_picture(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        content: bytes | None,
        today: date | None = None,
        *,
        join_batch: uuid.UUID | None = None,
    ) -> dict[str, Any]:
        """Give the item this picture, or none. Recorded like any edit: the
        old file stays on disk (`WishlistPictures.retire`), so ⌘Z puts it
        back by name.

        `join_batch` is the add's own batch (`create`'s `change_batch`): a
        picture chosen in the add form is sent once the item exists, and
        joining keeps "add it, with this picture" one undo. Only that item's
        add can be joined, and only while it is still the newest change in
        the budget: undo is LIFO over the log, so a picture joining an add
        that something else has landed after would make ⌘Z take back the
        add and its picture around that later change. Then the picture is
        recorded as its own change."""
        await self.require_enabled(budget_id)
        item = await self.get_item(budget_id, item_id)
        joined: uuid.UUID | None = None
        if join_batch is not None:
            await self._check_own_add(budget_id, item_id, join_batch)
            if await self._newest_batch(budget_id) == join_batch:
                joined = join_batch
        if content is None and item.picture_path is None:
            return await self.item_out(budget_id, item.id, today)
        before = snapshot("wishlist_item", item)
        replaced = item.picture_path
        item.picture_path = (
            await self.pictures.store(budget_id, item.id, content) if content is not None else None
        )
        self.pictures.retire(replaced)
        with self.changes.batch(joined):
            await self.session.flush()
            await self._record_update(budget_id, item, before)
        return await self.item_out(budget_id, item.id, today)

    async def _check_own_add(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, batch_id: uuid.UUID
    ) -> None:
        added = await self.session.scalar(
            select(func.count())
            .select_from(ChangeLog)
            .where(
                ChangeLog.budget_id == budget_id,
                ChangeLog.batch_id == batch_id,
                ChangeLog.entity_type == "wishlist_item",
                ChangeLog.entity_id == item_id,
                ChangeLog.action == "create",
                ChangeLog.undone_at.is_(None),
            )
        )
        if not added:
            raise InvariantViolation("A picture can only join the add of its own item.")

    async def _newest_batch(self, budget_id: uuid.UUID) -> uuid.UUID | None:
        """The batch of the budget's newest change not undone — what ⌘Z
        would take back first."""
        return await self.session.scalar(
            select(ChangeLog.batch_id)
            .where(ChangeLog.budget_id == budget_id, ChangeLog.undone_at.is_(None))
            .order_by(ChangeLog.seq.desc())
            .limit(1)
        )

    async def ending_preview(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        *,
        outcome: str,
        on: date | None,
        today: date | None = None,
        window: Range = "year",
        quantity: int | None = None,
    ) -> dict[str, Any]:
        """How the item would end, and the figures with it so, without
        ending it (`ending_preview`): what the Bought and Let go dialogs say
        as the day is chosen. Let go is always today. Writes nothing.

        For Bought, `quantity` is how many (all when not said), and
        ``price_of_these`` what that many cost at today's price — what the
        dialog offers as paid, multiplied here so it is `line_total`'s."""
        item = await self.get_item(budget_id, item_id)
        day = recorded_on(None, today)
        items = await live_items(self.session, budget_id)
        _, prices = await priced(self.session, budget_id, items)
        try:
            taken = (
                check_bought_quantity(quantity, item.quantity)
                if outcome == "bought"
                else item.quantity
            )
            these = line_total(prices[item.id], taken)
            preview = ending_preview(
                replace(figure_input(item, prices[item.id]), price=these),
                [figure_input(i, prices[i.id]) for i in items],
                outcome="bought" if outcome == "bought" else "let_go",
                on=(on or day) if outcome == "bought" else day,
                window=window,
                today=day,
            )
        except ValueError as exc:
            raise InvariantViolation(str(exc)) from exc
        return {
            "ending": asdict(preview.ending),
            "figures": {"range": window, **asdict(preview.figures)},
            "in_window": preview.in_window,
            "price_of_these": these,
        }

    async def noticed(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        viewer: uuid.UUID,
        today: date | None = None,
    ) -> None:
        """`viewer` opened the item: stamp their own `wishlist_mark_seen`,
        which clears their menu dot for the reading that reached its mark.

        Only for someone the item is for — its owner, or any member for a
        household item. Sam opening Jane's item must not clear Jane's dot,
        and Jane opening a household item leaves Sam's alone.

        And only while its mark is reached (`today`'s envelope balance). The
        reading that reached it may be older than the open: a price at the
        mark with the envelope short is not reached, and funding the
        envelope later reaches it by that older reading. Stamped at the open,
        the dot would never show for it. Not recorded — see the module."""
        item = await self.get_item(budget_id, item_id)
        if not mark_is_for(viewer, item.owner_user_id):
            return
        marks = await self._marks(budget_id, [item], recorded_on(None, today))
        if not marks[item.id].reached:
            return
        now = datetime.now(UTC)
        await self.session.execute(
            pg_insert(wishlist_mark_seen)
            .values(wish_id=item.id, user_id=viewer, seen_at=now)
            .on_conflict_do_update(index_elements=["wish_id", "user_id"], set_={"seen_at": now})
        )
        await self.session.flush()

    async def similar(
        self, budget_id: uuid.UUID, data: dict[str, Any], today: date | None = None
    ) -> list[dict[str, Any]]:
        """Items still wanted that look like what is being added
        (`similar_items`): the same link, or a close name."""
        url = data.get("url")
        name = (data.get("name") or "").strip()
        if not name and not url:
            return []
        items = await live_items(self.session, budget_id)
        matches = similar_items(
            name=name,
            vendor=data.get("vendor"),
            link_key=web.link_key(url) if url else None,
            items=[
                SimilarInput(
                    id=i.id,
                    name=i.name,
                    vendor=i.vendor,
                    link_key=web.link_key(i.url) if i.url else None,
                    status=i.status,
                )
                for i in items
            ],
            exclude=data.get("exclude_id"),
        )
        by_id = {i.id: i for i in items}
        rows = {
            r["id"]: r
            for r in await self._rows(
                budget_id, [by_id[m.id] for m in matches], recorded_on(None, today)
            )
        }
        return [{"item": rows[m.id], "reason": m.reason} for m in matches]

    async def attention(
        self, budget_id: uuid.UUID, viewer: uuid.UUID, today: date | None = None
    ) -> bool:
        """Whether the menu shows a dot beside Wishlist for `viewer`
        (`dot_visible_to`). Off when the wishlist is."""
        if not await self.enabled(budget_id):
            return False
        items = [
            i
            for i in await live_items(self.session, budget_id)
            if i.status == "wanted" and i.mark_kind != "none"
        ]
        if not items:
            return False
        marks = await self._marks(budget_id, items, recorded_on(None, today))
        opened_rows = await self.session.execute(
            select(wishlist_mark_seen.c.wish_id, wishlist_mark_seen.c.seen_at).where(
                wishlist_mark_seen.c.user_id == viewer,
                wishlist_mark_seen.c.wish_id.in_([i.id for i in items]),
            )
        )
        opened = {wish_id: seen_at for wish_id, seen_at in opened_rows}
        rows = []
        for item in items:
            mark = marks[item.id]
            rows.append(
                DotInput(
                    status=item.status,
                    owner_user_id=item.owner_user_id,
                    reached=mark.reached,
                    reached_at=mark.reached_at,
                    seen_at=opened.get(item.id),
                )
            )
        return dot_visible_to(viewer, rows)

    async def _marks(
        self, budget_id: uuid.UUID, items: list[WishlistItem], today: date
    ) -> dict[uuid.UUID, MarkState]:
        """Each item's mark (`item_mark`) against `today`'s envelope
        balances: what the menu dot reads, and what an open is judged by."""
        envelopes = await self._envelopes(items, today)
        seen = await PageSnapshotService(self.session).for_wishes(
            budget_id, [(i.id, i.url) for i in items]
        )
        return {
            i.id: item_mark(
                i,
                seen.get(i.id, []),
                envelopes.get(i.category_id) if i.category_id else None,
            )
            for i in items
        }

    # ── an item's tags ───────────────────────────────────────────────────────

    async def _current_tags(self, item_id: uuid.UUID) -> list[str]:
        rows = await self.session.execute(
            select(wishlist_item_tags.c.tag_id).where(wishlist_item_tags.c.wish_id == item_id)
        )
        return sorted(str(t) for t in rows.scalars())

    async def _set_tags(
        self, budget_id: uuid.UUID, item: WishlistItem, tag_ids: list[uuid.UUID]
    ) -> None:
        """Replace an item's tags, recorded as a `wishlist_item_tags`
        membership change (`_tag_ids` per side) so ⌘Z restores the set."""
        before = await self._current_tags(item.id)
        after = sorted(str(t) for t in tag_ids)
        if before == after:
            return
        await self.session.execute(
            delete(wishlist_item_tags).where(wishlist_item_tags.c.wish_id == item.id)
        )
        for tag_id in tag_ids:
            await self.session.execute(
                insert(wishlist_item_tags).values(wish_id=item.id, tag_id=tag_id)
            )
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_item_tags",
            entity_id=item.id,
            action="update",
            before={"_tag_ids": before},
            after={"_tag_ids": after},
        )

    # ── tags ─────────────────────────────────────────────────────────────────

    async def list_tags(self, budget_id: uuid.UUID) -> list[dict[str, Any]]:
        """Live tags, by name, each with how many live items carry it in
        each status ("2 wanted · 3 bought")."""
        tags = await self.session.execute(
            select(WishlistTag)
            .where(WishlistTag.budget_id == budget_id, ~WishlistTag.is_deleted)
            .order_by(func.lower(WishlistTag.name), WishlistTag.id)
        )
        counts = await self.session.execute(
            select(wishlist_item_tags.c.tag_id, WishlistItem.status, func.count())
            .join(WishlistItem, WishlistItem.id == wishlist_item_tags.c.wish_id)
            .where(WishlistItem.budget_id == budget_id, ~WishlistItem.is_deleted)
            .group_by(wishlist_item_tags.c.tag_id, WishlistItem.status)
        )
        by_tag: dict[uuid.UUID, dict[str, int]] = {}
        for tag_id, status, n in counts.all():
            by_tag.setdefault(tag_id, {})[status] = int(n)
        out = []
        for tag in tags.scalars().all():
            held = by_tag.get(tag.id, {})
            out.append(
                {
                    "id": tag.id,
                    "name": tag.name,
                    "wanted": held.get("wanted", 0),
                    "bought": held.get("bought", 0),
                    "let_go": held.get("let_go", 0),
                }
            )
        return out

    async def _get_tag(self, budget_id: uuid.UUID, tag_id: uuid.UUID) -> WishlistTag:
        tag = await self.session.get(WishlistTag, tag_id)
        if tag is None or tag.budget_id != budget_id or tag.is_deleted:
            raise NotFoundError("Wishlist tag", str(tag_id))
        return tag

    async def _tag_out(self, budget_id: uuid.UUID, tag_id: uuid.UUID) -> dict[str, Any]:
        for row in await self.list_tags(budget_id):
            if row["id"] == tag_id:
                return row
        raise NotFoundError("Wishlist tag", str(tag_id))

    async def _refuse_taken_name(
        self, budget_id: uuid.UUID, name: str, besides: uuid.UUID | None = None
    ) -> None:
        clash = await self.session.scalar(
            select(WishlistTag.id).where(
                WishlistTag.budget_id == budget_id,
                func.lower(WishlistTag.name) == name.lower(),
                ~WishlistTag.is_deleted,
                *([WishlistTag.id != besides] if besides is not None else []),
            )
        )
        if clash is not None:
            raise InvariantViolation(f'There is already a tag called "{name}"')

    async def create_tag(self, budget_id: uuid.UUID, name: str) -> dict[str, Any]:
        await self.require_enabled(budget_id)
        name = name.strip()
        await self._refuse_taken_name(budget_id, name)
        tag = WishlistTag(budget_id=budget_id, name=name)
        self.session.add(tag)
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_tag",
            entity_id=tag.id,
            action="create",
            after=snapshot("wishlist_tag", tag),
        )
        return await self._tag_out(budget_id, tag.id)

    async def rename_tag(
        self, budget_id: uuid.UUID, tag_id: uuid.UUID, name: str
    ) -> dict[str, Any]:
        await self.require_enabled(budget_id)
        tag = await self._get_tag(budget_id, tag_id)
        name = name.strip()
        await self._refuse_taken_name(budget_id, name, besides=tag.id)
        before = snapshot("wishlist_tag", tag)
        tag.name = name
        await self.session.flush()
        after = snapshot("wishlist_tag", tag)
        if snapshots_match(after, before):
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_tag",
                entity_id=tag.id,
                action="update",
                before=before,
                after=after,
            )
        return await self._tag_out(budget_id, tag.id)

    async def merge_tag(
        self, budget_id: uuid.UUID, tag_id: uuid.UUID, into: uuid.UUID
    ) -> dict[str, Any]:
        """Every item carrying `tag_id` carries `into` instead, and
        `tag_id` is deleted. One batch: ⌘Z splits them again."""
        await self.require_enabled(budget_id)
        if tag_id == into:
            raise InvariantViolation("Pick another tag to merge into")
        source = await self._get_tag(budget_id, tag_id)
        target = await self._get_tag(budget_id, into)
        with self.changes.batch():
            carrying = await self.session.execute(
                select(WishlistItem)
                .join(wishlist_item_tags, wishlist_item_tags.c.wish_id == WishlistItem.id)
                .where(wishlist_item_tags.c.tag_id == source.id, ~WishlistItem.is_deleted)
                .order_by(WishlistItem.created_at, WishlistItem.id)
            )
            for item in carrying.scalars().all():
                held = {uuid.UUID(t) for t in await self._current_tags(item.id)}
                await self._set_tags(
                    budget_id, item, sorted((held - {source.id}) | {target.id}, key=str)
                )
            await self._delete_tag(budget_id, source)
        return await self._tag_out(budget_id, target.id)

    async def delete_tag(self, budget_id: uuid.UUID, tag_id: uuid.UUID) -> None:
        """Take the tag off its items and remove it. The items stay."""
        await self.require_enabled(budget_id)
        await self._delete_tag(budget_id, await self._get_tag(budget_id, tag_id))

    async def _delete_tag(self, budget_id: uuid.UUID, tag: WishlistTag) -> None:
        # `_wish_ids` is undo bookkeeping: exactly the memberships this
        # delete cut, so ⌘Z re-attaches those and no others.
        wish_ids = sorted(
            str(w)
            for w in (
                await self.session.execute(
                    select(wishlist_item_tags.c.wish_id).where(
                        wishlist_item_tags.c.tag_id == tag.id
                    )
                )
            ).scalars()
        )
        before = snapshot("wishlist_tag", tag)
        await self.session.execute(
            delete(wishlist_item_tags).where(wishlist_item_tags.c.tag_id == tag.id)
        )
        tag.is_deleted = True
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_tag",
            entity_id=tag.id,
            action="delete",
            before={**before, "_wish_ids": wish_ids},
        )


def _apply_words(item: WishlistItem, data: dict[str, Any]) -> None:
    """The fields an edit sets as given — everything but the owner, the
    envelope and the tags, which are checked first."""
    if data.get("name") is not None:
        item.name = data["name"].strip()
    for key in ("vendor", "url", "wait_reason"):
        if key in data:
            setattr(item, key, _blank_none(data[key]))
    if "notes" in data:
        item.notes = data["notes"]
    if data.get("price") is not None:
        item.price = quantize_cents(Decimal(data["price"]))
    if data.get("quantity") is not None:
        item.quantity = _checked_quantity(data["quantity"])
    added = added_on(item.added_on, item.created_at)
    if "cooling_until" in data:
        item.cooling_until = data["cooling_until"]
        item.cooling_days = cooling_length(added, item.cooling_until)
    if data.get("cooling_days") is not None:
        # The schema refuses it beside `cooling_until`, so this never
        # overwrites a date sent in the same request.
        days = max(0, int(data["cooling_days"]))
        item.cooling_days = days
        item.cooling_until = cooling_until_for(added, days)
    for key in ("check_cadence", "mark_kind"):
        if data.get(key) is not None:
            setattr(item, key, data[key])
    if "mark_value" in data:
        item.mark_value = data["mark_value"]


def _refuse_link(url: str | None) -> None:
    """The link rule (`link_error`) on the form's path; the chat's and the
    MCP's meet it in `words_error` before they get here."""
    problem = link_error(url)
    if problem:
        raise InvariantViolation(problem)


def _drop_mark_without_envelope(item: WishlistItem) -> None:
    """A price mark needs an envelope: it is reached when the price meets it
    AND the envelope holds that price (`mark_state`), so with no envelope it
    can never be. An item that ends an add or an edit with none keeps no
    mark — the server's rule, whichever path (form, chat, MCP) saved it."""
    if item.category_id is None:
        item.mark_kind = "none"
        item.mark_value = None
        item.mark_from = None


def _blank_none(value: Any) -> Any:
    """Blank is "not given", stored as none rather than ""."""
    if isinstance(value, str):
        return value.strip() or None
    return value


def _checked_quantity(value: Any) -> int:
    """How many are wanted: a whole number, one or more. The schema refuses
    anything else first; this is the service's own word for MCP and chat."""
    try:
        return check_wanted_quantity(None if value is None else int(value))
    except ValueError as exc:
        raise InvariantViolation(str(exc)) from exc


def _share_input(item: WishlistItem, price: Decimal) -> ShareInput:
    return ShareInput(
        id=item.id,
        name=item.name,
        status=item.status,
        is_priority=item.is_priority,
        category_id=item.category_id,
        price=line_total(price, item.quantity),
        owner_user_id=item.owner_user_id,
        added_on=added_on(item.added_on, item.created_at),
    )


def _ending(item: WishlistItem) -> dict[str, Any] | None:
    """How it ended, as the figures count it (`ending_of`); None while wanted.
    The price plays no part in an ending, so the stored one stands in."""
    ending = ending_of(figure_input(item, Decimal(item.price or 0)))
    return None if ending is None else asdict(ending)


def _fields(item: WishlistItem) -> dict[str, Any]:
    """The item's stored fields, as served."""
    return {
        "id": item.id,
        "name": item.name,
        "vendor": item.vendor,
        "owner_user_id": item.owner_user_id,
        "url": item.url,
        "notes": item.notes,
        "wait_reason": item.wait_reason,
        "price": item.price,
        "quantity": item.quantity,
        "bought_from_id": item.bought_from_id,
        "transaction_id": item.transaction_id,
        "status": item.status,
        "is_priority": item.is_priority,
        "added_on": added_on(item.added_on, item.created_at),
        "cooling_until": item.cooling_until,
        "cooling_days": item.cooling_days,
        "bought_on": item.bought_on,
        "paid": item.paid,
        "let_go_on": item.let_go_on,
        "let_go_reason": item.let_go_reason,
        # Changes whenever the picture does (each is a new file), so a client
        # can cache a picture by it.
        "picture_key": PurePosixPath(item.picture_path).stem if item.picture_path else None,
        "check_cadence": item.check_cadence,
        "next_check_on": item.next_check_on,
        "mark_kind": item.mark_kind,
        "mark_value": item.mark_value,
        "mark_from": item.mark_from,
        "last_check_error": item.last_check_error,
        "created_at": item.created_at,
    }
