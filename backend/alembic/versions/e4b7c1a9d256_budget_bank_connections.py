"""Bank connections belong to a budget, not to the person who made them.

A connection was a row per USER: only the account that pasted the setup token
could list it, sync it or see why it failed. The accounts it feeds belong to a
budget, so a second member of that budget saw linked accounts with a Sync
button that did nothing — "Connection not found" for a connection they could
see the results of.

- `simplefin_connections.budget_id` (NOT NULL): the budget it serves. Access
  is now budget membership, like every other budget-owned row.
- `simplefin_connections.user_id` becomes nullable, and SET NULL on delete:
  the creator of record. It still decides who may remove the connection or
  list the bank's other accounts; it no longer decides who may sync.
- `accounts.simplefin_connection_id` (nullable): the connection that serves
  this account. Null means "not known yet" and is filled by the first run
  whose feed offers the account.

Backfill:

- A connection goes to the budgets it has served an account in, by the
  sync log. Where the log says nothing about a budget's linked accounts, to
  that budget too; with nothing linked anywhere, to the oldest budget its
  owner is a member of (`_homes`). An owner with no budget at all has a
  connection nothing can reach, and it is removed.
- One connection used to be run against EVERY budget its owner belonged to.
  Where it belongs to more than one the row is cloned, one per budget, with
  the same ciphertext — which is how the service recognises clones and
  charges the bridge's one daily quota to all of them
  (`SimpleFINRepository.sharing_quota`).
- An account takes the connection of the newest run that served it, else its
  budget's only connection, else stays null.

Revision ID: e4b7c1a9d256
Revises: d2f4b6a8c013
"""

import uuid

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision = "e4b7c1a9d256"
down_revision = "d2f4b6a8c013"
branch_labels = None
depends_on = None

_UUID = postgresql.UUID(as_uuid=True)

#: Copied verbatim onto a clone. Not `id`, `budget_id` or the timestamps the
#: database fills.
_CLONED = (
    "user_id",
    "access_url_encrypted",
    "last_sync_at",
    "requests_today",
    "last_request_date",
    "sync_enabled",
    "sync_hours",
    "global_requests_today",
    "account_requests_today",
    "last_sync_error",
    "last_sync_error_at",
)


#: Downgrade: the oldest row of each access URL its creator holds — the one
#: the clones collapse back onto — as `k`, joined to each other row of it, `c`.
_KEEPER = (
    "WITH keeper AS ("
    " SELECT DISTINCT ON (access_url_encrypted, user_id) id, access_url_encrypted, user_id"
    " FROM simplefin_connections"
    " ORDER BY access_url_encrypted, user_id, created_at, id)"
)
_CLONES = (
    "simplefin_connections c JOIN keeper k"
    " ON k.access_url_encrypted = c.access_url_encrypted"
    " AND k.user_id = c.user_id AND c.id <> k.id"
)


def _user_fk_name(bind: sa.Connection) -> str | None:
    """The foreign key on `user_id`, by what it constrains — the initial
    migration let the database name it."""
    for fk in sa.inspect(bind).get_foreign_keys("simplefin_connections"):
        if fk["constrained_columns"] == ["user_id"]:
            return fk["name"]
    return None


#: A run "served" an account: the sync log's own reading — not orphaned, and
#: the feed carried rows or a balance for it. The one piece of evidence there
#: is for which connection an account, and so a budget, belongs to.
_SERVED = "sra.orphaned = false AND (sra.feed_txn_count > 0 OR sra.bank_balance IS NOT NULL)"


def _homes(
    connection_id: uuid.UUID,
    member_of: list[uuid.UUID],
    linked: set[uuid.UUID],
    served: set[tuple[uuid.UUID, uuid.UUID]],
) -> list[uuid.UUID]:
    """The budgets a connection belongs to now, oldest first; the first keeps
    the original row and each of the rest gets a clone.

    It used to be run against EVERY budget its owner was a member of, so its
    owner's budgets say nothing. What says something is the sync log:

    - where it served an account, it belongs;
    - a budget with linked accounts that NO connection has a served row for
      (never synced, or synced before the log existed) cannot be told apart,
      so it gets every connection of its member's, as before;
    - a connection with neither — set up and never used — waits in the
      owner's oldest budget with linked accounts, or their oldest budget.
    """
    evidenced = {budget for _, budget in served}
    homes = [
        b for b in member_of if (connection_id, b) in served or (b in linked and b not in evidenced)
    ]
    return homes or [b for b in member_of if b in linked][:1] or member_of[:1]


