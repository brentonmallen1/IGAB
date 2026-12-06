"""The migration chain must build the schema the ORM expects.

The rest of the suite gets its schema from `Base.metadata.create_all`
(tests/integration/conftest.py), so migrations are never executed. That leaves
a hole: a model change without a matching migration passes every test and then
fails in production, where alembic is what actually runs (`alembic upgrade head`
is the API image's CMD).

This closes it by building the schema both ways in throwaway databases and
diffing them — columns, nullability, unique constraints, foreign keys and their
ondelete. It is slower than the rest of the suite, and worth it: the failure it
catches is one nothing else can see.
"""

import os
import subprocess
import uuid
from datetime import UTC, date, datetime
from decimal import Decimal

import pytest
from sqlalchemy import create_engine, inspect, text
from sqlalchemy.engine import make_url

from igab.db.models import Base

_BASE_URL = os.environ.get("DATABASE_URL", "postgresql+asyncpg://igab:changeme@localhost:5432/igab")

#: Alembic owns this one; it is not in the models.
_ALEMBIC_TABLE = "alembic_version"


def _url(database: str) -> str:
    return (
        make_url(_BASE_URL)
        .set(database=database, drivername="postgresql+psycopg2")
        .render_as_string(hide_password=False)
    )


@pytest.fixture
def scratch_dbs():
    """Two empty databases, dropped afterwards whatever happens."""
    names = [f"igab_schema_{uuid.uuid4().hex[:8]}" for _ in range(2)]
    admin = create_engine(_url("postgres"), isolation_level="AUTOCOMMIT")
    with admin.connect() as conn:
        for n in names:
            conn.execute(text(f'CREATE DATABASE "{n}"'))
    try:
        yield names
    finally:
        with admin.connect() as conn:
            for n in names:
                conn.execute(text(f'DROP DATABASE IF EXISTS "{n}" WITH (FORCE)'))
        admin.dispose()


def _run_migrations(database: str, target: str = "head", *, command: str = "upgrade") -> None:
    """Run the chain in a subprocess with DATABASE_URL pointed at the scratch db.

    In-process will not do. alembic/env.py overwrites `sqlalchemy.url` from
    `settings.DATABASE_URL`, so `cfg.set_main_option` is ignored and the chain
    runs against whatever the settings default is — the developer's real
    database. A subprocess is also what production does.
    """
    assert database.startswith("igab_schema_"), (
        f"refusing to migrate {database!r}: this test only ever touches its own throwaway databases"
    )
    root = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
    env = {
        **os.environ,
        "DATABASE_URL": make_url(_BASE_URL)
        .set(database=database)
        .render_as_string(hide_password=False),
        "PYTHONPATH": os.path.join(root, "src"),
    }
    result = subprocess.run(
        ["uv", "run", "alembic", command, target],
        cwd=root,
        env=env,
        capture_output=True,
        text=True,
    )
    assert result.returncode == 0, f"alembic {command} {target} failed:\n{result.stderr}"


def _shape(engine, table: str) -> dict:
    insp = inspect(engine)
    return {
        "columns": {c["name"]: (str(c["type"]), c["nullable"]) for c in insp.get_columns(table)},
        "unique": {u["name"] for u in insp.get_unique_constraints(table)},
        "foreign_keys": {
            (
                f["referred_table"],
                tuple(f["constrained_columns"]),
                f["options"].get("ondelete"),
            )
            for f in insp.get_foreign_keys(table)
        },
    }


