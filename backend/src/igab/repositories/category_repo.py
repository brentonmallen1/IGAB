import uuid
from collections.abc import Collection, Mapping
from datetime import date
from decimal import Decimal
from typing import Any

from sqlalchemy import ColumnElement, Select, func, not_, select, update
from sqlalchemy.dialects.postgresql import insert as pg_insert
from sqlalchemy.orm import selectinload, with_expression

from igab.db.models import BudgetAssignment, Category, CategoryGroup, new_uuid
from igab.domain.ordering import merge_reorder
from igab.repositories.base import BaseRepository
from igab.repositories.category_filters import (
    CARD_SECTION_CATEGORY,
    GROUP_ARCHIVED_CATEGORY_COUNT,
    GROUP_IS_CARD_ONLY,
    IN_SYSTEM_GROUP,
    IS_ASSIGNABLE,
    IS_CATEGORIZABLE,
    IS_FUNDABLE,
    LINKED,
    LINKED_TO_CARD,
    SAVINGS_ROLE,
    SPENDABLE,
    on_tag_checklist,
)

#: Groups the app seeds and protects by key. Kept the way SYSTEM_TAGS is —
#: (key, name) — and seeded the same lazy way: adopt a same-named group the
#: user already made rather than colliding with it. These are ordinary,
#: assignable envelope groups; `is_system` means something else entirely.
SYSTEM_GROUPS: list[tuple[str, str]] = [("wishlist", "Wishlist")]


