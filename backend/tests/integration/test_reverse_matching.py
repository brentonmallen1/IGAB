"""A row entered AFTER the bank's copy of it is already in the register.

The sync's ladder compares an arriving bank record with the rows already
there. Nothing compared the other way: the sync ran at noon, the receipt came
out of a pocket at six, and the two rows sat side by side with no match
record ever written — three such pairs in one household's month.

`TransactionMatchingService.match_entered` asks the same ladder from the bank
row's side. These pin what it then does: fold the bank's copy into the entry,
only ask, or stay out — and that the fold can always be taken back to a
question.
"""

from datetime import date, timedelta
from decimal import Decimal

import pytest
from sqlalchemy import select

from igab.db.models import ChangeLog, Transaction, TransactionMatch
from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
from igab.services.scheduled_transaction_service import (
    ScheduledTransactionCreate,
    ScheduledTransactionService,
)
from igab.services.transaction_service import TransactionCreate, TransactionUpdate
from igab.services.undo_service import UndoService

from .factories import (
    create_account,
    create_budget,
    create_category,
    create_category_group,
    create_payee,
    create_transaction,
    create_user,
    make_services,
)
from .invariants import assert_financial_invariants

TODAY = date(2026, 7, 10)


async def _setup(db_session, user=None):
    services = make_services(db_session)
    user = user or await create_user(db_session)
    budget = await create_budget(db_session, user)
    checking = await create_account(db_session, budget, "Harborstone Checking")
    return services, budget, checking


async def _bank_row(
    services,
    budget,
    account,
    amount,
    day,
    *,
    payee="SQ *CORNER BKRY 0412",
    sync_id="t-bakery",
    posted=True,
) -> Transaction:
    """The bank's copy, written the way the sync writes one."""
    return await services.transactions.create(
        budget.id,
        TransactionCreate(
            account_id=account.id,
            date=day,
            amount=Decimal(amount),
            payee_name=payee,
            import_description=payee,
            sync_id=sync_id,
            sync_source="simplefin",
            cleared="cleared" if posted else "pending",
            approved=False,
            bank_posted_date=day if posted else None,
            bank_amount=Decimal(amount),
            bank_payee=payee,
        ),
    )


async def _enter(services, budget, account, amount, day, *, payee="Corner Bakery", **fields):
    """A person types a row; the entry point then asks about the bank's copy.

    The payee is picked, not typed: a typed name is resolved fuzzily and can
    land on the payee the bank's own descriptor created, which would make
    every pair here a perfect name match.
    """
    picked = await services.payee_repo.find_by_name(budget.id, payee)
    if picked is None:
        picked = await services.payee_repo.create(budget_id=budget.id, name=payee)
    entered = await services.transactions.create(
        budget.id,
        TransactionCreate(
            account_id=account.id,
            date=day,
            amount=Decimal(amount),
            payee_id=picked.id,
            **fields,
        ),
    )
    return entered, await services.matching.match_entered(entered)


async def _pay(services, budget, source, target, amount, day) -> Transaction:
    """What "Make a payment" writes: a transfer, entered from the cash side."""
    return await services.transactions.create(
        budget.id,
        TransactionCreate(
            account_id=source.id,
            date=day,
            amount=-Decimal(amount),
            transfer_account_id=target.id,
        ),
    )


async def _live(db_session, account_id) -> list[Transaction]:
    return list(
        (
            await db_session.execute(
                select(Transaction)
                .where(
                    Transaction.account_id == account_id,
                    Transaction.is_deleted == False,  # noqa: E712
                    Transaction.parent_transaction_id.is_(None),
                )
                .order_by(Transaction.created_at, Transaction.id)
            )
        )
        .scalars()
        .all()
    )


async def _matches(db_session) -> list[TransactionMatch]:
    return list((await db_session.execute(select(TransactionMatch))).scalars().all())