def test_migrations_produce_the_model_schema(scratch_dbs):
    migrated_db, model_db = scratch_dbs

    migrated = create_engine(_url(migrated_db))
    _run_migrations(migrated_db)

    modelled = create_engine(_url(model_db))
    # The migration side creates btree_gist itself; the model side has to be
    # given it, or `import_anchors`' EXCLUDE ... USING gist cannot be built and
    # the two schemas differ for a reason that is not a drift.
    with modelled.connect() as conn:
        conn.execute(text("CREATE EXTENSION IF NOT EXISTS btree_gist"))
        conn.commit()
    Base.metadata.create_all(modelled)

    try:
        migrated_tables = set(inspect(migrated).get_table_names()) - {_ALEMBIC_TABLE}
        model_tables = set(inspect(modelled).get_table_names())

        assert migrated_tables == model_tables, (
            "migrations and models disagree about which tables exist — "
            f"only migrated: {sorted(migrated_tables - model_tables)}; "
            f"only modelled: {sorted(model_tables - migrated_tables)}"
        )

        drift = {}
        for table in sorted(model_tables):
            a, b = _shape(migrated, table), _shape(modelled, table)
            if a != b:
                drift[table] = {
                    key: {"migrated": a[key], "models": b[key]} for key in a if a[key] != b[key]
                }
        assert not drift, f"migrated schema differs from the models: {drift}"
    finally:
        migrated.dispose()
        modelled.dispose()


def test_migrations_adopt_emergency_bindings(scratch_dbs):
    """Migration e52d44b73edb over every case in `emergency_fund_adoption_cases`
    — the same rows and outcomes the snapshot restore's adopter is held to.

    Upgraded through the real chain to the revision before, the old binding
    rows inserted, then upgraded to head."""
    from .emergency_fund_adoption_cases import (
        PRE_ADOPTION_REVISION,
        assert_chosen_adopted,
        assert_dismissed_adopted,
        assert_guess_only_adopted,
        build_chosen,
        build_dismissed,
        build_guess_only,
        insert_budget,
    )

    database, _ = scratch_dbs
    _run_migrations(database, PRE_ADOPTION_REVISION)
    engine = create_engine(_url(database))
    try:
        with engine.begin() as conn:
            chosen = build_chosen(conn, insert_budget(conn, "Chosen"))
            guess_only = insert_budget(conn, "Guess only")
            build_guess_only(conn, guess_only)
            dismissed = insert_budget(conn, "Dismissed")
            build_dismissed(conn, dismissed)

        _run_migrations(database)

        with engine.connect() as conn:
            assert_chosen_adopted(conn, chosen)
            assert_guess_only_adopted(conn, guess_only)
            assert_dismissed_adopted(conn, dismissed)
    finally:
        engine.dispose()