def _place_connections(bind: sa.Connection) -> None:
    served = {
        (row[0], row[1])
        for row in bind.execute(
            sa.text(
                "SELECT DISTINCT r.connection_id, r.budget_id FROM sync_runs r"
                " JOIN sync_run_accounts sra ON sra.sync_run_id = r.id"
                f" WHERE {_SERVED} AND r.connection_id IS NOT NULL AND r.budget_id IS NOT NULL"
            )
        )
    }
    linked = {
        row[0]
        for row in bind.execute(
            sa.text(
                "SELECT DISTINCT budget_id FROM accounts"
                " WHERE simplefin_account_id IS NOT NULL AND is_deleted = false"
            )
        )
    }
    connections = bind.execute(
        sa.text("SELECT id, user_id FROM simplefin_connections ORDER BY created_at, id")
    ).all()
    columns = ", ".join(_CLONED)
    for connection_id, user_id in connections:
        # In the owner's own order, oldest first, so which budget keeps the
        # original row does not depend on how the database returned them.
        member_of = [
            row[0]
            for row in bind.execute(
                sa.text(
                    "SELECT b.id FROM budgets b"
                    " JOIN budget_members m ON m.budget_id = b.id AND m.user_id = :user"
                    " ORDER BY b.created_at, b.id"
                ),
                {"user": user_id},
            )
        ]
        if not member_of:
            bind.execute(
                sa.text("DELETE FROM simplefin_connections WHERE id = :id"), {"id": connection_id}
            )
            continue
        homes = _homes(connection_id, member_of, linked, served)
        bind.execute(
            sa.text("UPDATE simplefin_connections SET budget_id = :budget WHERE id = :id"),
            {"budget": homes[0], "id": connection_id},
        )
        for budget_id in homes[1:]:
            clone_id = uuid.uuid4()
            bind.execute(
                sa.text(
                    f"INSERT INTO simplefin_connections (id, budget_id, {columns})"
                    f" SELECT :clone, :budget, {columns}"
                    " FROM simplefin_connections WHERE id = :id"
                ),
                {"clone": clone_id, "budget": budget_id, "id": connection_id},
            )
            # That budget's sync log is about its own connection now.
            bind.execute(
                sa.text(
                    "UPDATE sync_runs SET connection_id = :clone"
                    " WHERE connection_id = :id AND budget_id = :budget"
                ),
                {"clone": clone_id, "id": connection_id, "budget": budget_id},
            )


def _place_accounts(bind: sa.Connection) -> None:
    # The newest run that served the account names its connection. "Served"
    # is the sync log's own reading: not orphaned, and the feed carried rows
    # or a balance for it. Runs were repointed above, so a run in a cloned
    # budget already names that budget's row.
    bind.execute(
        sa.text(
            "UPDATE accounts a SET simplefin_connection_id = served.connection_id"
            " FROM ("
            "   SELECT DISTINCT ON (sra.account_id) sra.account_id, r.connection_id"
            "   FROM sync_run_accounts sra"
            "   JOIN sync_runs r ON r.id = sra.sync_run_id"
            "   JOIN simplefin_connections c ON c.id = r.connection_id"
            "   JOIN accounts acct ON acct.id = sra.account_id"
            f"   WHERE {_SERVED}"
            "     AND c.budget_id = acct.budget_id"
            "   ORDER BY sra.account_id, r.seq DESC"
            " ) served"
            " WHERE a.id = served.account_id AND a.simplefin_account_id IS NOT NULL"
        )
    )
    # Never served, in a budget with one connection: there is nothing else
    # it could be.
    bind.execute(
        sa.text(
            "UPDATE accounts a SET simplefin_connection_id = sole.id"
            " FROM ("
            "   SELECT budget_id, (array_agg(id))[1] AS id FROM simplefin_connections"
            "   GROUP BY budget_id HAVING count(*) = 1"
            " ) sole"
            " WHERE a.budget_id = sole.budget_id"
            "   AND a.simplefin_account_id IS NOT NULL"
            "   AND a.simplefin_connection_id IS NULL"
        )
    )


def upgrade() -> None:
    bind = op.get_bind()
    op.add_column(
        "simplefin_connections",
        sa.Column("budget_id", _UUID, sa.ForeignKey("budgets.id", ondelete="CASCADE")),
    )
    op.add_column(
        "accounts",
        sa.Column(
            "simplefin_connection_id",
            _UUID,
            sa.ForeignKey("simplefin_connections.id", ondelete="SET NULL"),
        ),
    )
    _place_connections(bind)
    _place_accounts(bind)
    op.alter_column("simplefin_connections", "budget_id", nullable=False)
    op.create_index("ix_simplefin_connections_budget_id", "simplefin_connections", ["budget_id"])
    op.create_index("ix_accounts_simplefin_connection_id", "accounts", ["simplefin_connection_id"])

    fk = _user_fk_name(bind)
    if fk:
        op.drop_constraint(fk, "simplefin_connections", type_="foreignkey")
    op.alter_column("simplefin_connections", "user_id", nullable=True)
    op.create_foreign_key(
        "fk_simplefin_connections_user",
        "simplefin_connections",
        "users",
        ["user_id"],
        ["id"],
        ondelete="SET NULL",
    )


def downgrade() -> None:
    bind = op.get_bind()
    # A row per user again: a connection whose creator is gone goes to the
    # budget's creator of record, and clones collapse onto their oldest row.
    bind.execute(
        sa.text(
            "UPDATE simplefin_connections c SET user_id = b.user_id"
            " FROM budgets b WHERE b.id = c.budget_id AND c.user_id IS NULL"
        )
    )
    # The sync log first: a run's connection cascades, so deleting a clone
    # would take its budget's whole log with it.
    bind.execute(
        sa.text(
            f"{_KEEPER} UPDATE sync_runs r SET connection_id = k.id"
            f" FROM {_CLONES} WHERE r.connection_id = c.id"
        )
    )
    bind.execute(
        sa.text(
            f"{_KEEPER} DELETE FROM simplefin_connections gone USING {_CLONES} WHERE gone.id = c.id"
        )
    )
    op.drop_constraint("fk_simplefin_connections_user", "simplefin_connections", type_="foreignkey")
    op.alter_column("simplefin_connections", "user_id", nullable=False)
    op.create_foreign_key(
        "simplefin_connections_user_id_fkey",
        "simplefin_connections",
        "users",
        ["user_id"],
        ["id"],
        ondelete="CASCADE",
    )
    op.drop_index("ix_accounts_simplefin_connection_id", table_name="accounts")
    op.drop_index("ix_simplefin_connections_budget_id", table_name="simplefin_connections")
    op.drop_column("accounts", "simplefin_connection_id")
    op.drop_column("simplefin_connections", "budget_id")