class TestTheBankCopyIsFoldedIn:
    async def test_a_row_typed_after_the_bank_copy_becomes_the_one_row(self, db_session):
        services, budget, checking = await _setup(db_session)
        group = await create_category_group(db_session, budget, "Everyday")
        dining = await create_category(db_session, budget, group, "Dining out")
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)

        entered, outcome = await _enter(
            services, budget, checking, "-23.40", TODAY, category_id=dining.id, memo="team lunch"
        )

        assert outcome is not None and outcome.action == "merged"
        assert (outcome.entered_id, outcome.bank_row_id) == (entered.id, bank.id)
        assert [r.id for r in await _live(db_session, checking.id)] == [entered.id]
        await db_session.refresh(entered)
        assert (entered.sync_id, entered.cleared) == ("t-bakery", "cleared")
        assert entered.bank_posted_date == TODAY
        assert (entered.category_id, entered.memo) == (dining.id, "team lunch")
        assert entered.created_via == "manual", "the person's row, not the bank's"
        await assert_financial_invariants(db_session, budget.id)

    async def test_typed_for_three_days_before_the_posting(self, db_session):
        """The settlement-lag rung, from this side: dated the day of the
        purchase, entered after the bank had already posted it."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY)

        entered, outcome = await _enter(
            services, budget, checking, "-23.40", TODAY - timedelta(days=3)
        )

        assert outcome is not None and outcome.action == "merged"
        await db_session.refresh(entered)
        assert entered.date == TODAY - timedelta(days=3), "the day the person recorded stays"
        assert entered.bank_posted_date == TODAY

    async def test_a_hold_links_and_the_entry_stays_uncleared(self, db_session):
        """The bank has only authorised it. The entry takes the hold's id and
        stays what it was: nothing has posted, so nothing is cleared."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(
            services, budget, checking, "-23.40", TODAY, payee="CORNER BAKERY", posted=False
        )

        entered, outcome = await _enter(services, budget, checking, "-23.40", TODAY)

        assert outcome is not None and outcome.action == "merged"
        await db_session.refresh(entered)
        assert (entered.sync_id, entered.cleared) == ("t-bakery", "uncleared")
        assert entered.bank_posted_date is None

    async def test_a_split_typed_after_the_bank_copy_keeps_its_lines(self, db_session):
        """The bank row matches the split's total. The parent stays and the
        lines stay under it — deleting a split parent orphans live lines that
        go on feeding category activity."""
        services, budget, checking = await _setup(db_session)
        group = await create_category_group(db_session, budget, "Everyday")
        groceries = await create_category(db_session, budget, group, "Groceries")
        household = await create_category(db_session, budget, group, "Household")
        bank = await _bank_row(
            services, budget, checking, "-163.94", TODAY, payee="MARKET STREET 0098"
        )

        header = TransactionCreate(
            account_id=checking.id,
            date=TODAY,
            amount=Decimal("-163.94"),
            payee_name="Market Street",
        )
        parent = await services.transactions.create_split(
            budget.id,
            header,
            [
                TransactionCreate(
                    account_id=checking.id,
                    date=TODAY,
                    amount=Decimal("-100.00"),
                    category_id=groceries.id,
                ),
                TransactionCreate(
                    account_id=checking.id,
                    date=TODAY,
                    amount=Decimal("-63.94"),
                    category_id=household.id,
                ),
            ],
        )
        outcome = await services.matching.match_entered(parent)

        assert outcome is not None and outcome.action == "merged"
        await db_session.refresh(parent)
        await db_session.refresh(bank)
        assert bank.is_deleted and not parent.is_deleted
        assert (parent.is_split, parent.sync_id) == (True, "t-bakery")
        lines = await services.transaction_repo.get_splits(parent.id)
        assert sorted(line.amount for line in lines) == [Decimal("-100.00"), Decimal("-63.94")]
        await assert_financial_invariants(db_session, budget.id)


