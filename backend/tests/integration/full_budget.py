"""One budget that touches every table in its own entity graph.

Shared because more than one test needs the same thing: the delete test proves
the graph goes away, and the snapshot round-trip proves it survives a trip
through a file. Both are worthless against a budget that only populates the
tables someone remembered.

``test_budget_scope.py`` decides which tables exist; ``budget_rows.row_counts``
counts them; this builds them. The pairing is the point — when a new table
lands, the guard names it and the count fails at zero, instead of everything
passing while the table is quietly missed.

Fictional data only: this repository is public (CLAUDE.md).
"""

import hashlib
from dataclasses import dataclass, field
from datetime import UTC, date, datetime, timedelta
from decimal import Decimal
from uuid import UUID

from sqlalchemy import func
from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import (
    AccountCardEnding,
    AccountType,
    AIAction,
    AICall,
    AICallPayload,
    AIConversation,
    AIJob,
    AIJobView,
    AIMemory,
    AIMessage,
    ApiKey,
    ApiKeyBudget,
    AssetValuation,
    Budget,
    BudgetFilter,
    BudgetFilterCategory,
    BudgetFilterTag,
    BudgetMove,
    BudgetSnapshotMeta,
    BudgetView,
    BudgetViewGroup,
    BudgetViewPlacement,
    CategoryMonthSnapshot,
    CategoryPlan,
    CategoryTarget,
    ChangeLog,
    CreditScore,
    GuideBinding,
    GuideState,
    ImportAnchor,
    ImportBatch,
    ImportPlanMonth,
    PageSnapshot,
    PropertyProfile,
    PropertyValuationSettings,
    ReconciliationSnapshot,
    SyncRun,
    SyncRunAccount,
    TransactionAttachment,
    TransactionMatch,
    User,
    VehicleProfile,
    VehicleValuationSettings,
    WishlistItem,
    WishlistTag,
    category_tags,
    payee_tags,
    wishlist_item_tags,
    wishlist_mark_seen,
)
from igab.repositories.tag_repo import seed_system_tags

from .factories import (
    add_budget_member,
    create_account,
    create_budget,
    create_budget_assignment,
    create_category,
    create_category_group,
    create_liability,
    create_liability_snapshot,
    create_payee,
    create_scheduled_transaction,
    create_simplefin_connection,
    create_tag,
    create_transaction,
    create_user,
)

TODAY = date.today()
MONTH = TODAY.replace(day=1)


@dataclass
class FullBudget:
    """Handles into a built budget, for the assertions that need a specific
    row rather than a count."""

    budget: Budget
    owner: User
    member: User
    account_ids: list[UUID] = field(default_factory=list)
    category_id: UUID | None = None
    group_id: UUID | None = None
    payee_id: UUID | None = None
    tag_id: UUID | None = None
    filter_id: UUID | None = None
    view_id: UUID | None = None
    liability_ids: list[UUID] = field(default_factory=list)
    transaction_ids: list[UUID] = field(default_factory=list)
    scheduled_id: UUID | None = None
    import_batch_id: UUID | None = None
    custom_account_type_id: UUID | None = None
    connection_id: UUID | None = None

    @property
    def id(self) -> UUID:
        return self.budget.id


async def mark_snapshot_cache_valid(session: AsyncSession, budget_id: UUID) -> None:
    """Give the budget its ``budget_snapshot_meta`` row — the one table the
    fixture cannot fill for itself.

    ``igab.db.invalidation`` deletes **every** meta row, for every budget, on
    any write touching a transaction, assignment or category. Presence of the
    row is the sole "this cache is valid" signal, so building a second budget
    wipes the first one's. Call this after every other write is done, which is
    also when production writes it: at the end of a rebuild.
    """
    session.add(BudgetSnapshotMeta(budget_id=budget_id))
    await session.flush()


