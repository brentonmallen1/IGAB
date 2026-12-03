"""The wishlist: wishes, projects, and what the budget says about them.

Orchestration only. The rules are in `guide/wishlist.py` (pure) and the
money is the budget's: an envelope's balance comes from
`BudgetService.get_category_balance`, its pace from `TargetService`, and a
wish's own envelope is an ordinary category with a savings goal the budget
page owns from then on. The `wishlist` tag is derived from the wish→envelope
link here and nowhere else.
"""

import uuid
from dataclasses import asdict
from datetime import UTC, date, datetime
from decimal import Decimal
from typing import Any

from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import (
    BudgetMember,
    Category,
    CategoryGroup,
    WishlistItem,
    WishlistProject,
)
from igab.domain.dates import month_start
from igab.domain.drains import drains_total, shape_drains
from igab.domain.exceptions import InvariantViolation, NotFoundError
from igab.domain.money import quantize_cents
from igab.domain.ordering import merge_reorder, renumber
from igab.domain.price_seen import NOTE_MAX as PRICE_NOTE_MAX
from igab.guide.detection import budget_service_from, category_service_from
from igab.guide.repo import GuideRepository, set_state_recorded
from igab.guide.service import DEFAULT_PREFS, PREFS_KEY
from igab.guide.wishlist import (
    DEFAULT_COOLING_DAYS,
    DEFAULT_REVIEW_DAYS,
    MAX_COOLING_DAYS,
    MAX_REVIEW_DAYS,
    MIN_REVIEW_DAYS,
    PRIORITY_LIMIT,
    STILL_WANTED_MONTHS,
    WAIT_REASON_MAX,
    Funding,
    ProjectInput,
    Reach,
    WishInput,
    added_on,
    affirmed_on,
    cooling_until_for,
    could_be_unsettled,
    drain_impact,
    effective_category,
    is_cooling,
    project_summary,
    reach_for,
    review_due,
    still_wanted,
    trailing_average,
    unsettled,
)
from igab.repositories.budget_move_repo import BudgetMoveRepository
from igab.repositories.category_filters import IS_ASSIGNABLE, NOT_ARCHIVED_ANYWHERE
from igab.repositories.category_repo import (
    BudgetAssignmentRepository,
    CategoryGroupRepository,
    CategoryRepository,
)
from igab.repositories.tag_repo import TagRepository, seed_system_tags
from igab.repositories.target_repo import TargetRepository
from igab.services.budget_service import BudgetService
from igab.services.change_log import ChangeRecorder, snapshot, snapshots_match
from igab.services.page_snapshots import PageSnapshotService, trail_of
from igab.services.target_service import TargetService
from igab.utils.clock import recorded_on

SETTINGS_KEY = "wishlist"
DEFAULT_SETTINGS: dict[str, int] = {
    "cooling_days": DEFAULT_COOLING_DAYS,
    "review_after_days": DEFAULT_REVIEW_DAYS,
}
STATUSES = ("open", "done", "dropped")


async def wishlist_settings(session: AsyncSession, budget_id: uuid.UUID) -> dict[str, int]:
    """The wishlist's settings, defaults filled in. A function rather than
    only the service's method so the Wishlist report can read the person's
    waiting period without building the whole service."""
    stored = (await GuideRepository(session).state(budget_id)).get(SETTINGS_KEY, {})
    return {
        **DEFAULT_SETTINGS,
        **{k: int(v) for k, v in stored.items() if k in DEFAULT_SETTINGS},
    }


