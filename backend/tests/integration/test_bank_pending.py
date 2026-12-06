"""A person's row matched to a charge the bank has only authorised.

It used to be drawn as two contradictions at once: the link icon said
"matched to your bank" and the cleared column said "not yet confirmed by the
bank". The row is in a state of its own — bank-pending — and the server says
so (`Transaction.bank_pending`, `USER_ROW_ON_HOLD`), from the same expression
the sync's absence judgment reads.

It is a state, not a `cleared` value: a stored `pending` on a person's row is
what the hold sweep removes and what every balance leaves out.
"""

from datetime import date, timedelta
from decimal import Decimal

from sqlalchemy import select

from igab.db.models import Transaction
from igab.repositories.txn_filters import user_row_linked_to_hold
from igab.services.transaction_service import SplitSpec

from .factories import create_payee, create_transaction
from .invariants import assert_financial_invariants
from .test_reverse_matching import _bank_row, _enter, _setup

TODAY = date(2026, 7, 10)


async def _served(services, account_id) -> dict:
    rows = await services.transaction_repo.get_for_account(account_id)
    return {row.id: row.bank_pending for row in rows}


class TestWhatReadsBankPending:
    async def test_an_entry_matched_to_a_hold(self, db_session):
        services, budget, checking = await _setup(db_session)
        await _bank_row(
            services, budget, checking, "-23.40", TODAY, payee="CORNER BAKERY", posted=False
        )

        entered, outcome = await _enter(services, budget, checking, "-23.40", TODAY)

        assert outcome is not None and outcome.action == "merged"
        assert await _served(services, checking.id) == {entered.id: True}
        # Counted, unlike the hold it took the place of: the person spent it.
        assert await services.account_repo.get_balance(checking.id) == Decimal("-23.40")

    async def test_nothing_else_does(self, db_session):
        """Each neighbouring state, by name: a hold the sync wrote, an entry
        nothing is linked to, an entry whose charge has posted, and an entry
        the person ticked off ahead of the bank."""
        services, budget, checking = await _setup(db_session)
        payee = await create_payee(db_session, budget, "Corner Bakery")
        hold = await _bank_row(
            services, budget, checking, "-9.00", TODAY, sync_id="t-hold", posted=False
        )
        unlinked = await create_transaction(
            db_session, budget, checking, "-10.00", TODAY, payee=payee, cleared="uncleared"
        )
        posted = await create_transaction(
            db_session,
            budget,
            checking,
            "-11.00",
            TODAY,
            payee=payee,
            cleared="cleared",
            sync_id="t-posted",
            sync_source="simplefin",
            bank_posted_date=TODAY,
        )
        ticked_early = await create_transaction(
            db_session,
            budget,
            checking,
            "-12.00",
            TODAY,
            payee=payee,
            cleared="cleared",
            sync_id="t-early",
            sync_source="simplefin",
        )
        await db_session.flush()

        assert await _served(services, checking.id) == {
            hold.id: False,
            unlinked.id: False,
            posted.id: False,
            ticked_early.id: False,
        }

    async def test_it_is_exactly_what_the_sync_judges_by_absence(self, db_session):
        """One expression, two readers. What the register calls bank-pending
        is what a sync will clear or release, row for row."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(
            services, budget, checking, "-23.40", TODAY, payee="CORNER BAKERY", posted=False
        )
        entered, _ = await _enter(services, budget, checking, "-23.40", TODAY)
        await _bank_row(services, budget, checking, "-9.00", TODAY, sync_id="t-other", posted=False)
        await _enter(services, budget, checking, "-77.00", TODAY, payee="Unrelated Hardware")

        judged = set(
            (
                await db_session.execute(
                    select(Transaction.id).where(
                        Transaction.account_id == checking.id,
                        Transaction.is_deleted == False,  # noqa: E712
                        user_row_linked_to_hold("simplefin"),
                    )
                )
            )
            .scalars()
            .all()
        )

        served = await _served(services, checking.id)
        assert judged == {row_id for row_id, flag in served.items() if flag} == {entered.id}


class TestItClearsWhenTheChargePosts:
    async def test_the_same_amount_clears_the_row_and_the_state_ends(self, db_session):
        from igab.domain.bank_posting import FeedRecord

        services, budget, checking = await _setup(db_session)
        await _bank_row(
            services, budget, checking, "-23.40", TODAY, payee="CORNER BAKERY", posted=False
        )
        entered, _ = await _enter(services, budget, checking, "-23.40", TODAY)
        await db_session.refresh(entered)

        posting = FeedRecord(
            amount=Decimal("-23.40"),
            date=TODAY + timedelta(days=1),
            posted=True,
            payee="CORNER BAKERY",
            description="CORNER BAKERY POS",
            sync_id="t-bakery",
        )
        await services.transactions.apply_bank_posting(entered, posting, confirmed=False)

        row = await services.transaction_repo.get_or_raise(entered.id)
        assert (row.cleared, row.bank_pending) == ("cleared", False)
        assert row.date == TODAY, "the day the person recorded stays"


class TestAHoldThatSurvivesAMerge:
    async def test_the_entry_stays_in_the_balance(self, db_session):
        """The hold had been split, so the merge keeps IT. `pending` and
        `uncleared` used to tie, and a tie is the survivor's: the merged row
        read `pending`, and the person's entry left the account balance until
        the charge posted. It reads uncleared, and bank-pending."""
        services, budget, checking = await _setup(db_session)
        hold = await _bank_row(
            services, budget, checking, "-60.00", TODAY, payee="MARKET STREET 0098", posted=False
        )
        await services.transactions.convert_to_split(
            budget.id,
            hold.id,
            [SplitSpec(amount=Decimal("-45.00")), SplitSpec(amount=Decimal("-15.00"))],
        )
        payee = await create_payee(db_session, budget, "Market Street")
        entry = await create_transaction(
            db_session, budget, checking, "-60.00", TODAY, payee=payee, cleared="uncleared"
        )
        await db_session.flush()
        assert await services.account_repo.get_balance(checking.id) == Decimal("-60.00")

        survivor = await services.transactions.merge(budget.id, [hold.id, entry.id])

        assert survivor.id == hold.id, "the split is the row that stays"
        row = await services.transaction_repo.get_or_raise(hold.id)
        assert (row.cleared, row.bank_pending) == ("uncleared", True)
        lines = await services.transaction_repo.get_splits(hold.id)
        assert {line.cleared for line in lines} == {"uncleared"}
        assert await services.account_repo.get_balance(checking.id) == Decimal("-60.00")
        await assert_financial_invariants(db_session, budget.id)


async def test_the_register_serves_it(api_client, db_session):
    services, budget, checking = await _setup(db_session, api_client.test_user)
    await _bank_row(
        services, budget, checking, "-23.40", TODAY, payee="CORNER BAKERY", posted=False
    )
    entered, _ = await _enter(services, budget, checking, "-23.40", TODAY)
    await db_session.commit()

    listed = await api_client.get(f"/api/v1/accounts/{checking.id}/transactions")
    assert listed.status_code == 200, listed.text
    [row] = listed.json()
    assert (row["id"], row["bank_pending"], row["cleared"]) == (str(entered.id), True, "uncleared")

    one = await api_client.get(f"/api/v1/transactions/{entered.id}")
    assert one.json()["bank_pending"] is True