class TestACardPaymentEnteredByHand:
    """ "Make a payment" writes a transfer, whose payee names the other
    account. The bank's row says "ONLINE PAYMENT THANK YOU". Every payment
    entered that way used to come back as a duplicate to settle by hand."""

    async def test_the_banks_copy_is_folded_into_the_leg(self, db_session):
        services, budget, checking = await _setup(db_session)
        visa = await create_account(db_session, budget, "Sapphire Visa", account_type="credit_card")
        await _bank_row(
            services, budget, checking, "-310.00", TODAY, payee="SAPPHIRE CARD ONLINE PAYMENT"
        )

        leg = await _pay(services, budget, checking, visa, "310.00", TODAY)
        outcome = await services.matching.match_entered(leg)

        assert outcome is not None and outcome.action == "merged"
        assert [r.id for r in await _live(db_session, checking.id)] == [leg.id]
        await db_session.refresh(leg)
        assert leg.transfer_id is not None, "still the payment, not a plain row"
        assert (leg.sync_id, leg.cleared) == ("t-bakery", "cleared")
        await assert_financial_invariants(db_session, budget.id)

    async def test_the_cards_own_copy_is_folded_in_too(self, db_session):
        """A payment is entered once and the bank reports it twice, once per
        account. Only the side it was entered from used to be looked at."""
        services, budget, checking = await _setup(db_session)
        visa = await create_account(db_session, budget, "Sapphire Visa", account_type="credit_card")
        await _bank_row(
            services, budget, checking, "-310.00", TODAY, payee="CARD PAYMENT", sync_id="t-cash"
        )
        await _bank_row(
            services, budget, visa, "310.00", TODAY, payee="PAYMENT THANK YOU", sync_id="t-card"
        )

        leg = await _pay(services, budget, checking, visa, "310.00", TODAY)
        await services.matching.match_entered(leg)

        [cash_side] = await _live(db_session, checking.id)
        [card_side] = await _live(db_session, visa.id)
        assert (cash_side.sync_id, card_side.sync_id) == ("t-cash", "t-card")
        assert cash_side.transfer_id == card_side.id
        await assert_financial_invariants(db_session, budget.id)

    async def test_entered_three_days_before_the_bank_posted_it(self, db_session):
        """The names never agree, by construction. The bank calling its row a
        payment is the agreement."""
        services, budget, checking = await _setup(db_session)
        visa = await create_account(db_session, budget, "Sapphire Visa", account_type="credit_card")
        await _bank_row(services, budget, checking, "-310.00", TODAY, payee="MOBILE PAYMENT 0071")

        leg = await _pay(services, budget, checking, visa, "310.00", TODAY - timedelta(days=3))
        outcome = await services.matching.match_entered(leg)

        assert outcome is not None and outcome.action == "merged"

    async def test_a_purchase_of_the_same_amount_is_only_asked_about(self, db_session):
        services, budget, checking = await _setup(db_session)
        visa = await create_account(db_session, budget, "Sapphire Visa", account_type="credit_card")
        await _bank_row(services, budget, checking, "-310.00", TODAY, payee="HOME DEPOT 4410")

        leg = await _pay(services, budget, checking, visa, "310.00", TODAY - timedelta(days=3))
        outcome = await services.matching.match_entered(leg)

        assert outcome is not None and outcome.action == "review"
        assert len(await _live(db_session, checking.id)) == 2


