"""The payee list's usage figures, and deleting several payees at once.

"Which payees does nothing use?" could not be answered from the Payees page:
last-used was served and never shown, schedules were not counted at all, and
deleting meant one confirm per row. The list now carries what the page needs
to decide, and a bulk delete removes them as one undoable step.
"""

from datetime import date

from .factories import (
    create_account,
    create_budget,
    create_payee,
    create_scheduled_transaction,
    create_transaction,
    make_services,
)

JAN_5 = date(2026, 1, 5)
MAR_9 = date(2026, 3, 9)


async def _listed(api_client, budget) -> dict[str, dict]:
    resp = await api_client.get(f"/api/v1/{budget.id}/payees")
    assert resp.status_code == 200
    return {row["name"]: row for row in resp.json()}


async def test_the_list_counts_transactions_and_names_the_latest(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    checking = await create_account(db_session, budget, "Checking")
    grocer = await create_payee(db_session, budget, "Corner Grocer")
    await create_payee(db_session, budget, "Harborstone Fuel")
    await create_transaction(db_session, budget, checking, "-20.00", JAN_5, payee=grocer)
    await create_transaction(db_session, budget, checking, "-35.00", MAR_9, payee=grocer)

    listed = await _listed(api_client, budget)

    assert listed["Corner Grocer"]["transaction_count"] == 2
    assert listed["Corner Grocer"]["last_used"] == "2026-03-09"
    assert listed["Harborstone Fuel"]["transaction_count"] == 0
    assert listed["Harborstone Fuel"]["last_used"] is None
    assert listed["Harborstone Fuel"]["scheduled_count"] == 0


async def test_a_deleted_transaction_does_not_keep_a_payee_in_use(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    checking = await create_account(db_session, budget, "Checking")
    grocer = await create_payee(db_session, budget, "Corner Grocer")
    txn = await create_transaction(db_session, budget, checking, "-20.00", JAN_5, payee=grocer)
    services = make_services(db_session)
    await services.transactions.delete(budget.id, txn.id)
    await db_session.commit()

    listed = await _listed(api_client, budget)

    assert listed["Corner Grocer"]["transaction_count"] == 0
    assert listed["Corner Grocer"]["last_used"] is None


async def test_a_schedule_counts_as_use_before_it_has_ever_posted(api_client, db_session):
    """Sorted by transaction count, the payee next month's rent will post
    under sits among the leftovers with a zero beside it."""
    budget = await create_budget(db_session, api_client.test_user)
    checking = await create_account(db_session, budget, "Checking")
    landlord = await create_payee(db_session, budget, "Lakeside Property")
    await create_scheduled_transaction(
        db_session, budget, checking, "-900.00", "monthly", MAR_9, payee=landlord
    )

    listed = await _listed(api_client, budget)

    assert listed["Lakeside Property"]["transaction_count"] == 0
    assert listed["Lakeside Property"]["scheduled_count"] == 1


async def test_bulk_delete_removes_them_and_one_undo_brings_them_all_back(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    one = await create_payee(db_session, budget, "CORNER GROCER #0412")
    two = await create_payee(db_session, budget, "Harborstone Fuel 4821")
    await create_payee(db_session, budget, "Corner Grocer")

    resp = await api_client.post(
        f"/api/v1/{budget.id}/payees/bulk-delete",
        json={"payee_ids": [str(one.id), str(two.id)]},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert sorted(body["updated"]) == sorted([str(one.id), str(two.id)])
    assert body["failed"] == []
    assert set(await _listed(api_client, budget)) == {"Corner Grocer"}

    undone = await api_client.post(f"/api/v1/{budget.id}/changes/batch/{body['batch_id']}/undo")
    assert undone.status_code == 200
    assert set(await _listed(api_client, budget)) == {
        "CORNER GROCER #0412",
        "Harborstone Fuel 4821",
        "Corner Grocer",
    }


async def test_bulk_delete_reports_what_it_would_not_delete(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    other_budget = await create_budget(db_session, api_client.test_user)
    savings = await create_account(db_session, budget, "Cascade Point HYSA")
    mine = await create_payee(db_session, budget, "Harborstone Fuel 4821")
    transfer = await create_payee(
        db_session, budget, "Transfer: Cascade Point HYSA", transfer_account_id=savings.id
    )
    theirs = await create_payee(db_session, other_budget, "Corner Grocer")

    resp = await api_client.post(
        f"/api/v1/{budget.id}/payees/bulk-delete",
        json={"payee_ids": [str(mine.id), str(transfer.id), str(theirs.id)]},
    )

    assert resp.status_code == 200
    body = resp.json()
    assert body["updated"] == [str(mine.id)]
    reasons = {item["id"]: item["reason"] for item in body["failed"]}
    assert "transfer payee" in reasons[str(transfer.id)]
    # Another budget's payee is not found here — and is still there.
    assert reasons[str(theirs.id)] == "Payee not found"
    assert set(await _listed(api_client, other_budget)) == {"Corner Grocer"}


async def test_bulk_delete_of_nothing_deletable_opens_no_undo_batch(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    savings = await create_account(db_session, budget, "Cascade Point HYSA")
    transfer = await create_payee(
        db_session, budget, "Transfer: Cascade Point HYSA", transfer_account_id=savings.id
    )

    resp = await api_client.post(
        f"/api/v1/{budget.id}/payees/bulk-delete", json={"payee_ids": [str(transfer.id)]}
    )

    assert resp.status_code == 200
    assert resp.json()["updated"] == []
    assert resp.json()["batch_id"] is None


async def test_one_delete_refuses_a_transfer_payee_too(api_client, db_session):
    budget = await create_budget(db_session, api_client.test_user)
    savings = await create_account(db_session, budget, "Cascade Point HYSA")
    transfer = await create_payee(
        db_session, budget, "Transfer: Cascade Point HYSA", transfer_account_id=savings.id
    )

    resp = await api_client.delete(f"/api/v1/payees/{transfer.id}")

    assert resp.status_code == 400
    assert "transfer payee" in resp.json()["detail"]