class WishlistService:
    def __init__(
        self,
        session: AsyncSession,
        *,
        budget_service: BudgetService | None = None,
        target_service: TargetService | None = None,
    ) -> None:
        self.session = session
        self.budget = budget_service or budget_service_from(session)
        self.targets = target_service or TargetService(TargetRepository(session))
        self.categories = CategoryRepository(session)
        self.groups = CategoryGroupRepository(session)
        self.tags = TagRepository(session)
        self.assignments = BudgetAssignmentRepository(session)
        self.moves = BudgetMoveRepository(session)
        self.guide = GuideRepository(session)
        # Every mutation below records — the global undo is LIFO over the
        # change log, and this domain being invisible to it meant ⌘Z after a
        # wish delete silently reverted something older and unrelated.
        self.changes = ChangeRecorder(session)

    # ── switches and settings ────────────────────────────────────────────────

    async def enabled(self, budget_id: uuid.UUID) -> bool:
        prefs = (await self.guide.state(budget_id)).get(PREFS_KEY, {})
        return bool(prefs.get("wishlist", DEFAULT_PREFS["wishlist"]))

    async def _require_enabled(self, budget_id: uuid.UUID) -> None:
        if not await self.enabled(budget_id):
            raise InvariantViolation("The wishlist is switched off for this budget")

    async def settings(self, budget_id: uuid.UUID) -> dict[str, int]:
        return await wishlist_settings(self.session, budget_id)

    async def set_settings(self, budget_id: uuid.UUID, changes: dict[str, int]) -> dict[str, int]:
        merged = {**(await self.settings(budget_id)), **changes}
        await set_state_recorded(self.guide, self.changes, budget_id, SETTINGS_KEY, merged)
        return merged

    async def ensure_group(self, budget_id: uuid.UUID) -> CategoryGroup:
        return await self.groups.ensure_system_group(budget_id, "wishlist")

    # ── reading ──────────────────────────────────────────────────────────────

    async def overview(self, budget_id: uuid.UUID, today: date | None = None) -> dict[str, Any]:
        # Everything served off this — cooling, review-due, reach dates, the
        # drains month — is keyed to a day. The caller's, when the browser
        # sent one; never the server's local clock, which is already tomorrow
        # every evening west of UTC.
        today = recorded_on(None, today)
        if not await self.enabled(budget_id):
            return {
                "enabled": False,
                "items": [],
                "history": [],
                "projects": [],
                "still_wanted": {"count": 0, "of": 0, "months": STILL_WANTED_MONTHS},
                "review_due_count": 0,
                "settings": await self.settings(budget_id),
                "priority_limit": PRIORITY_LIMIT,
                "max_cooling_days": MAX_COOLING_DAYS,
                "max_wait_reason": WAIT_REASON_MAX,
                "max_price_note": PRICE_NOTE_MAX,
                "min_review_days": MIN_REVIEW_DAYS,
                "max_review_days": MAX_REVIEW_DAYS,
                "drains": None,
            }
        await self.ensure_group(budget_id)
        return await self._build(budget_id, today)

    async def _build(self, budget_id: uuid.UUID, today: date) -> dict[str, Any]:
        settings = await self.settings(budget_id)
        projects = await self._projects(budget_id)
        items = await self._items(budget_id)
        all_categories = await self.categories.get_all(budget_id, include_archived=True)
        names = {c.id: c.name for c in all_categories}
        # An archived envelope is settled by definition (archiving refuses
        # while a balance remains), so it never raises the question below.
        # "Archived" means the category's own flag OR its group's:
        # `archive_group` deliberately leaves the categories' flags alone, so
        # reading `c.is_archived` here offered to settle envelopes in a
        # Wishlist group the user had already hidden from the budget page.
        live = await self._live_category_ids(budget_id)
        project_inputs = {p.id: ProjectInput(id=p.id, category_id=p.category_id) for p in projects}
        wish_inputs = [self._input(i) for i in items]

        envelopes: set[uuid.UUID] = set()
        for w in wish_inputs:
            if w.status != "open":
                continue
            envelope = effective_category(w, project_inputs)
            if envelope is not None and envelope in names:
                envelopes.add(envelope)
        funding: dict[uuid.UUID, Funding] = {e: await self._funding(e, today) for e in envelopes}
        reach = reach_for(wish_inputs, project_inputs, funding, today)
        targets = {
            t.category_id: t
            for t in await self.targets.repo.get_by_category_ids(
                [i.category_id for i in items if i.owns_envelope and i.category_id]
            )
        }

        settlements = await self._settlements(items, targets, names, live, today)

        out_items = [
            self._item_out(i, project_inputs, names, reach, targets, settings, settlements, today)
            for i in items
        ]
        # What each wish's page said when someone read it: one query for all.
        seen = await PageSnapshotService(self.session).for_wishes(
            budget_id, [(i.id, i.url) for i in items]
        )
        for item, row in zip(items, out_items, strict=True):
            row["price_seen"] = trail_of(seen.get(item.id, []))
        open_items = [o for o in out_items if o["status"] == "open"]
        history = [o for o in out_items if o["status"] != "open"]
        count, of = still_wanted(wish_inputs, today)
        drains = await self._drains(
            budget_id, today, envelopes, funding, items, project_inputs, names
        )
        return {
            "enabled": True,
            "items": open_items,
            "history": history,
            "projects": [
                {
                    "id": p.id,
                    "name": p.name,
                    "category_id": p.category_id,
                    "category_name": names.get(p.category_id) if p.category_id else None,
                    "notes": p.notes,
                    "sort_order": p.sort_order,
                    "summary": project_summary(p.id, wish_inputs, reach).__dict__,
                }
                for p in projects
            ],
            "still_wanted": {"count": count, "of": of, "months": STILL_WANTED_MONTHS},
            "review_due_count": sum(1 for o in open_items if o["review_due"]),
            "settings": settings,
            "priority_limit": PRIORITY_LIMIT,
            "max_cooling_days": MAX_COOLING_DAYS,
            "max_wait_reason": WAIT_REASON_MAX,
            "max_price_note": PRICE_NOTE_MAX,
            "min_review_days": MIN_REVIEW_DAYS,
            "max_review_days": MAX_REVIEW_DAYS,
            "drains": drains,
        }

    async def _settlements(
        self,
        items: list[WishlistItem],
        targets: dict,
        names: dict[uuid.UUID, str],
        live: set[uuid.UUID],
        today: date,
    ) -> dict[uuid.UUID, dict[str, Any]]:
        """What each ended wish left standing, keyed by wish id.

        Only ended wishes that own a live envelope are measured, so the
        balance queries are one per piece of unfinished business rather than
        one per wish — and settling removes the row from this set, which is
        what makes the prompt clear itself.
        """
        month = month_start(today)
        out: dict[uuid.UUID, dict[str, Any]] = {}
        for item in items:
            envelope = item.category_id
            if envelope is None or not could_be_unsettled(
                status=item.status,
                owns_envelope=item.owns_envelope,
                envelope_live=envelope in live,
            ):
                continue
            balance = await self.budget.get_category_balance(envelope, month)
            has_goal = envelope in targets
            if not unsettled(
                status=item.status,
                owns_envelope=True,
                envelope_live=True,
                available=balance.available,
                has_goal=has_goal,
            ):
                continue
            out[item.id] = {
                "category_id": envelope,
                "name": names.get(envelope, ""),
                "available": balance.available,
                "has_goal": has_goal,
            }
        return out

    async def _drains(
        self,
        budget_id: uuid.UUID,
        today: date,
        envelopes: set[uuid.UUID],
        funding: dict[uuid.UUID, Funding],
        items: list[WishlistItem],
        projects: dict[uuid.UUID, ProjectInput],
        names: dict[uuid.UUID, str],
    ) -> dict[str, Any]:
        """This month's moves out of the envelopes that fund open wishes, and
        how much further away each wish on that envelope now is."""
        month = month_start(today)
        moves = await self.moves.outflows_from(budget_id, list(envelopes), month, month)
        shaped = shape_drains(moves, names)
        wishes_on: dict[uuid.UUID, list[WishlistItem]] = {}
        for item in items:
            if item.status != "open":
                continue
            envelope = effective_category(self._input(item), projects)
            if envelope is not None:
                wishes_on.setdefault(envelope, []).append(item)
        rows = []
        for drain in shaped:
            fund = funding.get(drain.from_category_id)
            pace = fund.monthly_rate if fund else None
            rows.append(
                {
                    **asdict(drain),
                    "affected": [
                        {
                            "item_id": w.id,
                            "name": w.name,
                            "months_further": drain_impact(drain.amount, pace),
                        }
                        for w in wishes_on.get(drain.from_category_id, [])
                    ],
                }
            )
        return {"month": month, "total": drains_total(shaped), "moves": rows}

    @staticmethod
    def _input(item: WishlistItem) -> WishInput:
        return WishInput(
            id=item.id,
            project_id=item.project_id,
            category_id=item.category_id,
            cost=item.cost,
            priority=item.priority,
            created_at=added_on(item.added_on, item.created_at),
            status=item.status,
        )

    def _item_out(
        self,
        item: WishlistItem,
        projects: dict[uuid.UUID, ProjectInput],
        names: dict[uuid.UUID, str],
        reach: dict[uuid.UUID, Reach],
        targets: dict,
        settings: dict[str, int],
        settlements: dict[uuid.UUID, dict[str, Any]],
        today: date,
    ) -> dict[str, Any]:
        wish = self._input(item)
        envelope = effective_category(wish, projects)
        if envelope is not None and envelope not in names:
            envelope = None  # deleted underneath the wish: reads as unlinked
        mode = "own" if item.owns_envelope and envelope else ("existing" if envelope else "none")
        target = targets.get(item.category_id) if item.owns_envelope else None
        r = reach.get(item.id)
        return {
            "id": item.id,
            "project_id": item.project_id,
            "name": item.name,
            "owner_user_id": item.owner_user_id,
            "url": item.url,
            "notes": item.notes,
            "wait_reason": item.wait_reason,
            "cost": item.cost,
            "priority": item.priority,
            "is_priority": item.is_priority,
            "status": item.status,
            "funding": {
                "mode": mode,
                "category_id": envelope,
                "category_name": names.get(envelope) if envelope else None,
                "inherited": envelope is not None and item.category_id is None,
                "owns_envelope": item.owns_envelope,
                "target_date": target.target_date if target else None,
            },
            "cooling_until": item.cooling_until,
            "cooling": is_cooling(item.cooling_until, today),
            "added_on": wish.created_at,
            "last_affirmed_at": item.last_affirmed_at,
            "affirmed_on": affirmed_on(item.affirmed_on, item.last_affirmed_at),
            "review_due": item.status == "open"
            and review_due(
                wish.created_at,
                affirmed_on(item.affirmed_on, item.last_affirmed_at),
                item.cooling_until,
                settings["review_after_days"],
                today,
            ),
            "done_at": item.done_at,
            "dropped_at": item.dropped_at,
            "created_at": item.created_at,
            "reach": r.__dict__ if r else None,
            #: Unfinished business: the envelope this ended wish still owns.
            #: None for an open wish and for one that left nothing behind.
            "settlement": settlements.get(item.id),
        }

    async def _funding(self, category_id: uuid.UUID, today: date) -> Funding:
        month = month_start(today)
        balance = await self.budget.get_category_balance(category_id, month)
        target = await self.targets.get(category_id)
        pace = (
            self.targets.monthly_pace(
                target,
                assigned=balance.assigned,
                activity=balance.activity,
                available=balance.available,
                month=month,
            )
            if target
            else None
        )
        if pace is None:
            rows = await self.assignments.get_for_category(category_id, through_month=month)
            average = trailing_average({a.month: a.assigned for a in rows}, month)
            pace = average if average > Decimal("0") else None
        return Funding(available=balance.available, monthly_rate=pace)

    async def _projects(self, budget_id: uuid.UUID) -> list[WishlistProject]:
        rows = await self.session.execute(
            select(WishlistProject)
            .where(WishlistProject.budget_id == budget_id, ~WishlistProject.is_deleted)
            .order_by(WishlistProject.sort_order, WishlistProject.name)
        )
        return list(rows.scalars().all())

    async def _items(self, budget_id: uuid.UUID) -> list[WishlistItem]:
        rows = await self.session.execute(
            select(WishlistItem)
            .where(WishlistItem.budget_id == budget_id, ~WishlistItem.is_deleted)
            .order_by(WishlistItem.priority, WishlistItem.created_at)
        )
        return list(rows.scalars().all())

    async def item_out(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, today: date | None = None
    ) -> dict[str, Any]:
        built = await self._build(budget_id, recorded_on(None, today))
        for row in built["items"] + built["history"]:
            if row["id"] == item_id:
                return row
        raise NotFoundError("Wish", str(item_id))

    async def project_out(
        self, budget_id: uuid.UUID, project_id: uuid.UUID, today: date | None = None
    ) -> dict[str, Any]:
        built = await self._build(budget_id, recorded_on(None, today))
        for row in built["projects"]:
            if row["id"] == project_id:
                return row
        raise NotFoundError("Project", str(project_id))

    # ── wishes ───────────────────────────────────────────────────────────────

    async def get_item(self, budget_id: uuid.UUID, item_id: uuid.UUID) -> WishlistItem:
        """A live wish of this budget, or NotFoundError."""
        return await self._get_item(budget_id, item_id)

    async def _get_item(self, budget_id: uuid.UUID, item_id: uuid.UUID) -> WishlistItem:
        item = await self.session.get(WishlistItem, item_id)
        if item is None or item.budget_id != budget_id or item.is_deleted:
            raise NotFoundError("Wish", str(item_id))
        return item

    async def _get_project(self, budget_id: uuid.UUID, project_id: uuid.UUID) -> WishlistProject:
        project = await self.session.get(WishlistProject, project_id)
        if project is None or project.budget_id != budget_id or project.is_deleted:
            raise NotFoundError("Project", str(project_id))
        return project

    async def _checked_owner(
        self, budget_id: uuid.UUID, user_id: uuid.UUID | None
    ) -> uuid.UUID | None:
        """A wish belongs to someone who can use this budget, or to the
        household (None)."""
        if user_id is None:
            return None
        member = await self.session.get(BudgetMember, (budget_id, user_id))
        if member is None:
            raise InvariantViolation("A wish can belong only to someone who uses this budget.")
        return user_id

    async def _checked_category(
        self, budget_id: uuid.UUID, category_id: uuid.UUID | None
    ) -> uuid.UUID:
        """The envelope a wish or a project may be funded from.

        `IS_ASSIGNABLE` is the shared rule — the same one the pickers filter
        on — applied here because the client filtering it was the only thing
        enforcing it. An API or MCP caller could fund a wish from an income
        category, a card's set-aside or an archived envelope, and reach then
        read a card's money as savings towards a bicycle.
        """
        if category_id is None:
            raise InvariantViolation("Pick a category to fund this from")
        category = await self.categories.get(category_id)
        if category is None or category.budget_id != budget_id or category.is_deleted:
            raise NotFoundError("Category", str(category_id))
        offerable = await self.session.scalar(
            select(Category.id)
            .join(CategoryGroup, Category.category_group_id == CategoryGroup.id)
            .where(Category.id == category_id, IS_ASSIGNABLE)
        )
        if offerable is None:
            raise InvariantViolation(
                f"'{category.name}' cannot fund a wish — pick an envelope you budget into"
            )
        return category.id

    async def _live_category_ids(self, budget_id: uuid.UUID) -> set[uuid.UUID]:
        """Categories archived nowhere — the shared predicate, not the row's
        own flag. CLAUDE.md names this exact trap."""
        rows = await self.session.execute(
            select(Category.id).where(
                Category.budget_id == budget_id,
                Category.is_deleted == False,  # noqa: E712
                NOT_ARCHIVED_ANYWHERE,
            )
        )
        return set(rows.scalars().all())

    async def _live_envelope(self, item: WishlistItem, budget_id: uuid.UUID) -> Category | None:
        """The category a wish owns, if it is still standing.

        A wish can outlive its envelope: deleting the category leaves
        `category_id` pointing at a soft-deleted row, and the served row
        already reads that as unlinked. Every write that touches "the wish's
        envelope" has to ask the same question, or it acts on a dead row —
        which is how `own` funding became a no-op that could never be undone
        and a cost edit wrote a savings goal onto a deleted category.
        """
        if not item.owns_envelope or item.category_id is None:
            return None
        category = await self.categories.get(item.category_id)
        if category is None or category.is_deleted or category.budget_id != budget_id:
            return None
        return category

    async def _create_envelope(
        self, budget_id: uuid.UUID, name: str, cost: Decimal, want_by: date | None
    ) -> Category:
        group = await self.ensure_group(budget_id)
        clash = (
            await self.session.execute(
                select(Category.id).where(
                    Category.budget_id == budget_id,
                    func.lower(Category.name) == name.lower(),
                    Category.is_deleted == False,  # noqa: E712
                )
            )
        ).first()
        if clash is not None:
            raise InvariantViolation(
                f"A category named '{name}' already exists — pick a different name, "
                "or fund the wish from that category"
            )
        # The repository puts a new category last in its group.
        category = await self.categories.create(
            budget_id=budget_id,
            category_group_id=group.id,
            name=name,
        )
        # The envelope and its goal are the wish's own side effects, recorded
        # into the caller's open batch so undoing the wish removes them too —
        # without the batch, ⌘Z peeled them off one keystroke at a time.
        await self.changes.record(
            budget_id=budget_id,
            entity_type="category",
            entity_id=category.id,
            action="create",
            after=snapshot("category", category),
        )
        await self.targets.upsert(
            category.id,
            "savings_balance",
            quantize_cents(cost),
            want_by,
            target_limit=None,
            batch_id=self.changes.current_batch_id,
        )
        return category

    async def create(
        self,
        budget_id: uuid.UUID,
        data: dict[str, Any],
        *,
        added_by: uuid.UUID | None = None,
    ) -> dict[str, Any]:
        """A new wish. It is ``added_by``'s unless ``data`` says whose it is —
        another member's, or the household's with ``owner_user_id`` None."""
        await self._require_enabled(budget_id)
        owner = await self._checked_owner(budget_id, data.get("owner_user_id", added_by))
        # The person's today, not the server's: it is the day the wish was
        # added, and every later "N days after added" edit counts from it.
        added = recorded_on(None, data.get("client_today"))
        settings = await self.settings(budget_id)
        funding = data.get("funding") or {}
        mode = funding.get("mode", "none")
        cost = quantize_cents(Decimal(data.get("cost") or 0))
        name = data["name"].strip()

        category_id: uuid.UUID | None = None
        owns = False
        # One batch: a wish born with its own envelope records the category,
        # the goal, and the wish as a unit, so one ⌘Z takes all three back.
        with self.changes.batch():
            if mode == "own":
                category_id = (
                    await self._create_envelope(budget_id, name, cost, funding.get("want_by"))
                ).id
                owns = True
            elif mode == "existing":
                category_id = await self._checked_category(budget_id, funding.get("category_id"))

            project_id = data.get("project_id")
            if project_id is not None:
                await self._get_project(budget_id, project_id)

            priority = data.get("priority")
            if priority is None:
                last = (
                    await self.session.execute(
                        select(func.coalesce(func.max(WishlistItem.priority), -1)).where(
                            WishlistItem.budget_id == budget_id
                        )
                    )
                ).scalar_one()
                priority = int(last) + 1

            cooling_days = data.get("cooling_days")
            if cooling_days is None:
                cooling_days = settings["cooling_days"]

            item = WishlistItem(
                budget_id=budget_id,
                project_id=project_id,
                name=name,
                owner_user_id=owner,
                url=data.get("url"),
                notes=data.get("notes"),
                wait_reason=(data.get("wait_reason") or "").strip() or None,
                cost=cost,
                category_id=category_id,
                owns_envelope=owns,
                priority=priority,
                status="open",
                added_on=added,
                cooling_until=cooling_until_for(added, cooling_days),
            )
            self.session.add(item)
            await self.session.flush()
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_item",
                entity_id=item.id,
                action="create",
                after=snapshot("wishlist_item", item),
            )
        await self._sync_tags(budget_id, [await self._envelope_of(budget_id, item)])
        return await self.item_out(budget_id, item.id, added)

    async def update(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, data: dict[str, Any]
    ) -> dict[str, Any]:
        await self._require_enabled(budget_id)
        item = await self._get_item(budget_id, item_id)
        # The person's today, not the server's: an ending is stamped with the
        # day they were living in, which is what the discipline report reads.
        day = recorded_on(None, data.get("client_today"))
        before = snapshot("wishlist_item", item)
        before_envelope = await self._envelope_of(budget_id, item)

        # One batch: a cost edit that moves the envelope's goal records both
        # rows as a unit, so one ⌘Z takes the pair back together.
        with self.changes.batch():
            _apply_words(item, data)
            if "owner_user_id" in data and data["owner_user_id"] != item.owner_user_id:
                # Checked only when it changes: a wish kept by someone who has
                # since left still saves its other edits.
                item.owner_user_id = await self._checked_owner(budget_id, data["owner_user_id"])
            if "cooling_days" in data and data["cooling_days"] is not None:
                # The schema refuses it beside `cooling_until`, so this never
                # overwrites a date sent in the same request.
                item.cooling_until = cooling_until_for(
                    added_on(item.added_on, item.created_at), int(data["cooling_days"])
                )
            if "priority" in data and data["priority"] is not None:
                item.priority = int(data["priority"])
            if "cost" in data and data["cost"] is not None:
                item.cost = quantize_cents(Decimal(data["cost"]))
                envelope = await self._live_envelope(item, budget_id)
                if envelope is not None:
                    # One-way: the wish's cost sets the goal. The budget page may
                    # move the goal afterwards; the two are allowed to differ.
                    target = await self.targets.get(envelope.id)
                    await self.targets.upsert(
                        envelope.id,
                        target.target_type if target else "savings_balance",
                        item.cost,
                        target.target_date if target else None,
                        # Only the amount follows the cost. A stop the budget
                        # page put on a monthly goal is that page's decision.
                        target_limit=target.target_limit if target else None,
                        check_after_day=target.check_after_day if target else None,
                        weekday=target.weekday if target else None,
                        batch_id=self.changes.current_batch_id,
                    )
            if "project_id" in data:
                if data["project_id"] is not None:
                    await self._get_project(budget_id, data["project_id"])
                item.project_id = data["project_id"]
            if "funding" in data and data["funding"] is not None:
                await self._apply_funding(budget_id, item, data["funding"])
            if "status" in data and data["status"] is not None:
                self._apply_status(item, data["status"], day)
            if "is_priority" in data and data["is_priority"] is not None:
                await self._apply_priority(budget_id, item, bool(data["is_priority"]))

            await self.session.flush()
            after = snapshot("wishlist_item", item)
            if snapshots_match(after, before):  # non-empty diff — something changed
                await self.changes.record(
                    budget_id=budget_id,
                    entity_type="wishlist_item",
                    entity_id=item.id,
                    action="update",
                    before=before,
                    after=after,
                )
        after_envelope = await self._envelope_of(budget_id, item)
        await self._sync_tags(budget_id, [before_envelope, after_envelope])
        return await self.item_out(budget_id, item.id, day)

    async def _apply_funding(
        self, budget_id: uuid.UUID, item: WishlistItem, funding: dict[str, Any]
    ) -> None:
        """Move a wish's money to where the form says it lives.

        All three modes are allowed after creation. `own` used to be refused
        outright ("chosen when a wish is added"), which left a wish funded
        from a shared category — or from nothing — with no way to ever get an
        envelope of its own.

        The one thing that stays fixed is the envelope itself. Once that
        category exists the budget page owns its name and goal and it may be
        holding money, so `own` on a wish that already has one means "leave it
        alone", and switching away detaches the wish and leaves the category
        standing rather than deleting it.

        "Already has one" means a *live* one. A wish whose envelope was
        deleted underneath it already serves as unlinked, and treating its
        stale link as an envelope made `own` a no-op the person could not
        get past: the form offered to make an envelope and nothing happened.
        """
        mode = funding.get("mode", "none")
        if mode == "own":
            if await self._live_envelope(item, budget_id) is not None:
                return
            # Owned an envelope that has since been deleted: the served row
            # already reads "none", so the link is stale. Clearing it is what
            # lets `own` make a new one — without this the wish read as
            # unlinked and could never be given an envelope again.
            item.category_id = None
            item.owns_envelope = False
            envelope = await self._create_envelope(
                budget_id, item.name, item.cost, funding.get("want_by")
            )
            item.category_id = envelope.id
            item.owns_envelope = True
            return
        if mode == "existing":
            item.category_id = await self._checked_category(budget_id, funding.get("category_id"))
        else:
            item.category_id = None
        item.owns_envelope = False

    @staticmethod
    def _apply_status(item: WishlistItem, status: str, day: date) -> None:
        if status not in STATUSES:
            raise InvariantViolation(f"Unknown status '{status}'")
        if status == item.status:
            # A request that restates the status changes nothing. Without
            # this, re-sending `done` moved `done_at` to today — rewriting
            # when a wish ended every time anything else about it was saved.
            return
        item.status = status
        # Both stamps are set on every transition, so reopening a wish clears
        # the old ending rather than leaving a date that contradicts the status.
        item.done_at = day if status == "done" else None
        item.dropped_at = day if status == "dropped" else None
        if status != "open":
            # Only an open wish holds a spotlight slot; clearing here is what
            # keeps a reopened wish from silently busting the cap.
            item.is_priority = False

    async def _apply_priority(self, budget_id: uuid.UUID, item: WishlistItem, pinned: bool) -> None:
        """Pin or unpin a wish as a top priority.

        The cap is the rule, not the strip's rendering: a full spotlight
        refuses the pin rather than silently displacing one, so what is shown
        is always exactly what someone chose.
        """
        if pinned and not item.is_priority:
            if item.status != "open":
                raise InvariantViolation("Only an open wish can be a top priority")
            taken = await self.session.scalar(
                select(func.count())
                .select_from(WishlistItem)
                .where(
                    WishlistItem.budget_id == budget_id,
                    WishlistItem.status == "open",
                    WishlistItem.is_priority,
                    # A deleted wish keeps its pin in the snapshot (undo
                    # restores it faithfully) but holds no slot while gone.
                    ~WishlistItem.is_deleted,
                    WishlistItem.id != item.id,
                )
            )
            if (taken or 0) >= PRIORITY_LIMIT:
                raise InvariantViolation(
                    f"Top priorities are full ({PRIORITY_LIMIT}) — unpin one first"
                )
        item.is_priority = pinned

    async def delete(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, today: date | None = None
    ) -> dict[str, Any]:
        await self._require_enabled(budget_id)
        item = await self._get_item(budget_id, item_id)
        envelope_out = None
        if item.owns_envelope and item.category_id is not None:
            category = await self.categories.get(item.category_id)
            if category is not None and not category.is_deleted:
                balance = await self.budget.get_category_balance(
                    category.id, month_start(recorded_on(None, today))
                )
                envelope_out = {
                    "category_id": category.id,
                    "name": category.name,
                    "available": balance.available,
                }
        envelope = await self._envelope_of(budget_id, item)
        # Soft, never session.delete: a hard-deleted row is beyond undo's
        # reach — the flag is what lets ⌘Z bring the wish back exactly.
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
        await self._sync_tags(budget_id, [envelope])
        return {"envelope": envelope_out}

    async def settle(
        self,
        budget_id: uuid.UUID,
        item_id: uuid.UUID,
        *,
        destination_category_id: uuid.UUID | None,
        keep_envelope: bool,
        today: date | None = None,
    ) -> dict[str, Any]:
        """Close the books on an ended wish's own envelope.

        Dropping a wish used to be a status flip: the envelope stayed on the
        budget page holding money, still carrying a savings goal for something
        nobody was going to buy. This is the step that was missing — the money
        goes somewhere the person chose, the goal goes (it was the wish's
        cost, and the wish is over), and the envelope is archived unless they
        want to keep it for something else.

        The whole thing is one change batch across four recorders, so ⌘Z puts
        the money back in the envelope *and* the envelope back on the page.
        Undoing half of that would be worse than not offering it.

        `destination_category_id` is None for Ready to Assign, which is where
        the delete flow and the wishlist off-switch both send envelope money.
        An overspent envelope runs the move the other way — the destination
        covers the hole — because leaving a negative envelope archived is the
        one outcome that loses track of real money.
        """
        await self._require_enabled(budget_id)
        month = month_start(recorded_on(None, today))
        item = await self._get_item(budget_id, item_id)
        if item.status == "open":
            raise InvariantViolation(
                "Only a wish that is done or dropped has an envelope to settle"
            )
        category = await self._live_envelope(item, budget_id)
        if category is None:
            raise InvariantViolation("This wish has no envelope of its own")
        if category.id not in await self._live_category_ids(budget_id):
            raise InvariantViolation(f"'{category.name}' is already archived")
        if destination_category_id == category.id:
            raise InvariantViolation("Choose somewhere other than the envelope being settled")
        if destination_category_id is not None:
            # The same rule as funding a wish, for the same reason: the dialog
            # filters on `is_assignable`, and nothing else did. `move_money`
            # would have accepted a card's payment envelope as the destination
            # (it is fundable), and an archived one as the source to cover an
            # overspent envelope from — the "card envelopes are never offered"
            # bug arriving on a new surface.
            await self._checked_category(budget_id, destination_category_id)

        balance = await self.budget.get_category_balance(category.id, month)
        available = quantize_cents(balance.available)
        categories = category_service_from(self.session, self.budget)
        if not keep_envelope:
            # Archiving is silent about money assigned to LATER months —
            # `preview_archive` measures it precisely so someone can be told.
            # Settling exists to end money parked out of sight; archiving an
            # envelope with next month's $400 in it would create the thing it
            # is for. Refuse and name it; moving it is the person's call.
            preview = await categories.preview_archive(budget_id, [category.id], month)
            if preview.future_assigned != Decimal("0"):
                raise InvariantViolation(
                    f"'{category.name}' has {preview.future_assigned} assigned to a later "
                    "month. Move that first, or keep the envelope"
                )

        with (
            self.changes.batch() as batch_id,
            self.budget.changes.batch(batch_id),
            categories.changes.batch(batch_id),
        ):
            if available != Decimal("0"):
                # `move_money` takes a positive amount and decides direction
                # from the two sides, so the sign lives here and nowhere else:
                # a surplus leaves the envelope, a hole is covered into it.
                await self.budget.move_money(
                    budget_id,
                    category.id if available > 0 else destination_category_id,
                    destination_category_id if available > 0 else category.id,
                    abs(available),
                    month,
                )
            # `TargetService.delete` returns quietly when there is no goal.
            await self.targets.delete(category.id, batch_id=batch_id)
            if not keep_envelope:
                # The shared rule, not a flag flip: it still refuses over a
                # card link or a live schedule, and those refusals are right.
                await categories.archive_categories(budget_id, [category.id], month=month)
            await self.session.flush()
        # The wish row itself does not change — its link stays as history —
        # so nothing is recorded for it; the batch is the move, the goal and
        # the archive, and undoing it restores all three.
        await self._sync_tags(budget_id, [category.id])
        return await self.item_out(budget_id, item.id, today)

    async def affirm(
        self, budget_id: uuid.UUID, item_id: uuid.UUID, today: date | None = None
    ) -> None:
        await self._require_enabled(budget_id)
        item = await self._get_item(budget_id, item_id)
        before = snapshot("wishlist_item", item)
        # Both: the instant for the activity feed, and the person's own date
        # for the review cadence, which measures from it to another local
        # date. `added_on` exists for exactly this reason.
        item.last_affirmed_at = datetime.now(UTC)
        item.affirmed_on = recorded_on(None, today)
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_item",
            entity_id=item.id,
            action="update",
            before=before,
            after=snapshot("wishlist_item", item),
        )

    async def _reorder(
        self,
        budget_id: uuid.UUID,
        ordered: list[Any],
        live: list[tuple[uuid.UUID, bool]],
        given: list[uuid.UUID],
        *,
        noun: str,
        collection: str,
        field: str,
    ) -> None:
        """Renumber one of the budget's hand-arranged lists.

        Both wishlist lists go through `merge_reorder` — the one home for
        "what the new order is", shared with category groups and categories.
        They used to share a containment check instead, which accepted a
        strict subset: the rows the client left out kept their old numbers
        and collided with the renumbered ones, so two wishes claimed one slot
        and the queue order became whatever the sort fell back on.
        """
        rows = {r.id: r for r in ordered}
        full = merge_reorder(live, given, noun=noun, scope="wishlist")
        for row_id, position in renumber(full).items():
            setattr(rows[row_id], field, position)
        await self.session.flush()
        # Subject = the budget (the container), like a group reorder;
        # `_collection` tells the undo which of the budget's lists to renumber.
        before_ids = [str(r.id) for r in ordered]
        after_ids = [str(i) for i in full]
        if before_ids != after_ids:
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist",
                entity_id=budget_id,
                action="reorder",
                before={"_order": before_ids, "_collection": collection},
                after={"_order": after_ids, "_collection": collection},
            )

    async def reorder_items(self, budget_id: uuid.UUID, item_ids: list[uuid.UUID]) -> None:
        await self._require_enabled(budget_id)
        ordered = await self._items(budget_id)
        await self._reorder(
            budget_id,
            ordered,
            # An ended wish is omittable: the list the user drags shows open
            # wishes only, so history keeps its slot rather than being named.
            [(i.id, i.status != "open") for i in ordered],
            item_ids,
            noun="wish",
            collection="wishlist_items",
            field="priority",
        )

    # ── projects ─────────────────────────────────────────────────────────────

    async def create_project(self, budget_id: uuid.UUID, data: dict[str, Any]) -> dict[str, Any]:
        await self._require_enabled(budget_id)
        category_id = data.get("category_id")
        if category_id is not None:
            category_id = await self._checked_category(budget_id, category_id)
        last = (
            await self.session.execute(
                select(func.coalesce(func.max(WishlistProject.sort_order), -1)).where(
                    WishlistProject.budget_id == budget_id
                )
            )
        ).scalar_one()
        project = WishlistProject(
            budget_id=budget_id,
            name=data["name"].strip(),
            category_id=category_id,
            notes=data.get("notes"),
            sort_order=int(last) + 1,
        )
        self.session.add(project)
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_project",
            entity_id=project.id,
            action="create",
            after=snapshot("wishlist_project", project),
        )
        await self._sync_tags(budget_id, [category_id])
        return await self.project_out(budget_id, project.id)

    async def update_project(
        self, budget_id: uuid.UUID, project_id: uuid.UUID, data: dict[str, Any]
    ) -> dict[str, Any]:
        await self._require_enabled(budget_id)
        project = await self._get_project(budget_id, project_id)
        before_snapshot = snapshot("wishlist_project", project)
        before = project.category_id
        if "name" in data and data["name"] is not None:
            project.name = data["name"].strip()
        if "notes" in data:
            project.notes = data["notes"]
        if "category_id" in data:
            project.category_id = (
                await self._checked_category(budget_id, data["category_id"])
                if data["category_id"] is not None
                else None
            )
        await self.session.flush()
        after_snapshot = snapshot("wishlist_project", project)
        if snapshots_match(after_snapshot, before_snapshot):
            await self.changes.record(
                budget_id=budget_id,
                entity_type="wishlist_project",
                entity_id=project.id,
                action="update",
                before=before_snapshot,
                after=after_snapshot,
            )
        await self._sync_tags(budget_id, [before, project.category_id])
        return await self.project_out(budget_id, project.id)

    async def delete_project(self, budget_id: uuid.UUID, project_id: uuid.UUID) -> None:
        """Ungroup its wishes and remove the project; the wishes stay."""
        await self._require_enabled(budget_id)
        project = await self._get_project(budget_id, project_id)
        envelope = project.category_id
        # `_wish_ids` is undo bookkeeping: the wishes this delete orphaned,
        # so the undo can re-point exactly those — and only those that are
        # still loose when it runs.
        orphaned: list[str] = []
        for item in await self._items(budget_id):
            if item.project_id == project_id:
                item.project_id = None
                orphaned.append(str(item.id))
        before = snapshot("wishlist_project", project)
        project.is_deleted = True
        await self.session.flush()
        await self.changes.record(
            budget_id=budget_id,
            entity_type="wishlist_project",
            entity_id=project.id,
            action="delete",
            before={**before, "_wish_ids": orphaned},
        )
        await self._sync_tags(budget_id, [envelope])

    async def reorder_projects(self, budget_id: uuid.UUID, project_ids: list[uuid.UUID]) -> None:
        await self._require_enabled(budget_id)
        ordered = await self._projects(budget_id)
        await self._reorder(
            budget_id,
            ordered,
            # Every project is drawn, so every one must be named.
            [(p.id, False) for p in ordered],
            project_ids,
            noun="project",
            collection="wishlist_projects",
            field="sort_order",
        )

    # ── the derived tag ──────────────────────────────────────────────────────

    async def _envelope_of(self, budget_id: uuid.UUID, item: WishlistItem) -> uuid.UUID | None:
        projects = {
            p.id: ProjectInput(id=p.id, category_id=p.category_id)
            for p in await self._projects(budget_id)
        }
        return effective_category(self._input(item), projects)

    async def _sync_tags(self, budget_id: uuid.UUID, category_ids: list[uuid.UUID | None]) -> None:
        await sync_wishlist_tags(self.session, budget_id, category_ids)