class TestItOnlyAsks:
    async def test_a_row_dated_after_the_posting(self, db_session):
        """The lag rung reaches one way. A row dated after the bank's date is
        a second purchase more often than a mis-dated one."""
        services, budget, checking = await _setup(db_session)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)

        entered, outcome = await _enter(
            services, budget, checking, "-23.40", TODAY + timedelta(days=3)
        )

        assert outcome is not None and outcome.action == "review"
        assert outcome.batch_id is None
        assert {r.id for r in await _live(db_session, checking.id)} == {bank.id, entered.id}
        [match] = await _matches(db_session)
        # The orientation is load-bearing: `DUPLICATED_IN_REVIEW` reads the
        # person's row off the manual side.
        assert (match.synced_transaction_id, match.manual_transaction_id, match.status) == (
            bank.id,
            entered.id,
            "pending",
        )

    async def test_two_bank_rows_equally_near_one_entry(self, db_session):
        """Two charges of one amount on one day, and one entry. Nothing here
        knows which charge the person meant."""
        services, budget, checking = await _setup(db_session)
        first = await _bank_row(services, budget, checking, "-4.50", TODAY, sync_id="t-1")
        second = await _bank_row(services, budget, checking, "-4.50", TODAY, sync_id="t-2")

        entered, outcome = await _enter(services, budget, checking, "-4.50", TODAY)

        assert outcome is not None and outcome.action == "review"
        assert len(await _live(db_session, checking.id)) == 3
        assert outcome.bank_row_id in {first.id, second.id}
        assert len(await _matches(db_session)) == 1, "one question, not one per bank row"

    @pytest.mark.parametrize("state", ["approved", "reconciled"])
    async def test_a_bank_row_someone_has_already_kept(self, db_session, state):
        """Approved or reconciled, the bank row is a transaction a person has
        looked at and kept — with whatever they filed it under."""
        services, budget, checking = await _setup(db_session)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        if state == "approved":
            await services.transactions.approve(bank.id, budget.id)
        else:
            await services.transaction_repo.update_cleared(bank.id, "reconciled")
        await db_session.refresh(bank)

        entered, outcome = await _enter(services, budget, checking, "-23.40", TODAY)

        assert outcome is not None and outcome.action == "review"
        assert {r.id for r in await _live(db_session, checking.id)} == {bank.id, entered.id}

    async def test_a_bank_row_the_merge_would_keep_instead(self, db_session):
        """The bank row is a transfer leg, so the merge would keep IT and the
        entry just made would vanish into it. That is a question."""
        services, budget, checking = await _setup(db_session)
        savings = await create_account(db_session, budget, "Cascade Point HYSA")
        bank = await _bank_row(
            services, budget, checking, "-500.00", TODAY, payee="TRANSFER TO SAVINGS"
        )
        far = await create_transaction(db_session, budget, savings, "500.00", TODAY)
        await services.transactions.link_legs(budget.id, bank, far)
        await db_session.refresh(bank)
        assert bank.transfer_id == far.id and not bank.approved

        entered, outcome = await _enter(
            services, budget, checking, "-500.00", TODAY, payee="Transfer to savings"
        )

        assert outcome is not None and outcome.action == "review"
        assert not (await db_session.get(Transaction, entered.id)).is_deleted
        await assert_financial_invariants(db_session, budget.id)

    async def test_a_row_the_ai_read(self, db_session):
        """Its date and amount are a reading of a photo, not a statement."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY)

        entered, outcome = await _enter(
            services, budget, checking, "-23.40", TODAY, created_via="ai_receipt", approved=False
        )

        assert outcome is not None and outcome.action == "review"
        assert len(await _live(db_session, checking.id)) == 2

    async def test_two_transfer_legs(self, db_session):
        """Both rows are legs, so the merge would fold the OTHER account's
        two rows together as well. That reach is asked about."""
        services, budget, checking = await _setup(db_session)
        savings = await create_account(db_session, budget, "Cascade Point HYSA")
        bank = await _bank_row(
            services, budget, checking, "-500.00", TODAY, payee="TRANSFER TO SAVINGS"
        )
        far = await create_transaction(db_session, budget, savings, "500.00", TODAY)
        await services.transactions.link_legs(budget.id, bank, far)

        leg = await _pay(services, budget, checking, savings, "500.00", TODAY)
        outcome = await services.matching.match_entered(leg)

        assert outcome is not None and outcome.action == "review"
        assert len(await _live(db_session, checking.id)) == 2
        await assert_financial_invariants(db_session, budget.id)

    async def test_a_file_imported_row_someone_edited(self, db_session):
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY)
        payee = await create_payee(db_session, budget, "Corner Bakery")
        imported = await create_transaction(
            db_session,
            budget,
            checking,
            "-23.40",
            TODAY,
            payee=payee,
            cleared="uncleared",
            import_id="csv-1",
            created_via="import",
        )

        outcome = await services.matching.match_entered(imported)

        assert outcome is not None and outcome.action == "review"


class TestItStaysOut:
    async def test_nothing_from_the_bank_is_near(self, db_session):
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY - timedelta(days=30))
        await _bank_row(services, budget, checking, "-99.00", TODAY, sync_id="t-other")

        _, outcome = await _enter(services, budget, checking, "-23.40", TODAY)

        assert outcome is None
        assert await _matches(db_session) == []

    async def test_the_banks_own_row_is_never_the_entered_side(self, db_session):
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY, sync_id="t-1")
        twin = await _bank_row(services, budget, checking, "-23.40", TODAY, sync_id="t-2")

        assert await services.matching.match_entered(twin) is None

    async def test_a_row_that_already_carries_a_bank_id(self, db_session):
        """A person's row the sync matched is matched; a second bank row of
        its amount is a second charge."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY, sync_id="t-2")
        payee = await create_payee(db_session, budget, "Corner Bakery")
        linked = await create_transaction(
            db_session,
            budget,
            checking,
            "-23.40",
            TODAY,
            payee=payee,
            sync_id="t-1",
            sync_source="simplefin",
            bank_posted_date=TODAY,
            created_via="manual",
        )

        assert await services.matching.match_entered(linked) is None

    async def test_a_bank_row_whose_twin_is_an_earlier_entry(self, db_session):
        """The bank row sits on the day of an entry it has not been matched
        to (a pair from before this existed). A second entry, three days
        back, is not the one its decision picks — and is left alone."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY)
        payee = await create_payee(db_session, budget, "Corner Bakery")
        await create_transaction(
            db_session, budget, checking, "-23.40", TODAY, payee=payee, cleared="uncleared"
        )

        _, outcome = await _enter(services, budget, checking, "-23.40", TODAY - timedelta(days=3))

        assert outcome is None


class TestTakingItBack:
    async def test_undoing_the_merge_leaves_both_rows_and_an_open_question(self, db_session):
        services, budget, checking = await _setup(db_session)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        entered, outcome = await _enter(services, budget, checking, "-23.40", TODAY)
        assert outcome is not None and outcome.batch_id is not None
        await db_session.flush()

        await UndoService(db_session).undo_batch(budget.id, outcome.batch_id)

        assert {r.id for r in await _live(db_session, checking.id)} == {bank.id, entered.id}
        await db_session.refresh(bank)
        await db_session.refresh(entered)
        assert (bank.sync_id, bank.cleared) == ("t-bakery", "cleared")
        assert (entered.sync_id, entered.cleared) == (None, "uncleared")
        [open_pair] = await services.match_repo.get_pending_for_account(checking.id)
        assert open_pair.id == outcome.match_id
        await assert_financial_invariants(db_session, budget.id)

    async def test_keep_separate_is_final(self, db_session):
        """Un-merged, then answered "not the same": neither a later edit of
        the entry nor asking again puts the two back together."""
        services, budget, checking = await _setup(db_session)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        entered, outcome = await _enter(services, budget, checking, "-23.40", TODAY)
        assert outcome is not None and outcome.batch_id is not None
        await db_session.flush()
        await UndoService(db_session).undo_batch(budget.id, outcome.batch_id)
        await services.matching.reject_match(outcome.match_id)

        await db_session.refresh(entered)
        assert await services.matching.match_entered(entered) is None
        moved = await services.transactions.update(
            budget.id, entered.id, TransactionUpdate(date=TODAY - timedelta(days=1))
        )
        assert await services.matching.match_entered(moved) is None
        assert {r.id for r in await _live(db_session, checking.id)} == {bank.id, entered.id}

    async def test_a_pair_answered_no_does_not_stand_in_the_next_ones_way(self, db_session):
        """The bank row was asked about one entry and told no. That entry is
        still the nearest row of its amount; left in the pool it would go on
        winning, and the entry that really is the bank row's would never be
        picked."""
        services, budget, checking = await _setup(db_session)
        bank = await _bank_row(services, budget, checking, "-4.50", TODAY)
        first, asked = await _enter(
            services, budget, checking, "-4.50", TODAY, payee="Unrelated Hardware"
        )
        assert asked is not None and asked.action == "merged" and asked.batch_id is not None
        await db_session.flush()
        await UndoService(db_session).undo_batch(budget.id, asked.batch_id)
        await services.matching.reject_match(asked.match_id)

        second, outcome = await _enter(services, budget, checking, "-4.50", TODAY)

        assert outcome is not None and outcome.action == "merged"
        assert (outcome.entered_id, outcome.bank_row_id) == (second.id, bank.id)
        assert {r.id for r in await _live(db_session, checking.id)} == {first.id, second.id}

    async def test_a_merge_the_app_made_is_filed_as_the_apps(self, db_session):
        """Inside a nightly run the merge is `system`, so a bare ⌘Z the next
        morning cannot land on it (`UNDO_KEY_SOURCES`)."""
        services, budget, checking = await _setup(db_session)
        await _bank_row(services, budget, checking, "-23.40", TODAY)
        entered = await services.transactions.create(
            budget.id,
            TransactionCreate(
                account_id=checking.id,
                date=TODAY,
                amount=Decimal("-23.40"),
                payee_name="Corner Bakery",
            ),
        )

        outcome = await services.matching.match_entered(entered, source="system")

        assert outcome is not None and outcome.batch_id is not None
        await db_session.flush()
        sources = (
            (
                await db_session.execute(
                    select(ChangeLog.source).where(ChangeLog.batch_id == outcome.batch_id)
                )
            )
            .scalars()
            .all()
        )
        assert sources and set(sources) == {"system"}


class TestWhereItIsAsked:
    async def test_create_reports_the_merge_and_one_undo_takes_the_entry_back(
        self, api_client, db_session
    ):
        """An entry and the merge it caused are one step: ⌘Z after adding a
        row takes the row back and the bank's copy returns as it was."""
        services, budget, checking = await _setup(db_session, api_client.test_user)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        await db_session.commit()
        entry = {
            "account_id": str(checking.id),
            "date": TODAY.isoformat(),
            "amount": "-23.40",
            "payee_name": "Corner Bakery",
        }

        r = await api_client.post(f"/api/v1/{budget.id}/transactions", json=entry)

        assert r.status_code == 201, r.text
        body = r.json()
        assert body["bank_match"]["action"] == "merged"
        assert body["bank_match"]["bank_transaction_id"] == str(bank.id)
        assert body["bank_match"]["batch_id"] is not None
        # The row served is the row as merged, not as first written.
        assert (body["cleared"], body["has_sync_source"]) == ("cleared", True)
        assert [str(r.id) for r in await _live(db_session, checking.id)] == [body["id"]]

        undone = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
        assert undone.status_code == 200, undone.text
        [restored] = await _live(db_session, checking.id)
        await db_session.refresh(restored)
        assert (restored.id, restored.sync_id, restored.cleared, restored.approved) == (
            bank.id,
            "t-bakery",
            "cleared",
            False,
        )

    async def test_a_merge_taken_back_is_asked_about_the_next_time(self, api_client, db_session):
        """The way to keep both. Typing the row again makes a new row with no
        rejection against its name, and used to be merged again; after one
        undo the bank row is only ever proposed, and "keep separate" is
        final."""
        services, budget, checking = await _setup(db_session, api_client.test_user)
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        await db_session.commit()
        entry = {
            "account_id": str(checking.id),
            "date": TODAY.isoformat(),
            "amount": "-23.40",
            "payee_name": "Corner Bakery",
        }
        first = await api_client.post(f"/api/v1/{budget.id}/transactions", json=entry)
        assert first.json()["bank_match"]["action"] == "merged"
        await api_client.post(f"/api/v1/{budget.id}/changes/undo")

        again = await api_client.post(f"/api/v1/{budget.id}/transactions", json=entry)

        assert again.status_code == 201, again.text
        assert again.json()["bank_match"]["action"] == "review"
        assert again.json()["bank_match"]["batch_id"] is None
        assert {str(r.id) for r in await _live(db_session, checking.id)} == {
            again.json()["id"],
            str(bank.id),
        }

    async def test_create_says_so_when_there_was_nothing_to_match(self, api_client, db_session):
        services, budget, checking = await _setup(db_session, api_client.test_user)
        await db_session.commit()

        r = await api_client.post(
            f"/api/v1/{budget.id}/transactions",
            json={"account_id": str(checking.id), "date": TODAY.isoformat(), "amount": "-23.40"},
        )

        assert r.status_code == 201, r.text
        assert "bank_match" in r.json() and r.json()["bank_match"] is None

    async def test_an_edit_asks_only_when_it_moved_the_row(self, api_client, db_session):
        """The editor sends every field on every save. Re-filing a category
        is not the moment two rows become one; moving the date onto the bank
        row's is."""
        services, budget, checking = await _setup(db_session, api_client.test_user)
        group = await create_category_group(db_session, budget, "Everyday")
        dining = await create_category(db_session, budget, group, "Dining out")
        bank = await _bank_row(services, budget, checking, "-23.40", TODAY)
        payee = await create_payee(db_session, budget, "Corner Bakery")
        entered = await create_transaction(
            db_session,
            budget,
            checking,
            "-23.40",
            TODAY - timedelta(days=20),
            payee=payee,
            cleared="uncleared",
            created_via="manual",
        )
        await db_session.commit()
        url = f"/api/v1/transactions/{entered.id}"
        params = {"budget_id": str(budget.id)}
        same = {"date": (TODAY - timedelta(days=20)).isoformat(), "amount": "-23.40"}

        refiled = await api_client.patch(
            url, params=params, json={**same, "category_id": str(dining.id)}
        )
        assert refiled.status_code == 200, refiled.text
        assert (refiled.json()["changed"], refiled.json()["bank_match"]) == (True, None)

        moved = await api_client.patch(
            url, params=params, json={"date": TODAY.isoformat(), "amount": "-23.40"}
        )
        assert moved.status_code == 200, moved.text
        assert moved.json()["bank_match"]["action"] == "merged"
        assert moved.json()["category_id"] == str(dining.id)
        assert [r.id for r in await _live(db_session, checking.id)] == [entered.id]
        assert (await db_session.get(Transaction, bank.id)).is_deleted

    async def test_a_schedule_posting_absorbs_the_bank_copy_in_its_own_batch(self, db_session):
        """A bill entered from its schedule after the bank already posted it.
        One undo takes back the posting, the merge and the schedule's advance
        together."""
        services, budget, checking = await _setup(db_session)
        payee = await create_payee(db_session, budget, "Northwind Utilities")
        sched_svc = ScheduledTransactionService(
            ScheduledTransactionRepository(db_session), services.transactions
        )
        sched = await sched_svc.create(
            budget.id,
            ScheduledTransactionCreate(
                account_id=checking.id,
                amount=Decimal("-84.00"),
                frequency="monthly",
                start_date=TODAY,
                payee_id=payee.id,
            ),
        )
        bank = await _bank_row(
            services, budget, checking, "-84.00", TODAY, payee="NORTHWIND UTILITIES WEB PMT"
        )

        await sched_svc.enter_now(sched.id, budget.id)

        [row] = await _live(db_session, checking.id)
        assert (row.created_via, row.sync_id, row.cleared) == ("scheduled", "t-bakery", "cleared")
        await db_session.flush()
        batches = set(
            (
                await db_session.execute(
                    select(ChangeLog.batch_id).where(
                        (ChangeLog.entity_id == row.id)
                        | ((ChangeLog.entity_id == bank.id) & (ChangeLog.action == "delete"))
                    )
                )
            )
            .scalars()
            .all()
        )
        assert len(batches) == 1, "the posting and the merge undo together"