def test_migration_backfills_the_interest_envelope(scratch_dbs):
    """Migration 2cb769068102 over the three shapes a budget with cards can be
    in, and one with none — then down and up again, which must find what the
    first run made rather than make a second."""
    from sqlalchemy import insert, select

    from .emergency_fund_adoption_cases import _account, _t, insert_budget

    before = "b3f70c5e12d9"
    database, _ = scratch_dbs
    _run_migrations(database, before)
    engine = create_engine(_url(database))

    def group(conn, budget_id, name, sort_order=0):
        return conn.execute(
            insert(_t("category_groups"))
            .values(budget_id=budget_id, name=name, sort_order=sort_order)
            .returning(_t("category_groups").c.id)
        ).scalar_one()

    def category(conn, budget_id, group_id, name, sort_order=0, linked=None):
        return conn.execute(
            insert(_t("categories"))
            .values(
                budget_id=budget_id,
                category_group_id=group_id,
                name=name,
                sort_order=sort_order,
                linked_account_id=linked,
            )
            .returning(_t("categories").c.id)
        ).scalar_one()

    def card(conn, budget_id, name):
        return _account(
            conn,
            budget_id,
            name,
            key="credit_card",
            classification="liability",
            on_budget=True,
            counts_as_savings=False,
        )

    try:
        with engine.begin() as conn:
            # A card whose envelope sits in the card group.
            plain = insert_budget(conn, "Plain")
            plain_group = group(conn, plain, "Credit Card Payments", sort_order=3)
            category(
                conn, plain, plain_group, "Sapphire Visa", 0, card(conn, plain, "Sapphire Visa")
            )
            # The user already made their own, in the card group.
            own = insert_budget(conn, "Own")
            own_group = group(conn, own, "Credit Card Payments")
            category(
                conn, own, own_group, "Harborstone Card", 0, card(conn, own, "Harborstone Card")
            )
            theirs = category(conn, own, own_group, "Interest and Fees", 1)
            # Card envelopes kept elsewhere: no card group at all.
            elsewhere = insert_budget(conn, "Elsewhere")
            debt = group(conn, elsewhere, "Debt", sort_order=4)
            category(
                conn, elsewhere, debt, "Kestrel Card", 0, card(conn, elsewhere, "Kestrel Card")
            )
            # No card, nothing to do.
            cashonly = insert_budget(conn, "Cash only")
            _account(
                conn,
                cashonly,
                "Checking",
                key="checking",
                on_budget=True,
                counts_as_savings=False,
            )

        def keyed(conn, budget_id):
            rows = conn.execute(
                text(
                    "SELECT c.id, c.name, c.sort_order, g.name AS group_name, g.sort_order AS gs"
                    " FROM categories c JOIN category_groups g ON g.id = c.category_group_id"
                    " WHERE c.budget_id = :b AND c.system_key = 'card_interest'"
                    " AND NOT c.is_deleted"
                ),
                {"b": budget_id},
            ).all()
            return rows

        def assert_backfilled():
            with engine.connect() as conn:
                [p] = keyed(conn, plain)
                assert (p.name, p.group_name, p.sort_order) == (
                    "Interest & fees",
                    "Credit Card Payments",
                    1,
                ), "last in the card group"
                [o] = keyed(conn, own)
                assert o.id == theirs and o.name == "Interest and Fees", "adopted, not duplicated"
                [e] = keyed(conn, elsewhere)
                assert (e.group_name, e.gs) == ("Credit Card Payments", 5), "group made, last"
                assert keyed(conn, cashonly) == []
                named = conn.execute(
                    select(_t("categories").c.budget_id).where(
                        _t("categories").c.name.in_(["Interest & fees", "Interest and Fees"])
                    )
                ).scalars()
                assert sorted(map(str, named)) == sorted(map(str, [plain, own, elsewhere]))

        _run_migrations(database)
        assert_backfilled()
        # Down drops the key and keeps the envelopes (they may hold money);
        # up again adopts them by name rather than adding a second.
        _run_migrations(database, before, command="downgrade")
        _run_migrations(database)
        assert_backfilled()
    finally:
        engine.dispose()