def _apply_words(item: WishlistItem, data: dict[str, Any]) -> None:
    """The fields an edit sets as given: the name, link, notes, reason and
    cooling-off date."""
    if "name" in data:
        item.name = data["name"].strip()
    for key in ("url", "notes", "cooling_until"):
        if key in data:
            setattr(item, key, data[key])
    if "wait_reason" in data:
        # Blank is "no reason given", stored as none rather than "".
        item.wait_reason = (data["wait_reason"] or "").strip() or None


async def sync_wishlist_tags(
    session: AsyncSession, budget_id: uuid.UUID, category_ids: list[uuid.UUID | None]
) -> None:
    """The `wishlist` tag is on an envelope iff an open wish draws on it.

    Derived from the link rather than kept alongside it, so a report that
    filters by the tag cannot disagree with the list.

    A module function, not a method, because undo is the other caller. ⌘Z
    restores a wish's row straight from its snapshot — the service never
    runs — so a service-private derivation left the tag frozen at whatever
    the mutation had made it: undoing a drop brought the wish back open with
    its envelope untagged, and undoing a project delete left its envelope
    tagged for wishes that no longer drew on it. The docstring above claimed
    one home for this rule; this is what makes that true.
    """
    wanted = {c for c in category_ids if c is not None}
    if not wanted:
        return
    tags = TagRepository(session)
    tag = await tags.get_system_tag(budget_id, "wishlist")
    if tag is None:
        await seed_system_tags(session, budget_id)
        tag = await tags.get_system_tag(budget_id, "wishlist")
        if tag is None:
            return
    project_rows = (
        await session.execute(
            select(WishlistProject).where(
                WishlistProject.budget_id == budget_id, ~WishlistProject.is_deleted
            )
        )
    ).scalars()
    projects = {p.id: ProjectInput(id=p.id, category_id=p.category_id) for p in project_rows}
    item_rows = (
        await session.execute(
            select(WishlistItem).where(
                WishlistItem.budget_id == budget_id,
                ~WishlistItem.is_deleted,
                WishlistItem.status == "open",
            )
        )
    ).scalars()
    funded = {
        effective_category(
            WishInput(
                id=i.id,
                project_id=i.project_id,
                category_id=i.category_id,
                cost=i.cost,
                priority=i.priority,
                created_at=added_on(i.added_on, i.created_at),
                status=i.status,
            ),
            projects,
        )
        for i in item_rows
    }
    for category_id in wanted:
        if category_id in funded:
            await tags.add_category_tag(category_id, tag.id)
        else:
            await tags.remove_category_tag(category_id, tag.id)
        # The association changed underneath any loaded Category: expire its
        # collection so a read in this same session sees the change.
        category = await session.get(Category, category_id)
        if category is not None:
            session.expire(category, ["tags"])
