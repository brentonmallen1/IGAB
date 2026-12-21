"""The guards that keep the budget graph derived rather than remembered.

These run against ``Base.metadata`` with no database, so a schema change that
would silently drop a table from a snapshot — or silently orphan it on delete
— fails here in milliseconds instead of in an integration run, or in someone's
budget.

The most valuable one is the last: every UUID column is an FK or a declared
reference. That is the test that would have caught
``transactions.scheduled_transaction_id``, which points at a row, has no
foreign key to say so, and is rendered in the register.
"""

import uuid

from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from igab.db.budget_scope import (
    EXCLUDED_TABLES,
    GLOBAL_TABLES,
    POLYMORPHIC_REFERENCES,
    ROOT_TABLE,
    SOFT_REFERENCES,
    UNTRACKED_UUIDS,
    Scope,
    anchor_column,
    budget_predicate,
    budget_tables,
    classify,
    deferred_columns,
    delete_order,
)
from igab.db.models import Base

METADATA = Base.metadata
IN_GRAPH = {Scope.ROOT, Scope.OWNED, Scope.CHILD}


class TestEveryTableIsClassified:
    def test_nothing_is_left_undecided(self):
        scopes = classify(METADATA)
        undecided = sorted(name for name, scope in scopes.items() if scope is None)
        assert not undecided, (
            f"These tables fit none of the rules: {undecided}. Decide which "
            f"they are — leaving one out means a snapshot silently drops it "
            f"and a budget delete silently orphans it. Give it a budget_id "
            f"(OWNED), point it only at tables already in the graph (CHILD), "
            f"or add it to GLOBAL_TABLES / EXCLUDED_TABLES with a reason."
        )

    def test_every_table_in_the_schema_is_covered(self):
        assert set(classify(METADATA)) == set(METADATA.tables)

    def test_the_shape_of_the_graph_today(self):
        """Pinned so a table joining or leaving the graph is a decision
        someone made, not a diff nobody read."""
        scopes = classify(METADATA)
        counted = {scope: sum(1 for s in scopes.values() if s is scope) for scope in Scope}
        assert counted[Scope.ROOT] == 1
        # 26: `import_anchors` joined the graph (2026-09-03) — YNAB's own
        # position at the import boundary, per budget: the walk seeds that
        # make an imported budget open on the numbers the user just left.
        # Carried by snapshots (a restore without them would silently change
        # every envelope figure) and cascaded by budget delete.
        # 27: `credit_scores` joined (2026-09-06) — scores typed in by date
        # and bureau, per budget, for the Guide's credit-score tool.
        # 29: `ai_conversations` and `ai_calls` joined (2026-09-08) — the chat
        # panel's threads, and one row per model round trip for the activity
        # log. Both cascade on budget delete and both are SNAPSHOT_OMITTED: a
        # transcript is prose the user typed about their own accounts, and a
        # snapshot is a file they hand to someone else.
        # 30: `sync_runs` joined (2026-09-15) — one row per bank sync, so that
        # "this account imported nothing again" is a thing the app can know.
        # Cascades on budget delete and is SNAPSHOT_OMITTED: it is a log of
        # what this installation did, and a restored stale finding would badge
        # a bank link that was fixed months ago.
        # 31: `api_key_budgets` joined (2026-09-18) — which read-only API
        # keys may reach this budget. Cascades on budget delete (a deleted
        # budget must not stay reachable by a key) and is SNAPSHOT_OMITTED
        # for the same reason `budget_members` is: it is authorization, and
        # carrying it would point the exporter's keys at the importer's
        # budget.
        # 32: `account_card_endings` joined (2026-09-24) — the last four
        # digits of each card that pays from an account, for receipt scans.
        # Cascades on budget delete; carried by snapshots, like the account's
        # own `account_number_last4`.
        # 33: `import_plan_months` joined (2026-10-04) — YNAB's own figures for
        # every month of an import, which the Budget page shows read-only
        # before the import month. Carried by snapshots (a restore without
        # them loses the read-only history) and cascaded by budget delete.
        # 34: `ai_memories` joined (2026-12-02) — what the household told the
        # assistant to keep. Cascades on budget delete; SNAPSHOT_OMITTED, as
        # personal prose, like the conversations.
        # 35: `page_snapshots` joined (2026-12-02) — what a wish's page said
        # each time it was read, and prices entered by hand. Cascades on
        # budget delete; PARTLY_CARRIED since 2026-12-06: the hand prices
        # travel in a snapshot, a page's readings (and their pictures) not.
        # 36: `simplefin_connections` moved here from GLOBAL (2026-12-04) — a
        # bank connection serves a budget's accounts, so every member of the
        # budget may sync it. Cascades on budget delete; SNAPSHOT_OMITTED, as
        # a credential, and PRESERVED_ON_RESTORE so a restore in place does
        # not disconnect the bank.
        # 36 still (2026-12-06): `wishlist_projects` left and `wishlist_tags`
        # took its place — the wishlist's own tags, which projects became.
        # Cascade on budget delete; carried by snapshots.
        # 37: `property_valuation_settings` joined (2026-12-09) — a budget's
        # RealtyAPI key, cadence and sites. Cascades on budget delete;
        # SNAPSHOT_OMITTED (the key is a credential) and PRESERVED_ON_RESTORE,
        # as the bank connections are.
        # 38: `vehicle_valuation_settings` joined (2026-12-10) — a budget's
        # CarAPI key, cadence and credit balance. Cascades on budget delete;
        # SNAPSHOT_OMITTED and PRESERVED_ON_RESTORE, as the property settings.
        assert counted[Scope.OWNED] == 38
        # 12: `asset_value_snapshots` rides in as its child, and
        # `budget_filter_tags` joined (2026-09-06) — a filter's tag axis,
        # scoped through its filter like `budget_filter_categories`.
        # 14: `ai_messages` and `ai_call_payloads` joined (2026-09-08), each
        # anchored through its parent. `ai_messages` has FKs to two in-graph
        # tables, so its column order is what makes the conversation the
        # anchor rather than the call — see the note on the model.
        # 15: `sync_run_accounts` joined (2026-09-15), anchored through its
        # run. Its FK to `accounts` is ON DELETE SET NULL, so a deleted
        # account leaves the log readable rather than taking it with it.
        # 16: `ai_actions` joined (2026-12-02) — changes the assistant
        # proposed in a chat, anchored through the conversation. Its second
        # in-graph FK, to the answer that proposed it, is nullable, so the
        # conversation stays the anchor.
        # 17: `wishlist_item_tags` joined (2026-12-06) — which tags an item
        # carries, anchored through the item. Carried by snapshots.
        # 18: `wishlist_mark_seen` joined (2026-12-06) — when each person
        # last opened an item, anchored through it. Left out of snapshots.
        # 20: `property_profiles` and `asset_valuations` joined (2026-12-09),
        # both anchored through their asset — a house's address and site
        # bookkeeping, and every estimator's dated figure. Carried by
        # snapshots; a copy in another budget arrives with tracking off
        # (REDACT_ON_NEW_BUDGET), so two budgets never bill one house twice.
        # 21: `vehicle_profiles` joined (2026-12-10) — a car's year, make,
        # model and odometer, anchored through its asset. Carried by
        # snapshots; a copy arrives with tracking off, as a house's does.
        # 22: `ai_job_views` joined (2026-12-21) — a receipt's photos, every
        # one a view of the same receipt, anchored through its job. Left out
        # of snapshots, as the job is.
        assert counted[Scope.CHILD] == 22
        # 4: `import_account_mappings` joined as global (2026-09-06) — the
        # import mapping step's memory, keyed by account name and per user. It
        # exists to outlive the budget an import built, so budget scope is the
        # one thing it must not have.
        # 5: `api_keys` joined as global (2026-09-18) — a read-only
        # credential belonging to a USER. It outlives any one budget and may
        # reach several; the budgets it reaches are `api_key_budgets`, which
        # IS budget-scoped and cascades.
        # 4: `simplefin_connections` left for OWNED (2026-12-04). As a row per
        # user it could be synced only by whoever pasted the setup token.
        assert counted[Scope.GLOBAL] == 4
        assert counted[Scope.EXCLUDED] == 0

    def test_the_fixpoint_reaches_grandchildren(self):
        """budget_view_placements is only CHILD once budget_view_groups is —
        a single pass over the tables would classify it by luck of ordering."""
        scopes = classify(METADATA)
        assert scopes["budget_view_groups"] is Scope.CHILD
        assert scopes["budget_view_placements"] is Scope.CHILD