def test_migration_rolls_overdue_schedules_forward_without_posting(scratch_dbs):
    """Migration e53562b192c5: every schedule posts on its date from now on,
    so before `auto_create` goes, each live overdue schedule moves to its first
    occurrence on or after today and nothing is posted. A schedule whose end
    passes on the way ends as Skip ends one; due-today, future and deleted rows
    are not touched. Down re-adds the column as false and leaves the dates."""
    from datetime import timedelta

    from igab.utils.clock import today_server_local

    from .emergency_fund_adoption_cases import _account, insert_budget

    before = "2cb769068102"
    database, _ = scratch_dbs
    _run_migrations(database, before)
    engine = create_engine(_url(database))
    # The subprocess asks the same clock, in the same TZ.
    today = today_server_local()
    day = timedelta(days=1)

    def schedule(conn, account, budget, frequency, start, nxt, end=None, deleted=False):
        sid = uuid.uuid4()
        conn.execute(
            text(
                "INSERT INTO scheduled_transactions (id, budget_id, account_id, amount,"
                " frequency, start_date, end_date, next_occurrence_date, auto_create,"
                " days_before_reminder, is_deleted)"
                " VALUES (:id, :b, :a, -120, :f, :s, :e, :n, false, 3, :d)"
            ),
            {"id": sid, "b": budget, "a": account, "f": frequency, "s": start}
            | {"e": end, "n": nxt, "d": deleted},
        )
        return sid

    def read(conn, sid):
        return tuple(
            conn.execute(
                text(
                    "SELECT next_occurrence_date, is_deleted"
                    " FROM scheduled_transactions WHERE id = :i"
                ),
                {"i": sid},
            ).one()
        )

    ago15, ago40 = today - 15 * day, today - 40 * day
    try:
        with engine.begin() as conn:
            budget = insert_budget(conn, "Schedules")
            acct = _account(
                conn,
                budget,
                "Harborstone Checking",
                key="checking",
                on_budget=True,
                counts_as_savings=False,
            )
            weekly = schedule(conn, acct, budget, "weekly", ago15, ago15)
            ended = schedule(
                conn, acct, budget, "monthly", today - 100 * day, ago40, end=today - 20 * day
            )
            once = schedule(conn, acct, budget, "once", today - 3 * day, today - 3 * day)
            due_today = schedule(conn, acct, budget, "monthly", today, today)
            future = schedule(conn, acct, budget, "monthly", today + 5 * day, today + 5 * day)
            deleted = schedule(conn, acct, budget, "weekly", ago15, ago15, deleted=True)

        def assert_rolled():
            with engine.connect() as conn:
                # Three weeks on from fifteen days ago: six days ahead.
                assert read(conn, weekly) == (today + 6 * day, False)
                # A month on from 40 days ago is past the end: ended as Skip
                # ends one, its dates left where they were.
                assert read(conn, ended) == (ago40, True)
                assert read(conn, once) == (today - 3 * day, True)
                assert read(conn, due_today) == (today, False)
                assert read(conn, future) == (today + 5 * day, False)
                assert read(conn, deleted) == (ago15, True)
                posted = conn.execute(text("SELECT count(*) FROM transactions")).scalar_one()
                assert posted == 0, "the roll-forward posts nothing"

        _run_migrations(database)
        assert_rolled()
        columns = {c["name"] for c in inspect(engine).get_columns("scheduled_transactions")}
        assert "auto_create" not in columns

        _run_migrations(database, before, command="downgrade")
        with engine.connect() as conn:
            flags = conn.execute(text("SELECT DISTINCT auto_create FROM scheduled_transactions"))
            assert list(flags.scalars()) == [False]
        assert_rolled()  # the dates stay where the upgrade put them

        _run_migrations(database)
        assert_rolled()  # nothing is overdue the second time round
    finally:
        engine.dispose()


def test_migration_marks_ynab_rows_and_imported_accounts(scratch_dbs):
    """Migration 1255a89c2bec over an anchored budget and an unanchored one.

    The anchored budget's account and anchor are written in one transaction,
    as the importer writes them, so they share `now()`; an account added later
    is not from the import. Only an 'import' row with no batch id on a budget
    with an anchor becomes 'ynab' — a CSV row keeps its batch and its word, and
    an unanchored budget changes not at all. Then down and up again."""
    from sqlalchemy import insert, text

    from .emergency_fund_adoption_cases import _account, _t, insert_budget

    before = "f4a7c2d91b3e"
    database, _ = scratch_dbs
    _run_migrations(database, before)
    engine = create_engine(_url(database))

    def txn(conn, budget_id, account_id, origin, batch=None):
        return conn.execute(
            insert(_t("transactions"))
            .values(
                budget_id=budget_id,
                account_id=account_id,
                date=date(2026, 6, 10),
                amount=Decimal("-10.00"),
                created_via=origin,
                import_batch_id=batch,
            )
            .returning(_t("transactions").c.id)
        ).scalar_one()

    def origin(conn, tid):
        return conn.execute(
            text("SELECT created_via FROM transactions WHERE id = :i"), {"i": tid}
        ).scalar_one()

    def imported(conn, aid):
        return conn.execute(
            text("SELECT from_import FROM accounts WHERE id = :i"), {"i": aid}
        ).scalar_one()

    try:
        with engine.begin() as conn:
            anchored = insert_budget(conn, "Anchored")
            came = _account(
                conn,
                anchored,
                "Harborstone Checking",
                key="checking",
                on_budget=True,
                counts_as_savings=False,
            )
            conn.execute(
                insert(_t("import_anchors")).values(
                    budget_id=anchored,
                    month=date(2026, 6, 1),
                    kind="uncovered",
                    account_id=came,
                    amount=Decimal("1"),
                )
            )
            ynab = txn(conn, anchored, came, "import")
            csv = txn(conn, anchored, came, "import", batch=uuid.uuid4())
            typed = txn(conn, anchored, came, "manual")
        with engine.begin() as conn:
            later = _account(
                conn,
                anchored,
                "Cascade Point HYSA",
                key="savings",
                on_budget=True,
                counts_as_savings=True,
            )
            plain = insert_budget(conn, "Unanchored")
            other = _account(
                conn,
                plain,
                "Sapphire Checking",
                key="checking",
                on_budget=True,
                counts_as_savings=False,
            )
            unanchored_import = txn(conn, plain, other, "import")

        def assert_marked():
            with engine.connect() as conn:
                assert origin(conn, ynab) == "ynab"
                assert origin(conn, csv) == "import"
                assert origin(conn, typed) == "manual"
                assert origin(conn, unanchored_import) == "import"
                assert imported(conn, came) is True
                assert imported(conn, later) is False
                assert imported(conn, other) is False

        _run_migrations(database)
        assert_marked()

        _run_migrations(database, before, command="downgrade")
        with engine.connect() as conn:
            assert origin(conn, ynab) == "import"
        _run_migrations(database)
        assert_marked()
    finally:
        engine.dispose()