async def build_full_budget(session: AsyncSession, owner: User) -> FullBudget:
    """Populate every table a budget owns, directly or through a parent."""
    budget = await create_budget(session, owner)
    # create_budget seeds the account-type registry but not the system tags;
    # every real creation path seeds both, and a fixture that skips them
    # cannot tell "the importer seeded these" from "the copy grew rows".
    await seed_system_tags(session, budget.id)

    # A second member: authorization rows are budget-owned, and a restore that
    # loses them locks someone out of their own budget.
    member = await create_user(session)
    await add_budget_member(session, budget, member)

    # A custom account type — the system rows are seeded for every budget, so
    # only a custom one proves the registry itself travels.
    custom_type = AccountType(
        budget_id=budget.id,
        key="crypto_wallet",
        label="Crypto Wallet",
        classification="asset",
        default_on_budget=False,
        is_system=False,
        sort_order=90,
    )
    session.add(custom_type)
    await session.flush()

    group = await create_category_group(session, budget)
    category = await create_category(session, budget, group)
    payee = await create_payee(session, budget, default_category_id=category.id)
    checking = await create_account(session, budget)
    savings = await create_account(session, budget, account_type="savings")
    loan = await create_account(session, budget, account_type="loan", on_budget=False)

    plain = await create_transaction(
        session, budget, checking, "-50.00", TODAY, category=category, payee=payee
    )
    parent = await create_transaction(session, budget, checking, "-90.00", TODAY, is_split=True)
    await create_transaction(
        session,
        budget,
        checking,
        "-40.00",
        TODAY,
        category=category,
        parent_transaction_id=parent.id,
    )
    await create_transaction(
        session,
        budget,
        checking,
        "-50.00",
        TODAY,
        category=category,
        parent_transaction_id=parent.id,
    )
    leg_out = await create_transaction(session, budget, checking, "-200.00", TODAY)
    leg_in = await create_transaction(
        session, budget, savings, "200.00", TODAY, transfer_id=leg_out.id
    )
    leg_out.transfer_id = leg_in.id
    manual = await create_transaction(session, budget, checking, "-15.00", TODAY)
    synced = await create_transaction(
        session,
        budget,
        checking,
        "-15.00",
        TODAY,
        sync_id=f"sync-{budget.id}",
        sync_source="simplefin",
    )
    synced.linked_transaction_id = manual.id

    await create_budget_assignment(session, budget, category, MONTH, "100.00")
    scheduled = await create_scheduled_transaction(
        session,
        budget,
        checking,
        "-20.00",
        "monthly",
        TODAY + timedelta(days=10),
        category=category,
        payee=payee,
    )

    # The two id columns with no foreign key to declare them. Both are carried
    # on a real transaction so a copy that forgets to remap them is visible in
    # the round-trip rather than only in budget_scope's declarations.
    batch = ImportBatch(
        budget_id=budget.id,
        source="csv",
        source_file_name="statement.csv",
        transactions_imported=1,
    )
    session.add(batch)
    await session.flush()
    imported = await create_transaction(
        session, budget, checking, "-31.75", TODAY, category=category
    )
    imported.import_batch_id = batch.id
    from_schedule = await create_transaction(
        session, budget, checking, "-20.00", TODAY, category=category
    )
    from_schedule.scheduled_transaction_id = scheduled.id

    managed = await create_liability(session, budget, linked_account_id=loan.id)
    unmanaged = await create_liability(session, budget, manual_balance=Decimal("500.00"))
    await create_liability_snapshot(session, unmanaged, TODAY, Decimal("500.00"))

    # A valued asset securing the managed debt: covers `assets` and
    # `asset_value_snapshots` in the cascade/snapshot graph, and the
    # non-unique linked_asset_id edge.
    from igab.repositories.asset_repo import AssetRepository

    asset_repo = AssetRepository(session)
    asset = await asset_repo.create(
        budget_id=budget.id,
        name="Maple St House",
        asset_type="property",
        acquired_on=date(2019, 5, 3),
    )
    await asset_repo.upsert_value(asset, TODAY, Decimal("300000.00"))
    managed.linked_asset_id = asset.id
    # Its value read online: the budget's settings, the house's address,
    # and one estimator's figure. The key is a placeholder ciphertext — the
    # snapshot must leave it behind whatever it holds.
    session.add(
        PropertyValuationSettings(
            budget_id=budget.id,
            api_key_encrypted="not-a-real-ciphertext",
            cadence="weekly",
            providers=["zillow", "realtor"],
        )
    )
    session.add(
        PropertyProfile(asset_id=asset.id, address="41 Harborstone Lane, Springfield", enabled=True)
    )
    session.add(
        AssetValuation(
            asset_id=asset.id, kind="value", estimator="zillow", date=TODAY, value=Decimal("301000")
        )
    )
    # A car read from CarAPI: its own settings row and description.
    car = await asset_repo.create(budget_id=budget.id, name="Cedar Wagon", asset_type="vehicle")
    session.add(
        VehicleValuationSettings(
            budget_id=budget.id, api_key_encrypted="not-a-real-ciphertext", cadence="weekly"
        )
    )
    session.add(
        VehicleProfile(
            asset_id=car.id,
            make="Toyota",
            model="Camry",
            year=2019,
            odometer_miles=42000,
            enabled=True,
        )
    )
    await session.flush()

    tag = await create_tag(session, budget)
    await session.execute(category_tags.insert().values(category_id=category.id, tag_id=tag.id))
    await session.execute(payee_tags.insert().values(payee_id=payee.id, tag_id=tag.id))

    saved_filter = BudgetFilter(budget_id=budget.id, name="Filter")
    session.add(
        CreditScore(budget_id=budget.id, recorded_on=date(2026, 8, 1), score=742, bureau="experian")
    )
    # A debit card on the checking account, as a receipt scan would read it.
    session.add(
        AccountCardEnding(
            budget_id=budget.id, account_id=checking.id, last4="4417", label="Debit card"
        )
    )
    session.add(saved_filter)
    view = BudgetView(budget_id=budget.id, name="View")
    session.add(view)
    await session.flush()
    view_group = BudgetViewGroup(view_id=view.id, name="Need")
    session.add(view_group)
    wish_tag = WishlistTag(budget_id=budget.id, name="Kitchen")
    wish = WishlistItem(
        budget_id=budget.id,
        name="Range hood",
        vendor="Copperpot Kitchen",
        price=Decimal("340.00"),
        category_id=category.id,
        added_on=date(2026, 8, 1),
    )
    session.add_all([wish_tag, wish])
    attachment = TransactionAttachment(
        transaction_id=plain.id,
        filename="r.webp",
        original_filename="r.jpg",
        content_type="image/webp",
        file_size=123,
    )
    session.add(attachment)
    await session.flush()
    await session.execute(wishlist_item_tags.insert().values(wish_id=wish.id, tag_id=wish_tag.id))
    # A price someone saw and entered by hand: the household's own record,
    # carried by a snapshot onto the item's new id. (The page's reading
    # below is not: `PARTLY_CARRIED`.)
    session.add(
        PageSnapshot(
            budget_id=budget.id,
            wish_id=wish.id,
            price=Decimal("319.00"),
            currency="USD",
            source="hand",
            note="In store",
            seen_on=date(2026, 8, 20),
            seen_at=datetime(2026, 8, 20, 23, 0, tzinfo=UTC),
        )
    )
    await session.execute(
        wishlist_mark_seen.insert().values(wish_id=wish.id, user_id=owner.id, seen_at=func.now())
    )

    ai_job = AIJob(
        budget_id=budget.id,
        kind="categorize",
        payload={"transaction_id": str(plain.id)},
        transaction_id=plain.id,
    )
    session.add(ai_job)
    await session.flush()
    session.add(AIJobView(job_id=ai_job.id, attachment_id=attachment.id, position=0))
    session.add_all(
        [
            BudgetFilterCategory(filter_id=saved_filter.id, category_id=category.id),
            BudgetFilterTag(filter_id=saved_filter.id, tag_id=tag.id),
            BudgetViewPlacement(view_id=view.id, category_id=category.id, group_id=view_group.id),
            CategoryTarget(
                category_id=category.id,
                target_type="monthly_funding",
                target_amount=Decimal("100.00"),
            ),
            ReconciliationSnapshot(
                account_id=checking.id,
                statement_balance=Decimal("0"),
                cleared_balance=Decimal("0"),
            ),
            BudgetMove(
                budget_id=budget.id,
                month=MONTH,
                from_category_id=None,
                to_category_id=category.id,
                amount=Decimal("25.00"),
            ),
            TransactionMatch(
                synced_transaction_id=synced.id,
                manual_transaction_id=manual.id,
                confidence_score=Decimal("0.90"),
            ),
            ChangeLog(
                budget_id=budget.id,
                entity_type="transaction",
                entity_id=plain.id,
                action="create",
                after={"amount": "-50.00"},
                user_id=owner.id,
            ),
            ai_job,
            GuideState(budget_id=budget.id, key="roadmap_position", value={"step": 2}),
            # An import anchor pair — a category opening and a card reserve —
            # so snapshots carry the table and budget delete cascades it.
            # Fictional figures, dated well before the fixture's activity so
            # the walks' truncation does not hide the rows this fixture's
            # OTHER assertions rely on.
            # Inert on purpose: a zero category opening (the importer writes
            # zeros too) and a reserve on a non-card account, so the fixture's
            # existing balance assertions keep meaning what they meant.
            ImportAnchor(
                budget_id=budget.id,
                month=date(2020, 1, 1),
                kind="available",
                category_id=category.id,
                amount=Decimal("0"),
            ),
            ImportAnchor(
                budget_id=budget.id,
                month=date(2020, 1, 1),
                kind="reserve",
                account_id=savings.id,
                amount=Decimal("150"),
            ),
            # YNAB's own figures for a month of the import, one row naming a
            # category and one whose category never arrived (SET NULL keeps it).
            ImportPlanMonth(
                budget_id=budget.id,
                month=date(2019, 12, 1),
                position=0,
                category_group="Everyday",
                category=category.name,
                category_id=category.id,
                income=False,
                assigned=Decimal("100"),
                activity=Decimal("-40"),
                available=Decimal("60"),
            ),
            ImportPlanMonth(
                budget_id=budget.id,
                month=date(2019, 12, 1),
                position=1,
                category_group="Everyday",
                category="Long Gone",
                category_id=None,
                income=False,
                assigned=Decimal("0"),
                activity=None,
                available=None,
            ),
            CategoryPlan(
                budget_id=budget.id,
                name="Paycheck plan",
                payload={
                    "schema_version": 1,
                    "monthly_income_cents": 520000,
                    "cadence": "biweekly",
                    "paycheck_count_override": None,
                    "paychecks": [
                        {
                            "id": "5f0a1b2c-3d4e-4f50-8a6b-7c8d9e0f1a2b",
                            "income_override_cents": None,
                            "items": [
                                {
                                    "id": "6a1b2c3d-4e5f-4a60-9b7c-8d9e0f1a2b3c",
                                    "category_id": str(category.id),
                                    "name": "Groceries",
                                    "due_day": 15,
                                    "amount_cents": 45000,
                                }
                            ],
                        }
                    ],
                },
            ),
            # One binding per mode: the precedence rules in guide/bindings.py
            # only mean anything if all four survive a copy.
            GuideBinding(
                budget_id=budget.id,
                concept_key="emergency_fund",
                mode="manual",
                entity_type="category",
                entity_id=category.id,
            ),
            GuideBinding(
                budget_id=budget.id,
                concept_key="retirement",
                mode="external",
                amount=Decimal("1200.00"),
                as_of=TODAY,
            ),
            GuideBinding(budget_id=budget.id, concept_key="will", mode="dismissed"),
            GuideBinding(budget_id=budget.id, concept_key="insurance", mode="answer", answer=True),
            # A derived cache, but a budget-owned row like any other: a delete
            # must take it, and a restore must not leave a stale one
            # describing a budget that no longer looks like that.
            CategoryMonthSnapshot(
                budget_id=budget.id,
                category_id=category.id,
                month=MONTH,
                assigned=Decimal("100.00"),
                activity=Decimal("-140.00"),
                available=Decimal("-40.00"),
            ),
        ]
    )
    await session.flush()

    # A soft-deleted row of every soft-deleting kind. Undo restores these, so
    # a snapshot that quietly drops them loses history the app promises.
    deleted_account = await create_account(
        session, budget, "Closed Card", account_type="credit_card"
    )
    deleted_account.is_deleted = True
    deleted_group = await create_category_group(session, budget, "Retired Group")
    deleted_group.is_deleted = True
    deleted_category = await create_category(session, budget, deleted_group, "Retired")
    deleted_category.is_deleted = True
    deleted_payee = await create_payee(session, budget, "Old Payee")
    deleted_payee.is_deleted = True
    deleted_txn = await create_transaction(
        session, budget, checking, "-9.99", TODAY, is_deleted=True
    )
    deleted_scheduled = await create_scheduled_transaction(
        session, budget, checking, "-5.00", "monthly", TODAY + timedelta(days=20)
    )
    deleted_scheduled.is_deleted = True
    deleted_tag = await create_tag(session, budget, "Retired Tag")
    deleted_tag.is_deleted = True
    deleted_liability = await create_liability(session, budget, manual_balance=Decimal("10.00"))
    deleted_liability.is_deleted = True
    deleted_filter = BudgetFilter(budget_id=budget.id, name="Old Filter", is_deleted=True)
    deleted_view = BudgetView(budget_id=budget.id, name="Old View", is_deleted=True)
    session.add_all([deleted_filter, deleted_view])
    await session.flush()

    # A chat thread and the model calls behind it. Every figure and name here
    # is invented, per the personal-data rule: a fixture that looks like a bank
    # feed is exactly where a real payee slips in.
    #
    # These four tables are SNAPSHOT_OMITTED, so the snapshot suites assert
    # they arrive EMPTY in a copy. Budget delete must still take them, which is
    # what having rows here proves.
    conversation = AIConversation(
        budget_id=budget.id,
        user_id=owner.id,
        title="Why is Groceries overspent?",
    )
    session.add(conversation)
    await session.flush()

    tool_call = AICall(
        budget_id=budget.id,
        feature="chat",
        model="gemma4:31b",
        host="http://localhost:11434",
        endpoint="chat",
        status="ok",
        round=0,
        duration_ms=1200,
        prompt_tokens=820,
        completion_tokens=140,
        tool_call_count=1,
        conversation_id=conversation.id,
    )
    # An installation-level call: budget_id is null, so a budget delete must
    # leave it standing while taking the one above.
    probe_call = AICall(
        budget_id=None,
        feature="receipt_gate",
        model="gemma4:31b",
        host="http://localhost:11434",
        endpoint="generate",
        status="error",
        error="TimeoutError: probe",
        round=0,
    )
    session.add_all([tool_call, probe_call])
    await session.flush()

    session.add_all(
        [
            AICallPayload(
                ai_call_id=tool_call.id,
                request={"system": "You are a budgeting assistant.", "messages": []},
                response="Groceries is over because two shops landed late.",
                tool_trace=[{"name": "spending_by_category", "arguments": {"months": 1}}],
            ),
            AIMessage(
                conversation_id=conversation.id,
                role="user",
                content="Why is Groceries overspent?",
                page_context={"kind": "budget", "month": "2026-09-01"},
            ),
            AIMessage(
                conversation_id=conversation.id,
                role="assistant",
                content="Two shops posted after the month turned.",
                ai_call_id=tool_call.id,
            ),
            # Something the household told the assistant to keep. Private
            # prose: leaves with the budget, stays out of snapshots and clones.
            AIMemory(
                budget_id=budget.id,
                kind="item",
                text="Standing desk",
                amount=Decimal("350.00"),
                decision="waiting",
                note="After the move.",
            ),
            # What a product page said when someone read it. Leaves with the
            # budget; stays out of snapshots (`PARTLY_CARRIED`), as its
            # picture's bytes would.
            PageSnapshot(
                budget_id=budget.id,
                url="https://shop.example.com/desks/oak",
                link_key="https://shop.example.com/desks/oak",
                final_url="https://shop.example.com/desks/oak",
                title="Oak standing desk",
                price=Decimal("349.00"),
                currency="USD",
                via="direct",
                source="check",
            ),
            # A proposal the assistant made there and nobody has decided.
            # Leaves with its conversation, like the messages.
            AIAction(
                conversation_id=conversation.id,
                kind="move_money",
                params={
                    "from_category_id": None,
                    "from_name": "Ready to Assign",
                    "to_category_id": None,
                    "to_name": "Groceries",
                    "amount": "40.00",
                    "month": "2026-09-01",
                },
                status="pending",
            ),
        ]
    )
    await session.flush()

    # The bank connection, and the account it serves. Budget-owned, so budget
    # delete takes it; SNAPSHOT_OMITTED, because it is a credential and a
    # snapshot is a file the person hands to someone else; and
    # PRESERVED_ON_RESTORE, because a restore in place that removed it would
    # disconnect a working bank. The account's pointer at it is what a
    # restore has to put back and a copy has to drop.
    connection = await create_simplefin_connection(session, owner, budget)
    checking.simplefin_connection_id = connection.id

    # Also SNAPSHOT_OMITTED, and for the same two reasons: it is a log of what
    # this installation did, and a restored stale finding would badge a bank
    # link that was fixed months ago. Budget delete must still take it.
    sync_run = SyncRun(
        budget_id=budget.id,
        connection_id=connection.id,
        trigger="global",
        status="degraded",
        window_start=datetime(2026, 9, 1, tzinfo=UTC),
        duration_ms=840,
        error='"Checking" is no longer offered by the bank',
        bank_errors=[{"code": "con.auth", "message": "Auth required", "connection_id": "MBR-1"}],
        orphaned_links=[
            {
                "account_id": str(checking.id),
                "account_name": "Checking",
                "stored_simplefin_id": "ACT-retired",
                "suggested_feed_id": "ACT-current",
                "suggested_feed_name": "HARBORSTONE EVERYDAY CHECKING",
            }
        ],
        feed_txn_count=12,
        imported=0,
        skipped=12,
        skip_reasons={"foreign_account": 12},
    )
    session.add(sync_run)
    await session.flush()
    session.add(
        SyncRunAccount(
            sync_run_id=sync_run.id,
            account_id=checking.id,
            account_name="Checking",
            simplefin_account_id="ACT-retired",
            feed_txn_count=0,
            orphaned=True,
        )
    )
    await session.flush()

    # A read-only API key pointed at this budget. The KEY is global — a
    # credential belonging to a user, which outlives any one budget — but the
    # link saying which budgets it may read is budget-scoped and cascades, so
    # deleting a budget cannot leave it reachable by an assistant. Also
    # SNAPSHOT_OMITTED, for the reason budget_members is: it is authorization,
    # and a snapshot is a file the person hands to someone else.
    api_key = ApiKey(
        user_id=owner.id,
        name="Claude on the laptop",
        # Derived from the budget: the fixture builds more than one budget
        # per test, and key_hash is unique across the installation.
        key_hash=hashlib.sha256(f"fixture-{budget.id}".encode()).hexdigest(),
        prefix="igab_fixture",
    )
    session.add(api_key)
    await session.flush()
    session.add(ApiKeyBudget(api_key_id=api_key.id, budget_id=budget.id))
    await session.flush()

    return FullBudget(
        budget=budget,
        owner=owner,
        member=member,
        account_ids=[checking.id, savings.id, loan.id, deleted_account.id],
        connection_id=connection.id,
        category_id=category.id,
        group_id=group.id,
        payee_id=payee.id,
        tag_id=tag.id,
        filter_id=saved_filter.id,
        view_id=view.id,
        liability_ids=[managed.id, unmanaged.id, deleted_liability.id],
        transaction_ids=[
            plain.id,
            parent.id,
            leg_out.id,
            leg_in.id,
            manual.id,
            synced.id,
            imported.id,
            from_schedule.id,
            deleted_txn.id,
        ],
        scheduled_id=scheduled.id,
        import_batch_id=batch.id,
        custom_account_type_id=custom_type.id,
    )