class TestTheAllowlists:
    def test_global_tables_are_real_and_reasoned(self):
        for name, reason in GLOBAL_TABLES.items():
            assert name in METADATA.tables, f"GLOBAL_TABLES names {name}, which does not exist"
            assert len(reason) > 20, f"GLOBAL_TABLES[{name}] needs a reason, not a placeholder"

    def test_excluded_tables_are_real_and_reasoned(self):
        for name, reason in EXCLUDED_TABLES.items():
            assert name in METADATA.tables, f"EXCLUDED_TABLES names {name}, which does not exist"
            assert len(reason) > 20, f"EXCLUDED_TABLES[{name}] needs a reason, not a placeholder"

    def test_an_allowlisted_table_is_not_also_in_the_graph(self):
        scopes = classify(METADATA)
        for name in list(GLOBAL_TABLES) + list(EXCLUDED_TABLES):
            assert scopes[name] not in IN_GRAPH


class TestOrdering:
    def test_budget_tables_are_in_dependency_order(self):
        """One list, two directions: INSERT in this order, DELETE reversed.
        That only holds if every table's targets sort before it."""
        order = [t.name for t in budget_tables(METADATA)]
        position = {name: i for i, name in enumerate(order)}
        for table in budget_tables(METADATA):
            for column in table.columns:
                for fk in column.foreign_keys:
                    target = fk.column.table.name
                    if target == table.name or target not in position:
                        continue
                    assert position[target] < position[table.name], (
                        f"{table.name}.{column.name} points at {target}, which "
                        f"sorts after it — inserting a snapshot in this order "
                        f"would violate the foreign key."
                    )

    def test_the_graph_is_every_in_scope_table(self):
        scopes = classify(METADATA)
        assert {t.name for t in budget_tables(METADATA)} == {
            name for name, scope in scopes.items() if scope in IN_GRAPH
        }

    def test_delete_order_is_children_first_and_drops_the_root(self):
        names = [t.name for t in delete_order(METADATA)]
        assert ROOT_TABLE not in names
        assert names == [t.name for t in reversed(budget_tables(METADATA)) if t.name != ROOT_TABLE]

    def test_accounts_are_deleted_before_their_account_types(self):
        """account_type_id is a plain NO ACTION reference checked at statement
        end; the reverse order is what keeps it satisfiable."""
        names = [t.name for t in delete_order(METADATA)]
        assert names.index("accounts") < names.index("account_types")