class CategoryGroupRepository(BaseRepository[CategoryGroup]):
    model = CategoryGroup

    async def get_by_system_key(
        self, budget_id: uuid.UUID, system_key: str
    ) -> CategoryGroup | None:
        result = await self.session.execute(
            select(CategoryGroup).where(
                CategoryGroup.budget_id == budget_id,
                CategoryGroup.system_key == system_key,
                CategoryGroup.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalar_one_or_none()

    async def ensure_system_group(self, budget_id: uuid.UUID, system_key: str) -> CategoryGroup:
        """The keyed group, seeded on first need.

        A live group the user already named the same is ADOPTED and stamped
        with the key, as `seed_system_tags` does — creating a second
        "Wishlist" would collide on the name, and skipping would leave their
        group unprotected and the wishlist's wishes homeless.
        """
        existing = await self.get_by_system_key(budget_id, system_key)
        if existing is not None:
            return existing
        name = dict(SYSTEM_GROUPS)[system_key]
        claimed = (
            await self.session.execute(
                select(CategoryGroup).where(
                    CategoryGroup.budget_id == budget_id,
                    func.lower(CategoryGroup.name) == name.lower(),
                    CategoryGroup.system_key.is_(None),
                    CategoryGroup.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one_or_none()
        if claimed is not None:
            claimed.system_key = system_key
            await self.session.flush()
            return claimed
        return await self.create(
            budget_id=budget_id,
            name=name,
            system_key=system_key,
            is_system=False,
        )

    @staticmethod
    def with_served_fields(stmt: Select[tuple[CategoryGroup]]) -> Select[tuple[CategoryGroup]]:
        """Load every computed field a `CategoryGroupResponse` carries.

        One loader for both, not one per field: they are populated together or
        a path forgets exactly one of them, and both are required in the schema
        precisely so that forgetting raises. A path that skips this raises
        rather than quietly drawing "Credit Card Payments" as an empty header,
        or reporting a group full of archived envelopes as holding nothing.
        """
        return stmt.options(
            with_expression(CategoryGroup.is_card_only, GROUP_IS_CARD_ONLY),
            with_expression(CategoryGroup.archived_category_count, GROUP_ARCHIVED_CATEGORY_COUNT),
        )

    async def get(self, id: uuid.UUID) -> CategoryGroup | None:
        # Overrides BaseRepository.get to carry the computed fields.
        # populate_existing is load-bearing: after a flush the row is already in
        # the identity map, and SQLAlchemy leaves a with_expression attribute
        # unset on an object it has seen before — which surfaces as None on
        # exactly the create/update responses.
        stmt = self.with_served_fields(
            select(CategoryGroup).where(
                CategoryGroup.id == id,
                CategoryGroup.is_deleted == False,  # noqa: E712
            )
        ).execution_options(populate_existing=True)
        return (await self.session.execute(stmt)).scalar_one_or_none()

    async def next_sort_order(self, budget_id: uuid.UUID) -> int:
        """The position after the budget's last live group."""
        last = (
            await self.session.execute(
                select(func.coalesce(func.max(CategoryGroup.sort_order), -1)).where(
                    CategoryGroup.budget_id == budget_id,
                    CategoryGroup.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one()
        return int(last) + 1

    async def create(self, **kwargs: Any) -> CategoryGroup:
        # A new group goes last unless the caller says where it belongs. The
        # one rule for a new row's position: the budget page used to send its
        # own count of the rows it happened to be showing, the API took
        # whatever it was sent, and the importer sent nothing.
        if kwargs.get("sort_order") is None:
            kwargs["sort_order"] = await self.next_sort_order(kwargs["budget_id"])
        created = await super().create(**kwargs)
        # Re-read through the loader: a freshly created group has no
        # computed fields, and the create endpoint serializes this very object.
        return await self.get(created.id) or created

    async def reorder(self, budget_id: uuid.UUID, group_ids: list[uuid.UUID]) -> None:
        """Set every group's sort_order from its position in `group_ids`.

        The list must name each of the budget's *drawn* live groups exactly
        once. A group the grid never draws may be omitted, because the budget
        page drags against the list it shows — demanding completeness the
        caller structurally cannot provide made every reorder fail for any
        budget that had ever hidden a group. Three kinds are never drawn:

        - **hidden** groups, which the page excludes by default;
        - **system** groups (Income), which it never draws at all;
        - **card-only** groups, whose every row belongs to the cards section —
          `GROUP_IS_CARD_ONLY`, the same expression the grid filters on.

        The third was the gap. The grid dropped card-only groups while this
        rule allowed omitting only the first two.

        What made it hard to see is that it depended on the grid's **show
        hidden** toggle. "Credit Card Payments" is created hidden, so with the
        toggle off it is not in the client's list at all, nothing is dropped,
        and reorder works. Turn the toggle on and the group appears, the grid
        drops it as card-only, and dragging goes dead with nothing on screen
        connecting the two. One person could reorder and another could not, on
        the same build and the same budget.

        An omitted group keeps its old position among the others (stable
        interleave), so it re-appears where the user left it when shown. The
        rule itself is `domain.ordering.merge_reorder`, shared with categories.
        """
        live = list(
            (
                await self.session.execute(
                    self.with_served_fields(
                        select(CategoryGroup)
                        .where(
                            CategoryGroup.budget_id == budget_id,
                            CategoryGroup.is_deleted == False,  # noqa: E712
                        )
                        .order_by(CategoryGroup.sort_order, CategoryGroup.name)
                    )
                )
            ).scalars()
        )
        final = merge_reorder(
            [(g.id, g.is_archived or g.is_system or g.is_card_only) for g in live],
            group_ids,
            noun="group",
        )
        for position, group_id in enumerate(final):
            await self.session.execute(
                update(CategoryGroup)
                .where(CategoryGroup.id == group_id)
                .values(sort_order=position)
            )
        await self.session.flush()

    async def get_all(
        self, budget_id: uuid.UUID, include_archived: bool = False
    ) -> list[CategoryGroup]:
        q = self.with_served_fields(select(CategoryGroup)).where(
            CategoryGroup.budget_id == budget_id,
            CategoryGroup.is_deleted == False,  # noqa: E712
        )
        if not include_archived:
            q = q.where(CategoryGroup.is_archived == False)  # noqa: E712
        q = q.order_by(CategoryGroup.sort_order, CategoryGroup.name)
        # populate_existing is load-bearing, as it is in `get` and in
        # `CategoryRepository.get_all`: SQLAlchemy leaves a with_expression
        # attribute alone on a row the session already holds, so a group loaded
        # before its categories were archived kept the count it was loaded
        # with. Both served fields are answers about *other* rows, which is
        # exactly the class of field the identity map cannot keep current.
        result = await self.session.execute(q.execution_options(populate_existing=True))
        return list(result.scalars().all())


class CategoryRepository(BaseRepository[Category]):
    model = Category

    @staticmethod
    def with_eligibility[T: tuple[Any, ...]](stmt: Select[T]) -> Select[T]:
        """Load every served field a `CategoryResponse` carries on a Category
        statement: the three eligibility flags, `savings_role` and
        `in_card_section`.

        Every path that serializes a `CategoryResponse` has to go through here.
        The fields are required in the schema, so a path that skips one raises
        rather than quietly reporting every category as ineligible — which
        would empty the move-money picker with no explanation — or as no
        savings category at all.
        """
        return stmt.options(
            with_expression(Category.is_assignable, IS_ASSIGNABLE),
            with_expression(Category.is_fundable, IS_FUNDABLE),
            with_expression(Category.is_categorizable, IS_CATEGORIZABLE),
            with_expression(Category.savings_role, SAVINGS_ROLE),
            with_expression(Category.in_card_section, CARD_SECTION_CATEGORY),
        )

    async def get(self, id: uuid.UUID) -> Category | None:
        # Overrides BaseRepository.get to carry the eligibility flags.
        return (await self.get_many([id])).get(id)

    async def get_many(self, ids: Collection[uuid.UUID]) -> dict[uuid.UUID, Category]:
        """Live categories by id, with the eligibility flags; an id with no
        live row is simply absent. The batch form of `get`, for a write that
        checks several envelopes at once (`BudgetService.set_assignments`).

        populate_existing is load-bearing: after a flush the row is already
        in the identity map, and SQLAlchemy leaves a with_expression
        attribute unset on an object it has seen before — which would
        surface as None on exactly the create/update responses.
        """
        if not ids:
            return {}
        stmt = self.with_eligibility(
            select(Category).where(
                Category.id.in_(list(ids)),
                Category.is_deleted == False,  # noqa: E712
            )
        ).execution_options(populate_existing=True)
        return {c.id: c for c in (await self.session.execute(stmt)).scalars()}

    async def next_sort_order(self, group_id: uuid.UUID) -> int:
        """The position after the group's last live category."""
        last = (
            await self.session.execute(
                select(func.coalesce(func.max(Category.sort_order), -1)).where(
                    Category.category_group_id == group_id,
                    Category.is_deleted == False,  # noqa: E712
                )
            )
        ).scalar_one()
        return int(last) + 1

    async def create(self, **kwargs: Any) -> Category:
        # A new category goes last in its group unless the caller says where
        # it belongs — see CategoryGroupRepository.create.
        if kwargs.get("sort_order") is None:
            kwargs["sort_order"] = await self.next_sort_order(kwargs["category_group_id"])
        # BaseRepository.create ends in session.refresh(), which takes no
        # loader options and would drop the expressions. Same round-trip count.
        obj = Category(**kwargs)
        self.session.add(obj)
        await self.session.flush()
        return await self.get_or_raise(obj.id)

    async def reorder(self, group_id: uuid.UUID, category_ids: list[uuid.UUID]) -> None:
        """Set the order of one group's categories from `category_ids`.

        Same contract as CategoryGroupRepository.reorder: every visible live
        category of the group exactly once, hidden ones may be omitted and
        keep their slot, anything else refused. Positions are per group —
        the grid buckets by group before it reads them.
        """
        live = list(
            (
                await self.session.execute(
                    self.with_eligibility(select(Category))
                    .where(
                        Category.category_group_id == group_id,
                        Category.is_deleted == False,  # noqa: E712
                    )
                    .order_by(Category.sort_order, Category.name)
                    .execution_options(populate_existing=True)
                )
            ).scalars()
        )
        final = merge_reorder(
            # The same rule one level down, and the same trap: the grid never
            # draws a card-section envelope (the cards section owns it), so
            # a client dragging within a group cannot list it. Omittability has
            # to match what is drawn, not what is hidden — card envelopes are
            # usually hidden too, which is the only reason this had not yet
            # produced the failure its group-level twin did. The served
            # `in_card_section`, not `linked_account_id`: Interest & fees is
            # not linked and is not drawn in the grid either.
            [(c.id, c.is_archived or c.in_card_section) for c in live],
            category_ids,
            noun="category",
            plural="categories",
            scope="group",
        )
        for position, category_id in enumerate(final):
            await self.session.execute(
                update(Category).where(Category.id == category_id).values(sort_order=position)
            )
        await self.session.flush()

    async def get_all(self, budget_id: uuid.UUID, include_archived: bool = False) -> list[Category]:
        q = (
            self.with_eligibility(select(Category))
            .options(selectinload(Category.tags))
            .where(
                Category.budget_id == budget_id,
                Category.is_deleted == False,  # noqa: E712
            )
        )
        if not include_archived:
            q = q.where(Category.is_archived == False)  # noqa: E712
        # Name breaks ties, as the group listing does: rows sharing a position
        # (every category a YNAB import ever created, before positions were
        # assigned) came back in a different order on every read.
        q = q.order_by(Category.sort_order, Category.name)
        # populate_existing is load-bearing here as in `get`: a category the
        # session already holds keeps whatever `is_assignable` it was loaded
        # with, so hiding its group mid-session left it eligible to assign to.
        result = await self.session.execute(q.execution_options(populate_existing=True))
        return list(result.scalars().all())

    async def spendable_ids(self, budget_id: uuid.UUID) -> list[uuid.UUID]:
        """The envelopes a card inflow can release — `category_filters.SPENDABLE`.

        The card model reads this to decide which categories'
        `sum_credit_outflows_by_category` covers, and
        `txn_filters.UNCLAIMED_CARD_ROW` selects on the complement of the
        very same expression. Derived here rather than filtered out of a
        loaded category list, because the two spellings are what stopped being
        complements: the list comprehension in `get_budget_summary` and the
        predicate in `txn_filters` each said "spendable" and disagreed about
        income.
        """
        result = await self.session.execute(
            select(Category.id).where(Category.budget_id == budget_id, SPENDABLE)
        )
        return list(result.scalars().all())

    async def _with_group_names(
        self, budget_id: uuid.UUID, *where: ColumnElement[bool]
    ) -> list[tuple[Category, str]]:
        """Live categories matching `where`, each paired with its group's name."""
        # Through `with_eligibility`, not its own list of expressions: this
        # spelled the three flags out by hand, and a fourth served field would
        # have been forgotten here first.
        q = (
            self.with_eligibility(select(Category, CategoryGroup.name))
            .join(CategoryGroup, Category.category_group_id == CategoryGroup.id)
            .where(
                Category.budget_id == budget_id,
                Category.is_deleted == False,  # noqa: E712
                *where,
            )
            .order_by(Category.sort_order, Category.name)
        )
        result = await self.session.execute(q.execution_options(populate_existing=True))
        return [(row[0], row[1]) for row in result.all()]

    async def reserved_ids(self, budget_id: uuid.UUID) -> dict[uuid.UUID, str]:
        """The envelopes whose money is already promised, by what for: a
        card's payment (`LINKED_TO_CARD`) or a debt's (the rest of `LINKED`).
        Read from the one predicate, so the chat cannot offer to spend from
        an envelope the grid treats as a payment."""
        rows = await self.session.execute(
            select(Category.id, LINKED_TO_CARD).where(Category.budget_id == budget_id, LINKED)
        )
        return {cid: "card payment" if card else "debt payment" for cid, card in rows.all()}

    async def get_all_with_group_names(
        self, budget_id: uuid.UUID, include_archived: bool = False
    ) -> list[tuple[Category, str]]:
        """Categories paired with their group's name, for naming them: the
        chat tools, the YNAB import, parity and export.

        Not for choosing where an AI draft is filed. That is
        `get_fileable_with_group_names`: this list keeps card envelopes and
        categories in archived groups, which nothing may be filed to."""
        where = [] if include_archived else [Category.is_archived == False]  # noqa: E712
        return await self._with_group_names(budget_id, *where)

    async def get_fileable_with_group_names(
        self, budget_id: uuid.UUID
    ) -> list[tuple[Category, str]]:
        """The categories a transaction may be filed to (`IS_CATEGORIZABLE`),
        paired with their group's name. It is the one list for AI filing: the
        model is shown it (`AIService._get_categories`), and its reply is
        matched against it (`parse_extraction`, `AIDraftService.resolve_category`).

        Both of those used to read `get_all_with_group_names`, which filters
        only the category's own `is_archived`. So the model was offered a
        card's envelope and every live category in an archived group. When it
        picked one, the matcher accepted the pick and `require_categorizable`
        refused it at create. That InvariantViolation is retryable, so the scan
        ended as a $0 stub. Showing, matching and filing now read one rule.

        The group names matter as well as the rows. A name is qualified by its
        group only when it repeats (`category_matching.canonical_label`), so
        the list the label was made from and the list it is resolved against
        must be the same list."""
        return await self._with_group_names(budget_id, IS_CATEGORIZABLE)

    async def get_taggable_with_group_names(
        self, budget_id: uuid.UUID, tag_id: uuid.UUID | None
    ) -> list[tuple[Category, str]]:
        """Every category on `tag_id`'s checklist, paired with its group name
        (`category_filters.on_tag_checklist`).

        Archived categories — archived themselves or in an archived group — are
        OUT, unless one still carries the tag. That one stays IN: a tag
        overrides how spending is classified (`domain.activity_class`), so an
        archived category carrying a wrong Savings tag still moves the savings
        report, and archiving it is exactly how it stays wrong. A real import
        put "Harborstone Savings" in YNAB's Hidden Categories group and tagged
        it. `tag_id=None` (the import review's proposals) has no such
        exception.

        System groups are OUT: income does not hold envelope money, so
        classifying its spending is meaningless.
        """
        q = (
            self.with_eligibility(select(Category, CategoryGroup.name))
            .join(CategoryGroup, Category.category_group_id == CategoryGroup.id)
            .where(Category.budget_id == budget_id, on_tag_checklist(tag_id))
            .order_by(
                CategoryGroup.sort_order, CategoryGroup.name, Category.sort_order, Category.name
            )
        )
        # populate_existing, as in `get_all`: `savings_role` reads the tags,
        # and a row the session already holds would keep its stale answer.
        result = await self.session.execute(q.execution_options(populate_existing=True))
        return [(row[0], row[1]) for row in result.all()]

    async def get_with_tags(self, category_id: uuid.UUID) -> Category | None:
        # The eligibility expressions belong here too: this is the method the
        # create and update endpoints use to build a CategoryResponse, and the
        # response fields are required, so without them those endpoints 500.
        result = await self.session.execute(
            self.with_eligibility(select(Category))
            .options(selectinload(Category.tags))
            .execution_options(populate_existing=True)
            .where(
                Category.id == category_id,
                Category.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalar_one_or_none()

    async def get_by_linked_liability(self, liability_id: uuid.UUID) -> Category | None:
        result = await self.session.execute(
            select(Category).where(
                Category.linked_liability_id == liability_id,
                Category.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalars().first()

    async def get_by_group(self, group_id: uuid.UUID) -> list[Category]:
        result = await self.session.execute(
            select(Category)
            .where(
                Category.category_group_id == group_id,
                Category.is_deleted == False,  # noqa: E712
            )
            .order_by(Category.sort_order, Category.name)
        )
        return list(result.scalars().all())

    async def get_by_linked_account(self, account_id: uuid.UUID) -> Category | None:
        result = await self.session.execute(
            select(Category).where(
                Category.linked_account_id == account_id,
                Category.is_deleted == False,  # noqa: E712
            )
        )
        return result.scalar_one_or_none()


class BudgetAssignmentRepository(BaseRepository[BudgetAssignment]):
    model = BudgetAssignment

    async def get_for_month(self, budget_id: uuid.UUID, month: date) -> list[BudgetAssignment]:
        result = await self.session.execute(
            select(BudgetAssignment).where(
                BudgetAssignment.budget_id == budget_id,
                BudgetAssignment.month == month,
            )
        )
        return list(result.scalars().all())

    async def get_for_category(
        self, category_id: uuid.UUID, through_month: date | None = None
    ) -> list[BudgetAssignment]:
        return (await self.get_for_categories([category_id], through_month)).get(category_id, [])

    async def get_for_categories(
        self, category_ids: Collection[uuid.UUID], through_month: date | None = None
    ) -> dict[uuid.UUID, list[BudgetAssignment]]:
        """{category: its assignment rows, oldest month first}, one query for
        the lot. A category with no rows is absent."""
        if not category_ids:
            return {}
        q = select(BudgetAssignment).where(BudgetAssignment.category_id.in_(list(category_ids)))
        if through_month:
            q = q.where(BudgetAssignment.month <= through_month)
        q = q.order_by(BudgetAssignment.category_id, BudgetAssignment.month)
        out: dict[uuid.UUID, list[BudgetAssignment]] = {}
        for row in (await self.session.execute(q)).scalars():
            out.setdefault(row.category_id, []).append(row)
        return out

    async def assigned_in_month(
        self, month: date, category_ids: Collection[uuid.UUID]
    ) -> dict[uuid.UUID, Decimal]:
        """{category: assigned} for one month. A category with no row is
        absent, which reads as zero — what `get_or_create` would have made."""
        if not category_ids:
            return {}
        result = await self.session.execute(
            select(BudgetAssignment.category_id, BudgetAssignment.assigned).where(
                BudgetAssignment.category_id.in_(list(category_ids)),
                BudgetAssignment.month == month,
            )
        )
        return {category_id: assigned for category_id, assigned in result.tuples()}

    async def set_month(
        self, budget_id: uuid.UUID, month: date, assigned: Mapping[uuid.UUID, Decimal]
    ) -> dict[uuid.UUID, BudgetAssignment]:
        """Write several categories' assigned for one month in one statement:
        an existing row is updated, a missing one is created holding the
        figure. Returns every row as it now stands.

        One statement, so one snapshot invalidation (`igab.db.invalidation`)
        where the get-or-create-then-update it replaces issued a handful of
        statements and up to two invalidations per envelope.
        `populate_existing` so a row the session already holds reads the new
        figure rather than the one it was loaded with.
        """
        if not assigned:
            return {}
        stmt = pg_insert(BudgetAssignment).values(
            [
                {
                    "id": new_uuid(),
                    "budget_id": budget_id,
                    "category_id": category_id,
                    "month": month,
                    "assigned": amount,
                }
                for category_id, amount in assigned.items()
            ]
        )
        stmt = stmt.on_conflict_do_update(
            constraint="uq_assignment_category_month",
            set_={"assigned": stmt.excluded.assigned, "updated_at": func.now()},
        ).returning(BudgetAssignment)
        rows = await self.session.scalars(stmt, execution_options={"populate_existing": True})
        return {row.category_id: row for row in rows}

    async def get_all_for_budget(self, budget_id: uuid.UUID) -> list[BudgetAssignment]:
        result = await self.session.execute(
            select(BudgetAssignment)
            .where(BudgetAssignment.budget_id == budget_id)
            .order_by(BudgetAssignment.month)
        )
        return list(result.scalars().all())

    async def sum_after_month(self, budget_id: uuid.UUID, month: date) -> Decimal:
        """Total assigned across all months strictly after the given month.

        System-group categories are left out, as the category term of Ready
        to Assign leaves them out: an assignment on an income category
        (refused now, but rows from before exist) was deducted here while its
        category was excluded there. Deleted categories stay IN on purpose —
        an old-style delete left their assignments behind, and this term is
        how that stranded money still shows until the hygiene repair
        releases it (test_category_delete.py pins the figure).
        """
        result = await self.session.execute(
            select(func.coalesce(func.sum(BudgetAssignment.assigned), 0))
            .select_from(BudgetAssignment)
            .join(Category, Category.id == BudgetAssignment.category_id)
            .where(
                BudgetAssignment.budget_id == budget_id,
                BudgetAssignment.month > month,
                not_(IN_SYSTEM_GROUP),
            )
        )
        return Decimal(str(result.scalar_one()))

    async def get_or_create(
        self, budget_id: uuid.UUID, category_id: uuid.UUID, month: date
    ) -> BudgetAssignment:
        result = await self.session.execute(
            select(BudgetAssignment).where(
                BudgetAssignment.category_id == category_id,
                BudgetAssignment.month == month,
            )
        )
        assignment = result.scalar_one_or_none()
        if assignment is None:
            assignment = await self.create(
                budget_id=budget_id,
                category_id=category_id,
                month=month,
                assigned=0,
            )
        return assignment
