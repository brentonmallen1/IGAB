"""Which categories carry a tag: one answer (`category_filters.carries_system_tag`).

It was asked three ways — `TagRepository.get_category_ids_by_system_keys`, the
necessity family's "has the household chosen anything" count, and the
Dispensable report's count — and only the last left out a deleted category.
A tag outlives the category it was on, so the other two kept counting an
envelope the household had deleted. Each case below is one reader that
disagreed, named by what it used to say.
"""

from datetime import date

from igab.domain.activity_class import NecessityTier
from igab.repositories.tag_repo import TagRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.services.dispensable import dispensable
from igab.services.report_basics import subscriptions_report

from .factories import (
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_transaction,
    create_user,
    tag_with_system_tags,
)

TODAY = date(2026, 6, 15)


async def _household(db_session, key: str):
    """A budget with one live and one deleted category, both tagged `key`."""
    user = await create_user(db_session)
    budget = await create_budget(db_session, user)
    group = await create_category_group(db_session, budget, "Everyday")
    live = await create_category(db_session, budget, group, "Coffee")
    gone = await create_category(db_session, budget, group, "Old Coffee")
    await tag_with_system_tags(db_session, live, key)
    await tag_with_system_tags(db_session, gone, key)
    gone.is_deleted = True
    await db_session.flush()
    return budget, live, gone


async def test_the_ids_leave_out_a_deleted_category(db_session):
    """`get_category_ids_by_system_keys` returned the deleted one too."""
    budget, live, _gone = await _household(db_session, "dispensable")
    ids = await TagRepository(db_session).get_category_ids_by_system_keys(
        budget.id, ["dispensable"]
    )
    assert ids == {live.id}


async def test_the_dispensable_count_leaves_out_a_deleted_category(db_session):
    """The one reader that already agreed — pinned so it keeps agreeing."""
    budget, *_ = await _household(db_session, "dispensable")
    r = await dispensable(db_session, budget.id, date(2026, 5, 1), date(2026, 5, 31), TODAY)
    assert r["tagged_category_count"] == 1


async def test_a_deleted_essential_category_is_nothing_chosen(db_session):
    """The necessity count said "tag" with only a deleted Essential envelope
    left — a basis the figures could not stand on, since a deleted envelope
    holds no rows: cost of living 0.00, and the "nothing tagged yet" note
    suppressed. It is "all" now, the honest answer."""
    budget, live, _gone = await _household(db_session, "essential")
    repo = TransactionRepository(db_session)
    assert await repo.necessity_basis(budget.id, NecessityTier.ESSENTIAL) == "tag"

    live.is_deleted = True
    await db_session.flush()

    assert await repo.necessity_basis(budget.id, NecessityTier.ESSENTIAL) == "all"


async def test_subscriptions_count_no_deleted_category_among_the_tagged(db_session):
    """It read "1 of 2 tagged categories charged", the deleted envelope in the 2."""
    budget, live, _gone = await _household(db_session, "subscription")
    checking = await create_account(db_session, budget, "Harborstone Checking")
    await create_transaction(
        db_session, budget, checking, "-15.00", date(2026, 6, 5), category=live
    )

    summary = (await subscriptions_report(db_session, budget.id, months=12, today=TODAY))["summary"]

    assert summary["charged_categories"] == 1
    assert summary["tagged_categories"] == 1