class TestDeferredColumns:
    def test_only_self_references_are_deferred(self):
        for table in budget_tables(METADATA):
            for column in deferred_columns(table):
                assert any(fk.column.table.name == table.name for fk in column.foreign_keys), (
                    f"{table.name}.{column.name} is not self-referential"
                )

    def test_the_deferred_set_today(self):
        """Named here and nowhere else — an importer that hard-codes
        'transfer_id' is a second copy of this list."""
        deferred = {
            f"{table.name}.{column.name}"
            for table in budget_tables(METADATA)
            for column in deferred_columns(table)
        }
        assert deferred == {
            "transactions.transfer_id",
            "transactions.parent_transaction_id",
            "transactions.linked_transaction_id",
            # A partial purchase's bought row, pointing at the item it came off.
            "wishlist_items.bought_from_id",
        }


class TestEveryUuidIsAccountedFor:
    """The single most valuable guard here.

    A UUID column with no foreign key is either a soft reference nobody
    declared — in which case a duplicated budget keeps pointing at the
    original's rows, with nothing raising — or it is not a reference at all,
    which is a claim worth writing down.
    """

    def test_no_undeclared_uuid_columns(self):
        undeclared = []
        for table in METADATA.sorted_tables:
            for column in table.columns:
                if not isinstance(column.type, PG_UUID) or column.primary_key:
                    continue
                if column.foreign_keys:
                    continue
                key = (table.name, column.name)
                if key in SOFT_REFERENCES or key in POLYMORPHIC_REFERENCES:
                    continue
                if key in UNTRACKED_UUIDS:
                    continue
                undeclared.append(f"{table.name}.{column.name}")
        assert not undeclared, (
            f"These UUID columns have no foreign key and no declaration: "
            f"{undeclared}. If one addresses another row, declare it in "
            f"SOFT_REFERENCES (or POLYMORPHIC_REFERENCES) so copying a budget "
            f"remaps it — otherwise the copy keeps pointing at the original's "
            f"rows and nothing raises. If it addresses nothing, say so in "
            f"UNTRACKED_UUIDS with a reason."
        )

    def test_soft_references_name_real_columns_and_targets(self):
        for (table_name, column_name), target in SOFT_REFERENCES.items():
            assert table_name in METADATA.tables
            assert column_name in METADATA.tables[table_name].columns
            assert target in METADATA.tables, f"{table_name}.{column_name} points at no such table"

    def test_polymorphic_references_name_real_columns_targets_and_discriminators(self):
        for (table_name, column_name), (type_column, targets) in POLYMORPHIC_REFERENCES.items():
            table = METADATA.tables[table_name]
            assert column_name in table.columns
            assert type_column in table.columns, (
                f"{table_name}.{column_name} is discriminated by {type_column}, "
                f"which does not exist"
            )
            assert targets, f"{table_name}.{column_name} declares no targets"
            for value, target in targets.items():
                assert target in METADATA.tables, f"{value!r} names no such table: {target}"

    def test_untracked_uuids_are_real_and_reasoned(self):
        for (table_name, column_name), reason in UNTRACKED_UUIDS.items():
            assert column_name in METADATA.tables[table_name].columns
            assert len(reason) > 20, f"{table_name}.{column_name} needs a reason"