def test_migration_gives_bank_connections_a_budget(scratch_dbs):
    """Migration e4b7c1a9d256 over five households, then down and up again.

    A connection was a row per user and served every budget that user was a
    member of. Each case is a different answer to "which budget is it now":

    - Jane: three budgets, and a connection that only ever served the first
      — it is that budget's alone, and its linked accounts name it, served
      yet or not. Run against the other two it served nothing, so it is not
      theirs.
    - Sam: two budgets, served in both — the older keeps the row, the other
      gets a clone with the same credential and schedule, and each budget's
      sync log and accounts follow its own row.
    - Riley: two budgets, only the NEWER holds a linked account, never
      synced — it goes there, uncloned.
    - Avery: two budgets with linked accounts and no sync log at all —
      nothing says which it served, so both get it, as both had it.
    - Quinn: one budget, a connection in use and one set up and never used —
      both stay, and the account names the one that served it.
    - Morgan: a budget with nothing linked yet — the connection waits there.
    - Casey: no budget at all — nothing could reach the connection; removed.
    - Jane's second household: two connections in one budget — each account
      names the one whose run last served it, and one never served names
      neither rather than a guess.
    """
    from sqlalchemy import insert

    from .emergency_fund_adoption_cases import _account, _t

    before = "d2f4b6a8c013"
    database, _ = scratch_dbs
    _run_migrations(database, before)
    engine = create_engine(_url(database))
    at = iter(range(1, 60))

    def user(conn):
        return conn.execute(
            insert(_t("users"))
            .values(email=f"{uuid.uuid4().hex[:8]}@example.test", password_hash="x" * 60)
            .returning(_t("users").c.id)
        ).scalar_one()

    def budget(conn, owner, name, *members):
        # Dated by hand: "the older budget keeps the row" needs an order.
        budget_id = conn.execute(
            insert(_t("budgets"))
            .values(user_id=owner, name=name, created_at=datetime(2026, 3, next(at), tzinfo=UTC))
            .returning(_t("budgets").c.id)
        ).scalar_one()
        for member, role in [(owner, "owner"), *((m, "member") for m in members)]:
            conn.execute(
                insert(_t("budget_members")).values(budget_id=budget_id, user_id=member, role=role)
            )
        return budget_id

    def account(conn, budget_id, name, feed_id):
        account_id = _account(
            conn, budget_id, name, key="checking", on_budget=True, counts_as_savings=False
        )
        conn.execute(
            text("UPDATE accounts SET simplefin_account_id = :f WHERE id = :i"),
            {"f": feed_id, "i": account_id},
        )
        return account_id

    def connection(conn, owner, hours):
        return conn.execute(
            insert(_t("simplefin_connections"))
            .values(
                user_id=owner,
                access_url_encrypted=f"not-a-real-credential-{uuid.uuid4().hex}",
                sync_hours=hours,
                created_at=datetime(2026, 4, next(at), tzinfo=UTC),
            )
            .returning(_t("simplefin_connections").c.id)
        ).scalar_one()

    def served(conn, budget_id, connection_id, account_id):
        run = conn.execute(
            insert(_t("sync_runs"))
            .values(budget_id=budget_id, connection_id=connection_id, trigger="global", status="ok")
            .returning(_t("sync_runs").c.id)
        ).scalar_one()
        conn.execute(
            insert(_t("sync_run_accounts")).values(
                sync_run_id=run, account_id=account_id, account_name="x", feed_txn_count=3
            )
        )
        return run

    def one(conn, sql, **params):
        return conn.execute(text(sql), params).scalar_one()

    def rows(conn, sql, **params):
        return conn.execute(text(sql), params).all()

    try:
        with engine.begin() as conn:
            jane, sam, riley, morgan, casey, avery, quinn = (user(conn) for _ in range(7))

            home = budget(conn, jane, "Home")
            jane_conn = connection(conn, jane, [7, 19])
            home_served = account(conn, home, "Harborstone Checking", "ACT-h1")
            home_unserved = account(conn, home, "Sapphire Visa", "ACT-h2")
            home_manual = _account(
                conn, home, "Cash", key="checking", on_budget=True, counts_as_savings=False
            )
            served(conn, home, jane_conn, home_served)

            household = budget(conn, sam, "Household")
            side = budget(conn, jane, "Side business", sam)
            sam_conn = connection(conn, sam, [6])
            household_acct = account(conn, household, "Harborstone Checking", "ACT-s1")
            side_acct = account(conn, side, "Northwind Checking", "ACT-s2")
            household_run = served(conn, household, sam_conn, household_acct)
            side_run = served(conn, side, sam_conn, side_acct)

            budget(conn, riley, "Old and empty")
            riley_live = budget(conn, riley, "The one in use")
            riley_conn = connection(conn, riley, [])
            riley_acct = account(conn, riley_live, "Cascade Point HYSA", "ACT-r1")

            morgan_budget = budget(conn, morgan, "Just started")
            morgan_conn = connection(conn, morgan, [9])

            connection(conn, casey, [9])

            avery_first = budget(conn, avery, "Avery's")
            avery_second = budget(conn, avery, "Avery's other")
            avery_conn = connection(conn, avery, [3])
            avery_a = account(conn, avery_first, "Harborstone Checking", "ACT-a1")
            avery_b = account(conn, avery_second, "Sapphire Visa", "ACT-a2")

            quinn_budget = budget(conn, quinn, "Quinn's")
            quinn_used, quinn_spare = connection(conn, quinn, [4]), connection(conn, quinn, [])
            quinn_acct = account(conn, quinn_budget, "Harborstone Checking", "ACT-q1")
            served(conn, quinn_budget, quinn_used, quinn_acct)

            # One budget, two connections: Jane linked a second bank.
            two = budget(conn, jane, "Two banks")
            first, second = connection(conn, jane, [1]), connection(conn, jane, [2])
            two_a = account(conn, two, "Harborstone Checking", "ACT-t1")
            two_b = account(conn, two, "Sapphire Visa", "ACT-t2")
            two_unserved = account(conn, two, "Cascade Point HYSA", "ACT-t3")
            served(conn, two, first, two_a)
            served(conn, two, second, two_b)

        def budget_of(conn, connection_id):
            return one(
                conn, "SELECT budget_id FROM simplefin_connections WHERE id = :i", i=connection_id
            )

        def names(conn, account_id):
            return one(
                conn, "SELECT simplefin_connection_id FROM accounts WHERE id = :i", i=account_id
            )

        def assert_placed():
            with engine.connect() as conn:
                # Jane: the only budget; both linked accounts, served or not.
                # (Jane is also in "Side business" and "Two banks", neither
                # of which her first connection ever served.)
                assert names(conn, home_served) == jane_conn
                assert names(conn, home_manual) is None, "an unlinked account names nothing"

                # Sam: the older budget keeps the row, the other has a clone.
                assert budget_of(conn, sam_conn) == household
                [(clone, url, hours, maker)] = rows(
                    conn,
                    "SELECT id, access_url_encrypted, sync_hours, user_id"
                    " FROM simplefin_connections WHERE budget_id = :b",
                    b=side,
                )
                assert clone != sam_conn
                assert url == one(
                    conn,
                    "SELECT access_url_encrypted FROM simplefin_connections WHERE id = :i",
                    i=sam_conn,
                ), "same credential: that is how the two are known to share a quota"
                assert (hours, maker) == ([6], sam)
                assert names(conn, household_acct) == sam_conn
                assert names(conn, side_acct) == clone
                run_conn = "SELECT connection_id FROM sync_runs WHERE id = :i"
                assert one(conn, run_conn, i=household_run) == sam_conn
                assert one(conn, run_conn, i=side_run) == clone

                # Riley: where the linked account is, not where Riley began.
                assert budget_of(conn, riley_conn) == riley_live
                assert names(conn, riley_acct) == riley_conn
                assert (
                    one(
                        conn,
                        "SELECT count(*) FROM simplefin_connections WHERE user_id = :u",
                        u=riley,
                    )
                    == 1
                )

                # Morgan: nothing linked — it waits in the only budget.
                assert budget_of(conn, morgan_conn) == morgan_budget

                # Casey: unreachable, so gone.
                assert (
                    rows(conn, "SELECT 1 FROM simplefin_connections WHERE user_id = :u", u=casey)
                    == []
                )

                # Avery: no log to go by — both budgets, one credential.
                assert budget_of(conn, avery_conn) == avery_first
                [(avery_clone,)] = rows(
                    conn,
                    "SELECT id FROM simplefin_connections WHERE budget_id = :b",
                    b=avery_second,
                )
                assert names(conn, avery_a) == avery_conn
                assert names(conn, avery_b) == avery_clone

                # Quinn: the spare stays where the bank is used.
                assert budget_of(conn, quinn_used) == budget_of(conn, quinn_spare) == quinn_budget
                assert names(conn, quinn_acct) == quinn_used

                # Jane's first connection is Home's alone: three connections
                # of hers, and each budget holds only what served it.
                per_budget = "SELECT count(*) FROM simplefin_connections WHERE budget_id = :b"
                assert one(conn, per_budget, b=home) == 1
                assert one(conn, per_budget, b=side) == 1
                assert one(conn, per_budget, b=two) == 2

                # Two banks: by who served it; never a guess.
                assert budget_of(conn, first) == budget_of(conn, second) == two
                assert names(conn, two_a) == first
                assert names(conn, two_b) == second
                assert names(conn, two_unserved) is None

        _run_migrations(database)
        assert_placed()
        with engine.connect() as conn:
            assert names(conn, home_unserved) == jane_conn, (
                "never served, in a budget with one connection: nothing else it could be"
            )

        _run_migrations(database, before, command="downgrade")
        with engine.connect() as conn:
            assert [
                c
                for (c,) in rows(
                    conn, "SELECT id FROM simplefin_connections WHERE user_id = :u", u=sam
                )
            ] == [sam_conn], "the clone collapses back onto the row it was cloned from"
            run_conn = "SELECT connection_id FROM sync_runs WHERE id = :i"
            assert one(conn, run_conn, i=side_run) == sam_conn, "and its sync log comes with it"
        _run_migrations(database)
        assert_placed()
    finally:
        engine.dispose()