class TestPredicates:
    def test_every_table_in_the_graph_can_select_one_budget(self):
        budget_id = uuid.uuid4()
        for table in budget_tables(METADATA):
            assert budget_predicate(table, budget_id, METADATA) is not None

    def test_owned_tables_filter_directly(self):
        budget_id = uuid.uuid4()
        clause = str(budget_predicate(METADATA.tables["transactions"], budget_id, METADATA))
        assert "transactions.budget_id" in clause
        assert "SELECT" not in clause

    def test_child_tables_filter_through_their_anchor(self):
        budget_id = uuid.uuid4()
        clause = str(budget_predicate(METADATA.tables["transaction_matches"], budget_id, METADATA))
        assert "synced_transaction_id IN" in clause
        assert "transactions.budget_id" in clause

    def test_the_anchor_is_never_a_nullable_column(self):
        scopes = classify(METADATA)
        for table in budget_tables(METADATA):
            if scopes[table.name] is not Scope.CHILD:
                continue
            assert not anchor_column(table, METADATA).nullable

    def test_reconciliation_snapshots_anchor_on_the_account(self):
        """Its other foreign key — the adjustment transaction — is nullable,
        so anchoring there would lose every snapshot with no adjustment."""
        assert (
            anchor_column(METADATA.tables["reconciliation_snapshots"], METADATA).name
            == "account_id"
        )
