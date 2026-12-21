import uuid
from datetime import date, datetime
from datetime import date as _PyDate  # un-shadowable alias for class-body annotations
from decimal import Decimal

from sqlalchemy import (
    BigInteger,
    Boolean,
    CheckConstraint,
    Column,
    Date,
    DateTime,
    Float,
    ForeignKey,
    Identity,
    Index,
    Integer,
    Numeric,
    Sequence,
    String,
    Table,
    Text,
    UniqueConstraint,
    func,
    text,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID, ExcludeConstraint
from sqlalchemy.orm import (
    DeclarativeBase,
    Mapped,
    mapped_column,
    query_expression,
    relationship,
)

from igab.ai.actions import PENDING as PENDING_ACTION
from igab.ai.context_window import MODEL_NAME_MAX
from igab.domain.payee_names import MATCH_PATTERN_MAX
from igab.domain.sync_attention import findings_of
from igab.guide.wishlist import WISH_NAME_MAX, WISH_TAG_MAX, WISH_VENDOR_MAX


class Base(DeclarativeBase):
    pass


def new_uuid() -> uuid.UUID:
    return uuid.uuid4()


# ─── Users ────────────────────────────────────────────────────────────────────


class User(Base):
    __tablename__ = "users"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    email: Mapped[str] = mapped_column(String(255), unique=True, nullable=False)
    password_hash: Mapped[str] = mapped_column(String(255), nullable=False)
    display_name: Mapped[str | None] = mapped_column(String(100))
    #: How direct the assistant is with this person when they are weighing a
    #: purchase: one of `ai.coach.TONES`. Per person, not per household — two
    #: people can want to be spoken to differently about the same budget.
    #: Null is the default tone.
    coach_tone: Mapped[str | None] = mapped_column(String(16))
    #: How the assistant sounds to them (`ai/voice.py`); null is the
    #: household's voice.
    assistant_voice: Mapped[str | None] = mapped_column(String(16))
    is_active: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Gates user management and global-surface writes (settings, backups).
    # sync_admin keeps the ADMIN_EMAIL user flagged at every boot.
    is_admin: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budgets: Mapped[list["Budget"]] = relationship(back_populates="user")


# ─── Budgets ──────────────────────────────────────────────────────────────────


class Budget(Base):
    __tablename__ = "budgets"
    __table_args__ = (UniqueConstraint("user_id", "name", name="uq_budget_user_name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    currency_code: Mapped[str] = mapped_column(String(3), default="USD", nullable=False)
    number_format: Mapped[str] = mapped_column(String(20), default="comma_dot", nullable=False)
    date_format: Mapped[str] = mapped_column(String(10), default="mdy", nullable=False)
    time_format: Mapped[str] = mapped_column(String(5), default="12h", nullable=False)
    #: Day of the month (1–28) before which an unmet target reads "pending"
    #: rather than "underfunded" — a household that funds across two
    #: paychecks does not want every envelope red on the 2nd. A target may
    #: override it with its own `check_after_day`.
    funding_day: Mapped[int] = mapped_column(Integer, default=1, nullable=False)
    #: `domain.enums.HistoryMode`: whether an imported budget's walks start
    #: from its import anchor ('anchored') or re-derive every month
    #: ('rederived'). Meaningless on a budget with no anchor rows, where both
    #: read the same. Read through `repositories.import_anchor_repo.
    #: ANCHOR_IN_FORCE` and nowhere else, so every anchor reader flips
    #: together. Server default only, like `Account.from_import`.
    history_mode: Mapped[str] = mapped_column(
        String(20), server_default=text("'anchored'"), nullable=False
    )
    #: What an import decided, as it decided it. A YNAB import always creates
    #: exactly one budget (the route 409s on a name clash), so this is 1:1 and
    #: needs no table of its own.
    #:
    #: Persisted rather than re-derived because it records an *event*: how many
    #: rows arrived, what the parity check found, which plan rows were left
    #: out. None of that is recoverable from the resulting budget, and it used
    #: to live only in a stack of toasts fired during a route change. The
    #: adjustable half of a review -- tags, account state -- is deliberately
    #: NOT stored here; it is read live, so a review reopened months later is
    #: about the budget as it is rather than as it arrived.
    import_summary: Mapped[dict | None] = mapped_column(JSONB)
    #: When someone last worked through that summary. Null means the review has
    #: not been seen, which is what makes it open by itself exactly once.
    import_reviewed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    user: Mapped["User"] = relationship(back_populates="budgets")
    accounts: Mapped[list["Account"]] = relationship(back_populates="budget", passive_deletes=True)
    category_groups: Mapped[list["CategoryGroup"]] = relationship(
        back_populates="budget", passive_deletes=True
    )
    categories: Mapped[list["Category"]] = relationship(
        back_populates="budget", passive_deletes=True
    )
    payees: Mapped[list["Payee"]] = relationship(back_populates="budget", passive_deletes=True)
    filters: Mapped[list["BudgetFilter"]] = relationship(
        back_populates="budget", passive_deletes=True
    )


class ApiKey(Base):
    """A long-lived, read-only credential for reaching this budget from an
    assistant.

    The app's own auth is a 30-minute JWT with a 90-day refresh token, and
    neither fits here: an MCP client is configured once and left alone, and a
    refresh token can mint full WRITE access to everything the person owns.
    A key is the narrow thing instead — read-only, scoped to named budgets,
    revocable on its own without signing anyone out.

    Vendor-agnostic by construction: it is a bearer token, so anything that
    can set an Authorization header can use it. There is no OAuth flow to
    implement per client.

    Only the HASH is stored. The key is shown once, on creation, and cannot
    be recovered — the same reason a password is not stored in the clear, and
    the reason the UI has to say so at the moment it shows one.
    """

    __tablename__ = "api_keys"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    #: What the person called it — "Claude on the laptop". Only ever for them.
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    #: SHA-256 of the key. Not bcrypt: this is a 256-bit random secret, not a
    #: password, so there is no low-entropy guess to slow down, and a key is
    #: verified on every request.
    key_hash: Mapped[str] = mapped_column(String(64), unique=True, nullable=False)
    #: The first few characters, kept in the clear so a list can say WHICH
    #: key a row is without being able to reconstruct it.
    prefix: Mapped[str] = mapped_column(String(16), nullable=False)
    #: Reserved, and today always "read". A write scope would need every tool
    #: to declare what it writes; the column exists so that arriving later is
    #: a migration rather than a redesign.
    scopes: Mapped[str] = mapped_column(String(40), default="read", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    last_used_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: Revoked rather than deleted, so a key that turns up in a log can still
    #: be identified afterwards.
    revoked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))

    budgets: Mapped[list["ApiKeyBudget"]] = relationship(
        back_populates="api_key", cascade="all, delete-orphan"
    )


class ApiKeyBudget(Base):
    """Which budgets one key may read.

    A join table rather than a column on the key: the answer is a set, and a
    key that reached every budget its owner has would silently widen the
    moment they made another one.
    """

    __tablename__ = "api_key_budgets"

    api_key_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("api_keys.id", ondelete="CASCADE"), primary_key=True
    )
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), primary_key=True
    )

    api_key: Mapped["ApiKey"] = relationship(back_populates="budgets")


class BudgetMember(Base):
    """Who can use a budget, and at what level.

    Authorization source of truth: every *Access guard in dependencies.py
    resolves through this table. Budget.user_id remains the creator-of-record
    (it anchors uq_budget_user_name and cascade semantics) but grants no
    access by itself — creation inserts an 'owner' row here.

    Roles: 'owner' (delete budget, manage members) and 'member' (full
    day-to-day use). A budget always has at least one owner — the API refuses
    to remove the last one.
    """

    __tablename__ = "budget_members"
    __table_args__ = (Index("ix_budget_members_user", "user_id"),)

    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), primary_key=True
    )
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), primary_key=True
    )
    # 'owner' | 'member'
    role: Mapped[str] = mapped_column(String(10), default="member", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── Accounts ─────────────────────────────────────────────────────────────────


class AccountType(Base):
    """Per-budget registry of account types.

    Built-in rows (is_system=True) are seeded for every budget from
    igab.domain.account_types; users add custom rows. The row is the source of
    truth for label, asset/liability classification, and default budget
    participation. accounts.account_type (the row's key) and
    accounts.classification are denormalized mirrors kept join-free for
    sidebar/report queries — igab.services.account_type_service is their only
    writer.
    """

    __tablename__ = "account_types"
    __table_args__ = (UniqueConstraint("budget_id", "key", name="uq_account_type_budget_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    key: Mapped[str] = mapped_column(String(30), nullable=False)
    label: Mapped[str] = mapped_column(String(50), nullable=False)
    # 'asset' | 'liability'
    classification: Mapped[str] = mapped_column(String(20), nullable=False)
    default_on_budget: Mapped[bool] = mapped_column(Boolean, nullable=False)
    # Whether accounts of this type count as savings by default. Only asset
    # types read it; see Account.counts_as_savings.
    default_counts_as_savings: Mapped[bool] = mapped_column(
        Boolean, nullable=False, server_default="true"
    )
    # User-facing explanation of what the type means and implies
    description: Mapped[str | None] = mapped_column(Text)
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class Account(Base):
    __tablename__ = "accounts"
    __table_args__ = (
        # Unique among LIVE rows only: deletes are soft, so a full constraint
        # burned a deleted row's name forever — "already exists" against a
        # list showing nothing. Same rule as budget_views/budget_filters.
        Index(
            "uq_account_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # FK default (NO ACTION) checks at statement end, so a budget delete may
    # cascade to accounts and account_types in either order; RESTRICT would
    # fail mid-cascade. Custom-type deletion is guarded at the API layer.
    account_type_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("account_types.id"), nullable=False, index=True
    )
    # Mirror of the type row's key — kept join-free for queries and the API
    account_type: Mapped[str] = mapped_column(String(30), nullable=False)
    on_budget: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Mirror of the type row's classification ('asset' | 'liability') — set for
    # every account, on-budget included. NOT NULL since b8c3e5a71f42: a null
    # here reads as UNKNOWN in SQL, which makes both `= 'liability'` and its
    # negation decline, silently disabling every rule that branches on it.
    classification: Mapped[str] = mapped_column(String(20), nullable=False)
    #: Whether money moved into this (off-budget asset) account is saving. A
    #: brokerage is; a car or a house is not — buying one is spending and
    #: selling one is income (`domain/activity_class.py`, rules 5 and 7). Read
    #: only for off-budget assets. The server default lets a budget snapshot
    #: taken before the column existed still restore.
    counts_as_savings: Mapped[bool] = mapped_column(
        Boolean, default=True, nullable=False, server_default="true"
    )
    #: Whether this account's balance is part of the emergency fund. Chosen,
    #: never guessed. Valid only on an off-budget asset that counts as savings —
    #: the account endpoints refuse anything else — and read only through
    #: `txn_filters.EMERGENCY_FUND_ACCOUNT`, which also requires that shape, so
    #: a flag left on an account that later moves on budget reads false rather
    #: than counting budget cash twice. The server default lets an older
    #: snapshot restore.
    counts_toward_emergency_fund: Mapped[bool] = mapped_column(
        Boolean, default=False, nullable=False, server_default="false"
    )
    is_closed: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    #: Account and routing numbers, Fernet-encrypted at rest with the same key
    #: bank sync uses (services/secrets.py). Never snapshotted into the change
    #: log; served only through the secrets endpoint. The last four digits
    #: are kept in the clear for the masked display.
    account_number_encrypted: Mapped[str | None] = mapped_column(Text)
    routing_number_encrypted: Mapped[str | None] = mapped_column(Text)
    account_number_last4: Mapped[str | None] = mapped_column(String(4))

    @property
    def has_routing_number(self) -> bool:
        """For the response: the masked display needs to know one exists
        without the number ever leaving the secrets endpoint."""
        return self.routing_number_encrypted is not None

    simplefin_account_id: Mapped[str | None] = mapped_column(String(255))
    simplefin_account_name: Mapped[str | None] = mapped_column(String(255))
    #: The bank connection that serves this account. Routing, not identity:
    #: the link is still `simplefin_account_id`, and this only says which of
    #: a budget's connections to ask for it. Null means "not known yet" — an
    #: account linked before connections belonged to budgets, or one whose
    #: connection was removed — and the next run whose feed offers the
    #: account fills it (`SimpleFINService._claim`).
    simplefin_connection_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("simplefin_connections.id", ondelete="SET NULL"),
        index=True,
    )
    #: The bridge's institution connection behind this account (the feed's
    #: `conn_id`), as the last feed that carried the account gave it. The id
    #: a `con.auth` error names. Kept because a one-account sync's feed
    #: carries only that account, while its errlist still names every lapsed
    #: institution: without it, the accounts behind a lapse could not be
    #: told apart from the healthy ones (`domain.sync_window.accounts_behind_lapse`).
    #: Null until a feed has carried it.
    simplefin_conn_ref: Mapped[str | None] = mapped_column(String(255))
    simplefin_sync_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    first_sync_complete: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    last_simplefin_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    simplefin_balance: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: When the bank computed `simplefin_balance` — the bridge's own
    #: `balance-date`, not the time we fetched it.
    #:
    #: Without it the balance reads as live, and a bridge running a day
    #: behind turns every hour of ordinary spending into "rows are missing".
    #: The gap between this and `last_simplefin_sync_at` is the bridge's lag,
    #: and it is the difference between a stale comparison and a real fault
    #: (`domain/bank_balance.py`). Null when the bridge did not say, which
    #: every account was before this column existed.
    simplefin_balance_date: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: Which way round this institution reports a debt — 'ledger' (IGAB's own
    #: frame, a debt is negative) or 'lender' (a debt is positive, a payment
    #: negative). See `domain/bank_frame.py`.
    #:
    #: Decided from the first decisive observation and then KEPT, which is the
    #: load-bearing part: a card can legitimately be overpaid and a loan can
    #: legitimately report an escrow overage, so re-detecting every sync would
    #: flip an account's sign on an ordinary month. Null until a balance with
    #: a sign has been seen; a null syncs verbatim, exactly as every account
    #: did before the column existed.
    simplefin_sign_frame: Mapped[str | None] = mapped_column(String(10))
    last_reconciled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_reconciled_balance: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: The day this account joined the budget. Rows dated before it are opening
    #: position, not budgeted activity: nothing is auto-categorized there on
    #: first sync, and on a budget account an uncategorized one is neither
    #: flagged as needing a category (`NEEDS_CATEGORY`) nor counted by any
    #: report — it classes `OPENING_BALANCE` (`domain/activity_class.py`,
    #: rule 4) until someone files it.
    #:
    #: A card carried in with three months of bank history is the case. Every
    #: swipe before you started lands in an envelope funded for one month, and
    #: the grid fills with red for money spent before the budget existed. That
    #: debt is opening balance — it belongs in the card's Uncovered, retired by
    #: assigning to the card, not covered from Ready to Assign.
    #:
    #: NULL means "behave as before", which is every account until someone
    #: answers the question — so the migration changes no figure anywhere. A
    #: `date`, not `created_at`: that timestamp is the right *default* to offer
    #: and the wrong rule to obey. It resets when an account is re-added, it
    #: cannot be corrected, and it is UTC where transaction dates are local,
    #: which puts a midnight boundary between them.
    budget_start_date: Mapped[date | None] = mapped_column(Date)
    #: The account came in with a YNAB import, so the import anchor's figures
    #: already describe its history. Only such an account can carry a late
    #: arrival (`txn_filters.LATE_ARRIVAL`): a row dated in the anchor month
    #: that reached IGAB after the import counts in the import month. An
    #: account linked afterwards brings its bank history as opening position
    #: — its Starting Balance already nets those rows — so counting them in
    #: an envelope would charge the budget twice. Set once, by the importer;
    #: never edited.
    #:
    #: Server default only, no Python default: an INSERT that never names the
    #: column must still work against a schema from before it existed (the
    #: migration tests build old rows from these very tables).
    from_import: Mapped[bool] = mapped_column(Boolean, server_default=text("false"), nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship(back_populates="accounts")
    transactions: Mapped[list["Transaction"]] = relationship(
        back_populates="account", foreign_keys="Transaction.account_id"
    )
    linked_category: Mapped["Category | None"] = relationship(
        back_populates="linked_account", foreign_keys="Category.linked_account_id"
    )


# ─── Payees ───────────────────────────────────────────────────────────────────


class Payee(Base):
    __tablename__ = "payees"
    __table_args__ = (
        # Unique among LIVE rows only: deletes are soft, so a full constraint
        # burned a deleted row's name forever — "already exists" against a
        # list showing nothing. Same rule as budget_views/budget_filters.
        Index(
            "uq_payee_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(255), nullable=False)
    default_category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    transfer_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="SET NULL"), index=True
    )
    # Raw bank names that should map to this payee, as a list — a bank name
    # may itself contain a comma ("… DOE, JANE"), which is why this is
    # not a delimited string. Trimmed, unique ignoring case; see
    # igab.domain.payee_names.dedupe_samples.
    mapping_samples: Mapped[list[str]] = mapped_column(
        JSONB, nullable=False, default=list, server_default=text("'[]'::jsonb")
    )
    # Regex applied to incoming raw payee names; a match assigns the transaction
    # to this payee before fuzzy matching runs.
    match_pattern: Mapped[str | None] = mapped_column(String(MATCH_PATTERN_MAX), nullable=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship(back_populates="payees")
    default_category: Mapped["Category | None"] = relationship(foreign_keys=[default_category_id])
    transfer_account: Mapped["Account | None"] = relationship(foreign_keys=[transfer_account_id])
    tags: Mapped[list["Tag"]] = relationship(secondary="payee_tags", back_populates="payees")


# ─── Category Groups ──────────────────────────────────────────────────────────


class CategoryGroup(Base):
    __tablename__ = "category_groups"
    __table_args__ = (
        # Unique among LIVE rows only: deletes are soft, so a full constraint
        # burned a deleted row's name forever — "already exists" against a
        # list showing nothing. Same rule as budget_views/budget_filters.
        Index(
            "uq_category_group_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
        UniqueConstraint("budget_id", "system_key", name="uq_category_group_budget_system_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: When it was archived. NULL for rows archived before the column
    #: existed, and rendered as "date unknown" rather than invented —
    #: `updated_at` cannot serve, since any edit bumps it.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    is_system: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: Reserved for a group the app seeds and protects by key. None is in use
    #: today: the wishlist's group was the only one, and since the wishlist
    #: stopped owning envelopes it is an ordinary group. NOT `is_system`: that
    #: flag means the Income arrangement (not assignable, outside Ready to
    #: Assign).
    system_key: Mapped[str | None] = mapped_column(String(30), nullable=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    #: Does this group hold nothing but card envelopes? The grid
    #: never draws such a group, and `CategoryGroupRepository.reorder` lets a
    #: client omit it for that reason.
    #:
    #: Not a column: it is derived from the group's live categories and would
    #: go stale the moment one is added, moved, hidden or deleted. The rule is
    #: `GROUP_IS_CARD_ONLY` (repositories/category_filters.py) and nothing else
    #: may restate it — the client used to, from a category list that filters
    #: hidden rows, so it could not have computed the same answer.
    #:
    #: Populated only by `CategoryGroupRepository.with_served_fields`. Left
    #: alone it reads `None`, which `CategoryGroupResponse` rejects: a path that
    #: forgets fails loudly instead of quietly drawing the card group as an
    #: empty header.
    is_card_only: Mapped[bool] = query_expression()

    #: How many of this group's live categories are archived — the envelopes the
    #: budget grid does not draw. A group whose categories are all archived is
    #: an empty header on the page and a group full of envelopes everywhere
    #: else, and nothing on the grid said so.
    #:
    #: Not a column, for `is_card_only`'s reason: archiving a category does not
    #: touch this row. The rule is `GROUP_ARCHIVED_CATEGORY_COUNT`
    #: (repositories/category_filters.py) and nothing else may restate it — the
    #: client cannot, since its category list filters archived rows out.
    #:
    #: Populated by the same loader, and required in the response for the same
    #: reason: a path that forgets must raise, not report a group as empty when
    #: it is not.
    archived_category_count: Mapped[int] = query_expression()

    budget: Mapped["Budget"] = relationship(back_populates="category_groups")
    categories: Mapped[list["Category"]] = relationship(
        back_populates="group", order_by="[Category.sort_order, Category.name]"
    )


# ─── Categories ───────────────────────────────────────────────────────────────


class Category(Base):
    __tablename__ = "categories"
    __table_args__ = (
        # Unique among LIVE rows only: deletes are soft, so a full constraint
        # burned a deleted row's name forever — "already exists" against a
        # list showing nothing. Same rule as budget_views/budget_filters.
        Index(
            "uq_category_group_name_live",
            "category_group_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
        CheckConstraint(
            "savings_mode IN ('sent_out', 'kept_here')",
            name="ck_categories_savings_mode",
        ),
        # One keyed envelope per budget among LIVE rows — the soft-delete rule
        # the name index above follows, for the same reason.
        Index(
            "uq_category_budget_system_key_live",
            "budget_id",
            "system_key",
            unique=True,
            postgresql_where=text("system_key IS NOT NULL AND NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    category_group_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("category_groups.id", ondelete="CASCADE"), nullable=False
    )
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Display-only annotation shown after the name (e.g. a funding reminder
    # like "$457/mo") — keeps decorations out of the name itself so AI
    # category matching and search see clean names.
    subtitle: Mapped[str | None] = mapped_column(String(100))
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    note: Mapped[str | None] = mapped_column(Text)
    is_archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: When it was archived. NULL for rows archived before the column
    #: existed, and rendered as "date unknown" rather than invented —
    #: `updated_at` cannot serve, since any edit bumps it.
    archived_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # For CC payment categories — links to the credit card account
    linked_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="SET NULL"), index=True
    )
    # For liability payment categories — this category's outflows feed the
    # liability's payment history. Mutually exclusive with linked_account_id
    # (service-layer enforced, not a DB constraint).
    linked_liability_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("liabilities.id", ondelete="SET NULL"), index=True
    )
    #: How a savings category's money counts as saved: 'sent_out' or
    #: 'kept_here'. The explicit choice only — NULL means the tags decide, and
    #: the answer is `savings_role`, never this column. Kept when the tags are
    #: removed, so re-tagging restores what the household chose.
    savings_mode: Mapped[str | None] = mapped_column(String(10))
    #: An envelope the app makes and finds by key rather than by name, so a
    #: rename does not lose it. `card_interest` (services/card_payment.py
    #: `CARD_INTEREST_KEY`) is the only one: the budget's Interest & fees
    #: envelope, drawn in the Credit cards section. Otherwise an ordinary
    #: envelope — the key says where it lives, not what it may do.
    system_key: Mapped[str | None] = mapped_column(String(40), nullable=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    #: Is this envelope drawn in the Credit cards section instead of the grid?
    #: A card's own envelope, or the Interest & fees envelope. Not a column:
    #: it is `linked_account_id` or `system_key`, and a stored copy of either
    #: answer would be a second source for it. The rule is
    #: `CARD_SECTION_CATEGORY` (repositories/category_filters.py), which
    #: `GROUP_IS_CARD_ONLY` and the category reorder rule also read, so the
    #: grid, the group header and the reorder cannot disagree about a row.
    #: Populated by `CategoryRepository.with_eligibility`; required in the
    #: response, so a path that forgets raises instead of drawing the envelope
    #: in the grid.
    in_card_section: Mapped[bool] = query_expression()

    @property
    def is_protected(self) -> bool:
        """Is this envelope kept by the app — no rename, archive, delete or move?

        Today that is the Interest & fees envelope (`system_key` set). A
        plain property, not a `query_expression`: it reads a column of this
        row, so it cannot go stale or be left unpopulated. The refusals live
        in `CategoryService` (`require_unlocked`, `_blocking_link`, the
        archive preview); this is only how the client learns which rows they
        apply to, so it can stop offering the actions.
        """
        return self.system_key is not None

    #: 'none', 'sent_out' or 'kept_here' — how this category's money counts as
    #: saved. Not a column: it reads the category's tags, which change without
    #: this row being touched, and a stored copy would go stale on every tag
    #: edit. The rule is `SAVINGS_ROLE` (repositories/category_filters.py).
    #: Populated by `CategoryRepository.with_eligibility`; required in the
    #: response, so a path that forgets raises.
    savings_role: Mapped[str] = query_expression()

    #: May money be budgeted or moved into this envelope? Not a column, and
    #: none could be: it reads the *group's* is_system and is_archived, which
    #: change without this row being touched. Populated only by
    #: `CategoryRepository.with_eligibility`; left alone it reads None.
    is_assignable: Mapped[bool] = query_expression()
    #: Where money may ENTER, as opposed to what a picker may offer.
    #: Differs from is_assignable on exactly the card's envelope, which is
    #: funded by the cards section and listed by nothing.
    is_fundable: Mapped[bool] = query_expression()
    #: May a transaction leg be filed here? Differs from is_assignable on
    #: system groups — income is filed into one — and on linked categories.
    is_categorizable: Mapped[bool] = query_expression()

    group: Mapped["CategoryGroup"] = relationship(back_populates="categories")
    budget: Mapped["Budget"] = relationship(back_populates="categories")
    linked_account: Mapped["Account | None"] = relationship(
        back_populates="linked_category", foreign_keys=[linked_account_id]
    )
    linked_liability: Mapped["Liability | None"] = relationship(
        back_populates="linked_category", foreign_keys=[linked_liability_id]
    )
    assignments: Mapped[list["BudgetAssignment"]] = relationship(back_populates="category")
    target: Mapped["CategoryTarget | None"] = relationship(back_populates="category", uselist=False)
    tags: Mapped[list["Tag"]] = relationship(secondary="category_tags", back_populates="categories")


# ─── Category Targets ─────────────────────────────────────────────────────────


class CategoryTarget(Base):
    __tablename__ = "category_targets"
    __table_args__ = (
        # The service refuses these first (`TargetService.validate`) and says
        # why; this is the backstop for a path that writes the row directly
        # (the sample generator, a snapshot import).
        CheckConstraint(
            "target_limit IS NULL OR (target_limit > 0"
            " AND target_type IN ('monthly_funding', 'weekly_funding'))",
            name="ck_category_targets_limit",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("categories.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    target_type: Mapped[str] = mapped_column(String(30), nullable=False)
    target_amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    #: Savings balance only: paces the shortfall over the months left.
    target_date: Mapped[date | None] = mapped_column(Date)
    #: Overrides the budget's `funding_day` for this target (1–28).
    check_after_day: Mapped[int | None] = mapped_column(Integer)
    #: Weekly funding only: 0=Monday … 6=Sunday. This month's duty is the
    #: amount times the number of that weekday in the month.
    weekday: Mapped[int | None] = mapped_column(Integer)
    #: Monthly and weekly funding only: "Stop at $L". The month asks for its
    #: rate until the balance carried in reaches L, and only the part still
    #: missing once it is close (`TargetService.duty`). Holding L reads
    #: funded, however little was assigned this month. None: no cap.
    target_limit: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    category: Mapped["Category"] = relationship(back_populates="target")


# ─── Transactions ─────────────────────────────────────────────────────────────


class Transaction(Base):
    __tablename__ = "transactions"
    __table_args__ = (
        # DB-level dedup backstop: at most one LIVE row per bank/import identity.
        # Soft-deleted rows are excluded so links can be re-made after deletes.
        Index(
            "uq_transactions_account_sync_id",
            "account_id",
            "sync_id",
            unique=True,
            postgresql_where=text("sync_id IS NOT NULL AND NOT is_deleted"),
        ),
        Index(
            "uq_transactions_account_import_id",
            "account_id",
            "import_id",
            unique=True,
            postgresql_where=text("import_id IS NOT NULL AND NOT is_deleted"),
        ),
        # Nearby-payee suggestions scan only located rows
        Index(
            "ix_transactions_budget_location",
            "budget_id",
            postgresql_where=text("latitude IS NOT NULL"),
        ),
        # Serves the register's per-account date-ordered scans; its leading
        # account_id also covers the FK's referential-integrity checks
        Index("ix_transactions_account_date", "account_id", "date"),
        # One LIVE projected interest row per loan and month. Tombstones (a
        # declined month: deleted, month kept) sit outside it on purpose.
        Index(
            "uq_transactions_account_projected_interest_month",
            "account_id",
            "projected_interest_month",
            unique=True,
            postgresql_where=text("projected_interest_month IS NOT NULL AND NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="CASCADE"), nullable=False
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)  # type: ignore[reportGeneralTypeIssues]
    # When bank data overwrites `date` (posting, match linking), the prior
    # user-entered date is preserved here for display as provenance metadata.
    # _PyDate alias: the `date` name is shadowed by the column above.
    entered_date: Mapped[_PyDate | None] = mapped_column(Date, nullable=True)
    # When the bank's posted amount overwrites `amount` — a pending row
    # posting, or an accepted amount-change review — the prior amount is
    # preserved here once. The same provenance pattern as entered_date, and
    # what lets the bank-record tooltip say "amount updated from X".
    entered_amount: Mapped[Decimal | None] = mapped_column(Numeric(19, 4), nullable=True)
    # The bank's posted date for synced/matched rows. `date` stays the user's
    # ledger date (budget months follow it); this is display-only provenance.
    bank_posted_date: Mapped[_PyDate | None] = mapped_column(Date, nullable=True)
    amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    # The bank's own amount and payee string, kept verbatim as provenance.
    # `amount` and `payee_id` are the user's ledger values and may be edited
    # or (on the pending→posted path) overwritten by the bank; these are not.
    bank_amount: Mapped[Decimal | None] = mapped_column(Numeric(19, 4), nullable=True)
    bank_payee: Mapped[str | None] = mapped_column(Text, nullable=True)
    payee_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payees.id", ondelete="SET NULL"), index=True
    )
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    # The category this row was filed in before that category was deleted, kept
    # as provenance the way `entered_date` and `bank_payee` are.
    #
    # DISPLAY AND UNDO ONLY — provenance, never a category. Nothing may
    # aggregate, filter or count on these: clearing `category_id` is precisely
    # the statement that this row is uncategorized, and a reader that treats
    # prior_* as a category recreates the bug they exist to replace (a
    # transaction that renders as filed, is counted as filed, and points at a
    # category no longer in the budget).
    #
    # Both, not just the name: the id is the identity — delete "Groceries",
    # recreate it, delete it again, and the two are distinct — while the name
    # is frozen here because the soft-deleted row it came from can be renamed
    # (retroactively rewriting history) or hard-deleted with the budget.
    prior_category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    prior_category_name: Mapped[str | None] = mapped_column(String(255), nullable=True)
    memo: Mapped[str | None] = mapped_column(Text)
    cleared: Mapped[str] = mapped_column(String(20), default="uncleared", nullable=False)
    approved: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # Where the transaction was entered (mobile quick-add, opt-in). Coordinates
    # are not money: float64 error at Earth scale is far below GPS accuracy,
    # and they never enter any amount computation.
    latitude: Mapped[float | None] = mapped_column(Float(53), nullable=True)
    longitude: Mapped[float | None] = mapped_column(Float(53), nullable=True)
    # Paired transfer link
    transfer_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transactions.id", ondelete="SET NULL"), index=True
    )
    # Split parent
    parent_transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transactions.id", ondelete="CASCADE"), index=True
    )
    is_split: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Import deduplication (CSV/YNAB file imports)
    import_id: Mapped[str | None] = mapped_column(String(255))
    import_batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    import_description: Mapped[str | None] = mapped_column(Text)
    # Bank sync deduplication (SimpleFIN, future: Plaid, etc.)
    sync_id: Mapped[str | None] = mapped_column(String(255))
    sync_source: Mapped[str | None] = mapped_column(String(50))
    # Where the row came from: 'manual' | 'import' (a CSV file) | 'ynab' (the
    # YNAB import — the rows its anchor already describes, which is why it
    # is told apart from a CSV: `txn_filters.LATE_ARRIVAL`) | 'sync' | 'scheduled' |
    # 'ai_receipt' | 'ai_nl'. Set by TransactionService.create (and the bulk
    # importers), never accepted from a client. NULL means "unknown" — rows
    # written before this was stamped. It cannot be backfilled: a hand-typed
    # row the bank later matched carries sync_source too, and would be
    # misfiled as a sync row. This is what lets the register show that a row
    # the bank matched was entered by the user first.
    created_via: Mapped[str | None] = mapped_column(String(20))
    # The schedule this row was entered from (Enter now, or the nightly run
    # posting it on its date). Served, so the row can say so — and the cash
    # projection partitions on it (txn_filters.reapplied_by_schedule): a row
    # carrying the id of a schedule it projects leaves the sampled history.
    # For a schedule with no payee and no category it is the ONLY link, so
    # every path that enters a row from a schedule must stamp it, or the
    # projection books that bill twice.
    scheduled_transaction_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    # The month (its first day) this row is the app's PROJECTION of a loan's
    # interest charge for — written from the terms on file by
    # services/projected_interest.py, because a lender's interest is a
    # separate payee-less outflow nothing else writes. NULL on every other
    # row. Three states, read through txn_filters.PROJECTED_INTEREST_ROW:
    # - live + month: a projection, replaced (retired) when the lender's own
    #   row arrives;
    # - deleted + month: a TOMBSTONE — the person declined that month, and it
    #   is never projected again;
    # - month NULL: an ordinary row. Editing a projection's amount, date,
    #   cleared state or account adopts it as real
    #   (domain.projected_interest.adopts_projection); the app's own retire
    #   clears the month as it deletes, so a retire is never a tombstone.
    projected_interest_month: Mapped[_PyDate | None] = mapped_column(Date, nullable=True)
    # SimpleFIN match link
    linked_transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transactions.id", ondelete="SET NULL"), index=True
    )
    link_confidence: Mapped[Decimal | None] = mapped_column(Numeric(3, 2))
    has_sync_source: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    #: Does the user still have to file this row? **Not a column** — no value is
    #: stored, and none could be: the answer depends on the counterpart
    #: account's `on_budget`, which changes without this row being touched.
    #:
    #: It exists so the rule has exactly one implementation. The register used
    #: to re-derive it in TypeScript, and the two spent months disagreeing —
    #: a badge counting 3 above a list drawing 930. The rule is
    #: `NEEDS_CATEGORY` (repositories/txn_filters.py) and nothing else may
    #: restate it; clients read this field.
    #:
    #: Populated only by queries that ask, via
    #: `TransactionRepository.with_computed`. Left alone it reads `None`,
    #: which `TransactionResponse` rejects — a path that forgets fails loudly
    #: instead of quietly reporting everything as filed.
    needs_category: Mapped[bool] = query_expression()

    #: Whether this transaction waits on the person — to approve, to file —
    #: as the review banner and the sidebar's dot count it
    #: (`txn_filters.NEEDS_APPROVAL` / `NEEDS_FILING`). Per transaction: a split
    #: line reads False and its parent carries the answer. A pending row reads
    #: False for both: it is on its way, not waiting. Required on the response,
    #: populated by `TransactionRepository.with_computed`, like needs_category.
    awaiting_approval: Mapped[bool] = query_expression()
    awaiting_category: Mapped[bool] = query_expression()

    #: The person's own row, matched to a charge the bank has authorised and
    #: not yet posted (`txn_filters.USER_ROW_ON_HOLD`): counted in the balance
    #: as any entry is, and due to clear by itself when the charge posts.
    #:
    #: Not a column, and not a `cleared` value. It is three columns read
    #: together (the bank id, the absent posting date, `uncleared`), each
    #: written by a different path, so a stored copy would be a fourth thing
    #: to keep true; and a stored `pending` on a person's row is what the hold
    #: sweep removes and what the balance leaves out. The sync's absence
    #: judgment reads the same expression, so what the register calls
    #: bank-pending is exactly what a sync will clear or release.
    #: Populated by `TransactionRepository.with_computed`; required on the
    #: response, like needs_category.
    bank_pending: Mapped[bool] = query_expression()

    #: The month this row counts in for budget math — `txn_filters.BUDGET_MONTH`,
    #: its own month except a late arrival, which counts in the import month.
    #: And whether it counts before the import month on an anchored budget
    #: (`PREDATES_IMPORT`), where editing it moves no envelope.
    #:
    #: Computed, not columns: both turn on the budget's import anchor and the
    #: account's `from_import`, which change without this row being touched.
    #: Populated only through `TransactionRepository.with_computed`; required
    #: on `TransactionResponse`, so a path that forgets raises instead of
    #: telling the register a late row counts in its own month.
    counts_in_month: Mapped[_PyDate] = query_expression()
    predates_import: Mapped[bool] = query_expression()

    #: The account on the other side of this transfer, or None for a plain
    #: transaction. The rule is `COUNTERPART_ACCOUNT_ID`
    #: (repositories/txn_filters.py): the linked partner's account when the
    #: link exists, else the account the transfer payee names — the client
    #: cannot compute this (a linked leg's payee can be null or wrong, and the
    #: partner row may not be loaded), so the server serves it.
    #:
    #: Not a column: it is derived state (transfer_id + payee), and a stored
    #: copy would go stale the moment either side is retargeted.
    #: Populated by `TransactionRepository.with_computed`, alongside
    #: needs_category. Unlike needs_category, None is a legal value here, so a
    #: path that forgets the loader degrades to "not a transfer" instead of
    #: raising — tests/integration/test_transfer_counterpart.py sweeps every
    #: serializing path for exactly that.
    counterpart_account_id: Mapped[uuid.UUID | None] = query_expression()

    #: Who this row was paid to: its own payee, or for a split leg (which
    #: carries none) its parent's. The rule is `PAYEE_OF_RECORD_ID`
    #: (repositories/txn_filters.py), the same one reports group by. Served
    #: because a list of legs does not hold their parents — the client is
    #: missing the input. Not a column: a stored copy would go stale the
    #: moment the parent's payee is edited. Populated by
    #: `TransactionRepository.with_computed`; None is legal (no payee).
    payee_of_record_id: Mapped[uuid.UUID | None] = query_expression()

    account: Mapped["Account"] = relationship(
        back_populates="transactions", foreign_keys=[account_id]
    )
    payee: Mapped["Payee | None"] = relationship(foreign_keys=[payee_id])
    category: Mapped["Category | None"] = relationship(foreign_keys=[category_id])
    # Transfer partner
    transfer: Mapped["Transaction | None"] = relationship(
        foreign_keys=[transfer_id], remote_side="Transaction.id"
    )
    # Split children
    splits: Mapped[list["Transaction"]] = relationship(
        foreign_keys=[parent_transaction_id], back_populates="parent"
    )
    parent: Mapped["Transaction | None"] = relationship(
        foreign_keys=[parent_transaction_id], back_populates="splits", remote_side="Transaction.id"
    )
    # SimpleFIN link partner
    linked_transaction: Mapped["Transaction | None"] = relationship(
        foreign_keys=[linked_transaction_id], remote_side="Transaction.id"
    )
    # Attachments (receipts, etc.)
    attachments: Mapped[list["TransactionAttachment"]] = relationship(
        back_populates="transaction", cascade="all, delete-orphan"
    )


# ─── Budget Assignments ───────────────────────────────────────────────────────


class BudgetAssignment(Base):
    __tablename__ = "budget_assignments"
    __table_args__ = (
        UniqueConstraint("category_id", "month", name="uq_assignment_category_month"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="CASCADE"), nullable=False
    )
    month: Mapped[date] = mapped_column(Date, nullable=False)
    assigned: Mapped[Decimal] = mapped_column(Numeric(19, 4), default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    category: Mapped["Category"] = relationship(back_populates="assignments")


class BudgetMove(Base):
    """Audit trail of envelope-to-envelope money moves (NULL side = TBA)."""

    __tablename__ = "budget_moves"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    month: Mapped[date] = mapped_column(Date, nullable=False)
    from_category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    to_category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── Change Log (undo/audit) ──────────────────────────────────────────────────


#: Stamps `ChangeLog.undo_seq` at undo time (see that column). Declared on
#: the metadata so `create_all` (tests, fresh installs) creates it alongside
#: the table; migration c4e8b2a71d59 creates it for existing databases.
CHANGE_LOG_UNDO_SEQ = Sequence("change_log_undo_seq", metadata=Base.metadata)


class ChangeLog(Base):
    """Audit log of user-visible mutations, with enough state to undo them.

    `before`/`after` are full JSONB snapshots of the entity's restorable
    fields (create: after only; delete: before only). `batch_id` groups the
    rows of one compound operation — a transfer pair, a split, a merge, an
    import, a bulk action — which is always undone as a unit. `undone_at`
    marks a change as reverted; undo never appends new rows.
    """

    __tablename__ = "change_log"
    __table_args__ = (
        Index("ix_change_log_budget_created", "budget_id", "created_at"),
        Index("ix_change_log_batch", "batch_id"),
        # Every hot selection (latest live, live-after, batch) filters on
        # budget_id and sorts by seq; (budget_id, created_at) cannot serve
        # that and the log only grows.
        Index("ix_change_log_budget_seq", "budget_id", "seq"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    # created_at is the transaction timestamp — identical for every row in a
    # request — so this identity column is the only total order, needed to
    # undo a batch's changes in exact reverse order.
    seq: Mapped[int] = mapped_column(BigInteger, Identity(), nullable=False, unique=True)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    # transaction | payee | category | category_group | assignment
    entity_type: Mapped[str] = mapped_column(String(30), nullable=False)
    entity_id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), nullable=False)
    # create | update | delete | approve | import | merge
    action: Mapped[str] = mapped_column(String(20), nullable=False)
    before: Mapped[dict | None] = mapped_column(JSONB)
    after: Mapped[dict | None] = mapped_column(JSONB)
    batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    # manual | import | ai | system
    source: Mapped[str] = mapped_column(String(20), default="manual", nullable=False)
    # Who made the change — NULL for system/AI/scheduler actors. SET NULL on
    # user deletion so history outlives accounts.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    undone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    # Redo-stack order. `undone_at` is func.now() — the TRANSACTION timestamp,
    # identical for every row one request undoes — so a multi-row "revert to
    # here" left the redo candidate ambiguous, and tie-breaking by `seq` picked
    # the WRONG end (redo must replay the most recently undone row first,
    # which is the OLDEST seq of the reverted run). Stamped from its own
    # sequence (`change_log_undo_seq`) when a row is undone, cleared again on
    # redo; NULL means live.
    undo_seq: Mapped[int | None] = mapped_column(BigInteger)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── Category Balance Snapshots (derived cache) ───────────────────────────────


class CategoryMonthSnapshot(Base):
    """Per-(category, month) balance cache derived from transactions and
    assignments — materializes BudgetService's carryover simulation.

    Rows exist only for months where the category has assignments or activity.
    `available` is the raw end-of-month value: it may be negative in that
    month, and readers floor it at zero when carrying it into later months.
    Rows are never updated in place — a rebuild replaces the whole budget's
    rows, and validity is signalled solely by the budget's BudgetSnapshotMeta
    row (invalidated by igab.db.invalidation on any relevant write).
    """

    __tablename__ = "category_month_snapshots"
    __table_args__ = (
        UniqueConstraint("category_id", "month", name="uq_snapshot_category_month"),
        Index("ix_snapshot_budget_month", "budget_id", "month"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="CASCADE"), nullable=False
    )
    month: Mapped[date] = mapped_column(Date, nullable=False)
    assigned: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    activity: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    available: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class BudgetSnapshotMeta(Base):
    """Presence of a row means the budget's category snapshots are valid."""

    __tablename__ = "budget_snapshot_meta"

    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), primary_key=True
    )
    computed_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    #: Which rebuild this row records — new on every one
    #: (`SnapshotRepository.replace_for_budget`). What an in-process cache of
    #: a figure derived from the same inputs keys on (`services.walk_cache`):
    #: presence says the data has not moved since the rebuild, and this says
    #: *which* rebuild, so an entry from before an invalidation can never
    #: match the row a later rebuild writes. Not `computed_at`: that is the
    #: transaction's start time, shared by two rebuilds in one transaction.
    generation: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), server_default=func.gen_random_uuid(), nullable=False
    )


class ImportAnchor(Base):
    """YNAB's own displayed position at the import boundary — the walk seeds.

    Written once by the YNAB importer and never edited: one row per anchored
    figure, all dated the same month B−1 (the export's last complete plan
    month). The carryover walk (domain/carryover.py) and the card walk
    (domain/cards.py) start from these instead of re-deriving pre-anchor
    history, which is what makes an imported budget open on the numbers the
    user just left.

    Deliberately NOT in change_log's ENTITY_MODELS and NOT undoable — the
    anchor is the boundary statement of the import, not a user action. It is
    budget-owned (FK below), so budget delete cascades it and snapshots carry
    it with no further registration (db/budget_scope.py). It IS in
    db/invalidation's watched set: the category snapshot cache reads it.

    `kind` says which figure a row is:
    - ``available``: a category's raw YNAB Available at B−1 (may be negative;
      the walk floors it at the boundary, same as any month end).
    - ``reserve``: a card's signed CCP Available at B−1 — the reserve's
      `opening` leg.
    - ``uncovered``: a card's debt no reserve stood behind at B−1,
      ``max(0, -balance - ccp)`` — rides under `cards.ANCHOR_OPENING`.
    Every category's ``available`` row is written, zeros included — the rows
    are how the walks know the budget is anchored at all, and a plan's B−1
    month always lists every category. ``reserve``/``uncovered`` rows are
    written only when non-zero; the walks key truncation off the budget
    having an anchor, not off per-row presence.
    """

    __tablename__ = "import_anchors"
    __table_args__ = (
        CheckConstraint(
            "(category_id IS NULL) != (account_id IS NULL)",
            name="ck_import_anchor_one_target",
        ),
        # One budget, one anchor month — the invariant `_assemble` refuses to
        # guess at, stated where the database can hold it instead of where a
        # test can only notice afterwards. Reject two rows of one budget whose
        # months differ; any number of rows AT one month is the normal write.
        # `<>` under gist needs btree_gist, created by the migration.
        ExcludeConstraint(
            ("budget_id", "="),
            ("month", "<>"),
            name="ex_import_anchor_one_month_per_budget",
            using="gist",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: B−1, first of month; identical on every row of one budget — enforced by
    #: `ex_import_anchor_one_month_per_budget` above, not merely by the single
    #: writer. `_assemble` still raises on a mixed set: the constraint is what
    #: makes that branch unreachable rather than what makes it unnecessary.
    month: Mapped[date] = mapped_column(Date, nullable=False)
    #: 'available' | 'reserve' | 'uncovered' — see the class docstring.
    kind: Mapped[str] = mapped_column(String(20), nullable=False)
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="CASCADE"), index=True
    )
    account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="CASCADE"), index=True
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class ImportPlanMonth(Base):
    """One Plan.csv row of a YNAB import, exactly as YNAB displayed it.

    Written once by the importer, never edited, never read by any walk. It is
    what the Budget page shows for a month before the import month — YNAB's
    own Assigned, Activity and Available, read-only — so looking back never
    re-derives the history the anchor exists to retire. That makes it
    deliberate duplication of the pre-import rows in `budget_assignments`:
    those feed IGAB's arithmetic, these are the record of what YNAB said, and
    they are allowed to differ wherever the export did.

    Kept by name as well as by id: a plan row whose category never reached
    the import, or was deleted since, still shows under the names YNAB gave
    it (`category_id` is SET NULL, not CASCADE). `position` is YNAB's own
    display order within the month. Budget-owned like `ImportAnchor`, so
    delete cascades it and snapshots carry it.
    """

    __tablename__ = "import_plan_months"
    __table_args__ = (Index("ix_import_plan_months_budget_month", "budget_id", "month"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    month: Mapped[date] = mapped_column(Date, nullable=False)
    position: Mapped[int] = mapped_column(Integer, nullable=False)
    category_group: Mapped[str] = mapped_column(String(255), nullable=False)
    category: Mapped[str] = mapped_column(String(255), nullable=False)
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL")
    )
    #: YNAB's inflow group — income, which holds no money. Kept like every
    #: other row, and left out of the months the Budget page shows. Decided at
    #: import, where YNAB's names are known (`importer.map_ynab_names`).
    income: Mapped[bool] = mapped_column(Boolean, nullable=False)
    assigned: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    #: None where the export's cell was blank or unreadable — advisory figures
    #: are dropped rather than invented (`YNABPlanRow`).
    activity: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    available: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))


# ─── Scheduled Transactions ───────────────────────────────────────────────────


class ScheduledTransaction(Base):
    __tablename__ = "scheduled_transactions"
    __table_args__ = (
        # Same shape as transactions' import identity: an importer that runs
        # twice over one file must find its earlier schedules, not add twins.
        Index(
            "uq_scheduled_transactions_budget_import_id",
            "budget_id",
            "import_id",
            unique=True,
            postgresql_where=text("import_id IS NOT NULL AND NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    payee_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("payees.id", ondelete="SET NULL"), index=True
    )
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("categories.id", ondelete="SET NULL"), index=True
    )
    memo: Mapped[str | None] = mapped_column(Text)
    frequency: Mapped[str] = mapped_column(String(20), nullable=False)
    start_date: Mapped[date] = mapped_column(Date, nullable=False)
    end_date: Mapped[date | None] = mapped_column(Date)
    second_day_of_month: Mapped[int | None] = mapped_column(Integer)
    days_before_reminder: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    transfer_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="SET NULL"), index=True
    )
    last_created_date: Mapped[date | None] = mapped_column(Date)
    next_occurrence_date: Mapped[date] = mapped_column(Date, nullable=False)
    #: Set only by an importer (a future-dated YNAB row becomes a schedule);
    #: the identity rule is domain/import_identity.py's, shared with rows.
    import_id: Mapped[str | None] = mapped_column(String(255))
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


# ─── Reconciliation Snapshots ─────────────────────────────────────────────────


class ReconciliationSnapshot(Base):
    __tablename__ = "reconciliation_snapshots"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    reconciled_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    statement_balance: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    cleared_balance: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    adjustment_amount: Mapped[Decimal] = mapped_column(Numeric(19, 4), default=0)
    adjustment_transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transactions.id", ondelete="SET NULL"), index=True
    )
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── Budget Filters ───────────────────────────────────────────────────────────
#
# A saved subset of categories to narrow the budget grid to. Called "views"
# until it became clear that is all it does: it cannot regroup, reorder or hide.
# The name is now reserved for the feature that does.


class BudgetFilter(Base):
    __tablename__ = "budget_filters"
    __table_args__ = (
        # Unique among LIVE filters only — same soft-delete name-burn as
        # budget_views, fixed the same way.
        Index(
            "uq_budget_filter_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship(back_populates="filters")
    category_selections: Mapped[list["BudgetFilterCategory"]] = relationship(
        back_populates="filter_", cascade="all, delete-orphan"
    )
    #: The dynamic axis: any category carrying one of these tags is in the
    #: filter, now and as tags change — a filter named "Essentials" follows
    #: the tag rather than a list frozen the day it was saved.
    tag_selections: Mapped[list["BudgetFilterTag"]] = relationship(
        back_populates="filter_", cascade="all, delete-orphan"
    )


class BudgetFilterTag(Base):
    __tablename__ = "budget_filter_tags"
    __table_args__ = (UniqueConstraint("filter_id", "tag_id", name="uq_filter_tag"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    filter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budget_filters.id", ondelete="CASCADE"), nullable=False
    )
    tag_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("tags.id", ondelete="CASCADE"), nullable=False, index=True
    )

    filter_: Mapped["BudgetFilter"] = relationship(back_populates="tag_selections")


class BudgetFilterCategory(Base):
    __tablename__ = "budget_filter_categories"
    __table_args__ = (UniqueConstraint("filter_id", "category_id", name="uq_filter_category"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    filter_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budget_filters.id", ondelete="CASCADE"), nullable=False
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("categories.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )

    filter_: Mapped["BudgetFilter"] = relationship(back_populates="category_selections")
    category: Mapped["Category"] = relationship()


# ─── Budget Views ─────────────────────────────────────────────────────────────
#
# A different way to look at the same categories. Unlike a BudgetFilter, which
# narrows the set, a view REGROUPS it: the same categories arranged under groups
# the user invents, so "Emergency Fund / Savings / True Expenses / Monthly Bills"
# can also be read as "Need / Want / Save" without cloning the budget.
#
# The default arrangement stays in category_groups. A view never edits it.


# ─── Guide (education & planning) ─────────────────────────────────────────────


class GuideBinding(Base):
    """What the user says counts as a given roadmap concept.

    The Guide asks questions the budget can usually answer for itself — how
    much emergency fund is there, is any debt above 10%. Detection guesses,
    and this table records the user overruling or extending that guess. Rows
    are per budget rather than per user: a shared household budget has one
    emergency fund, and a partner should not see a different roadmap.

    `mode` says how a row participates, in resolution order:

    ``manual``     these specific entities are what counts; detection stops.
    ``external``   money that exists but is not in IGAB — another bank, a
                   workplace 401(k). Additive to any manual rows, because half
                   here and half elsewhere is the ordinary case. `amount` is
                   optional: "I have this covered" is a complete answer, and
                   demanding a figure invites an invented one.
    ``dismissed``  do not track this concept at all. Distinct from external —
                   "stop asking" is not "I have done it".
    ``answer``     a yes/no fact nothing in the budget can supply, such as
                   whether an employer matches contributions.
    ``auto``       reserved; automatic detection stores nothing, so a concept
                   with no rows is automatic by definition.

    Self-reported amounts never leave the Guide. They must not reach net
    worth, the savings-rate report, or any other total — IGAB's ledger is
    derived from transactions, and an unverified number that can move a
    reported balance is how the reports stop being trustworthy.
    """

    __tablename__ = "guide_bindings"
    __table_args__ = (
        UniqueConstraint(
            "budget_id",
            "concept_key",
            "entity_type",
            "entity_id",
            name="uq_guide_binding_concept_entity",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: Concept slug from igab.guide.concepts — e.g. 'emergency_fund'.
    concept_key: Mapped[str] = mapped_column(String(40), nullable=False)
    #: 'manual' | 'external' | 'dismissed' | 'answer'
    mode: Mapped[str] = mapped_column(String(20), nullable=False)
    #: 'category' | 'account' | 'liability'. Null for external/dismissed/answer.
    entity_type: Mapped[str | None] = mapped_column(String(20))
    #: Deliberately not a foreign key: it points at three different tables
    #: depending on entity_type. Deleted entities are filtered on read rather
    #: than cascaded, so unbinding is never a side effect of tidying up.
    entity_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    #: For mode='answer' only.
    answer: Mapped[bool | None] = mapped_column(Boolean)
    #: For mode='external' only. Self-reported; see the class docstring.
    amount: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: When the user told us. IGAB cannot refresh a self-reported figure the
    #: way it refreshes a balance, so the age of the claim is part of it.
    as_of: Mapped[_PyDate | None] = mapped_column(Date)
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class GuideState(Base):
    """Per-budget Guide state that is not a binding: step progress and prefs.

    A key-value table with a JSONB payload, following ChangeLog.before/after
    and AIJob.payload for flexible shapes. Kept separate from AppSetting, which
    is global, admin-write-gated and allowlisted — none of which suits per
    budget user preference.

    Keys in use:
      ``prefs``               {"personalization": bool, "checkup": bool}
      ``step:<stage_id>``     {"state": "done" | "skipped"}
      ``due:<account_id>:<YYYY-MM-DD>[:past]``
                              {"dismissed_on": "YYYY-MM-DD"} — a dismissed
                              card-bill reminder; pruned 60 days after its
                              due date (services/card_due_dismissals.py)
    """

    __tablename__ = "guide_state"
    __table_args__ = (UniqueConstraint("budget_id", "key", name="uq_guide_state_budget_key"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    key: Mapped[str] = mapped_column(String(60), nullable=False)
    value: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class CategoryPlan(Base):
    """A paycheck-by-paycheck category plan — the Guide's planning scratchpad.

    One row per named plan; a budget may keep several to try scenarios side by
    side. The whole plan lives in ``payload`` as one JSONB document (shape
    validated by ``api.v1.schemas.category_plan.PlanPayload``): header facts
    (monthly take-home, cadence, count override) plus paychecks, each holding
    its rows. Amounts are integer cents — JSONB cannot carry Decimal, and ints
    round-trip exactly.

    A document, not normalized tables, because it is edited and autosaved as a
    whole and nothing joins against its rows; the apply-targets action reads
    the whole plan anyway. Storage is draft-permissive on purpose (empty row
    names, missing amounts): autosave persists half-typed rows, and strictness
    lives at apply time. Kept out of ``guide_state`` only because named-plan
    CRUD wants ``name`` and timestamps as real columns.
    """

    __tablename__ = "category_plans"
    __table_args__ = (UniqueConstraint("budget_id", "name", name="uq_category_plan_budget_name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(120), nullable=False)
    payload: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


#: A wishlist item's own tags, never shared with the register's tags: a
#: wishlist tag says what a want is for ("Kitchen", "Camping"), and a category
#: tag says what money is. One table each, so neither vocabulary leaks into
#: the other's pickers.
wishlist_item_tags = Table(
    "wishlist_item_tags",
    Base.metadata,
    Column(
        "wish_id",
        UUID(as_uuid=True),
        ForeignKey("wishlist_items.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "tag_id",
        UUID(as_uuid=True),
        ForeignKey("wishlist_tags.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    # The composite PK only covers the leading wish_id.
    Index("ix_wishlist_item_tags_tag_id", "tag_id"),
)

#: When each person last opened an item: the menu dot compares it with the
#: reading that reached the item's mark (`guide.wishlist.dot_visible_to`).
#: Per person, not per item: a household item is everyone's, so Jane opening
#: it must not clear Sam's dot. Only someone the item is for gets a row
#: (`WishlistService.noticed`). A read receipt, so the change log never
#: records it and snapshots leave it behind (`SNAPSHOT_OMITTED`).
wishlist_mark_seen = Table(
    "wishlist_mark_seen",
    Base.metadata,
    Column(
        "wish_id",
        UUID(as_uuid=True),
        ForeignKey("wishlist_items.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    # No foreign key to `users`, like `ai_messages.user_id`: an account is
    # outside the budget graph (`budget_scope.SOFT_REFERENCES`).
    Column("user_id", UUID(as_uuid=True), primary_key=True),
    Column("seen_at", DateTime(timezone=True), nullable=False),
)


class WishlistTag(Base):
    """A label on wishlist items — what a want is for.

    The wishlist's own vocabulary (see `wishlist_item_tags`). Soft-deleted so
    ⌘Z can bring one back with the items it was on; the name is unique among
    LIVE tags only, case-insensitively, so a deleted tag never burns its name.
    """

    __tablename__ = "wishlist_tags"
    __table_args__ = (
        Index(
            "uq_wishlist_tag_budget_name_live",
            "budget_id",
            text("lower(name)"),
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(WISH_TAG_MAX), nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class WishlistItem(Base):
    """Something wanted, waited on before it is bought.

    The wishlist exists to curb impulse spending, and it is not part of the
    budget. An item may NAME the envelope it would come out of
    (`category_id`), read-only, so the list can say whether it is fundable —
    it never creates an envelope, writes a goal or moves money. Envelopes an
    older wishlist made for its wishes are ordinary envelopes now.

    Its life is `status`: wanted, then bought or let go, each ending stamped
    with the person's own date (`bought_on`, `let_go_on`). Put back returns a
    let-go item to wanted as if just added: `added_on` moves to that day and
    a fresh cool-off starts.
    """

    __tablename__ = "wishlist_items"
    __table_args__ = (
        # One priority per owner — the household (owner NULL) counting as an
        # owner of its own — among items still wanted. Setting a new one
        # replaces the old (`WishlistService.set_priority`), and this is what
        # makes "the" priority a fact rather than a habit of the client.
        Index(
            "uq_wishlist_priority_per_owner",
            "budget_id",
            text("coalesce(owner_user_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
            unique=True,
            postgresql_where=text("is_priority AND status = 'wanted' AND NOT is_deleted"),
        ),
        CheckConstraint("quantity >= 1", name="ck_wishlist_quantity_positive"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: The item, in the person's words.
    name: Mapped[str] = mapped_column(String(WISH_NAME_MAX), nullable=False)
    #: Where it would be bought from.
    vendor: Mapped[str | None] = mapped_column(String(WISH_VENDOR_MAX))
    #: Whose it is; None is the household's. Set to whoever adds it unless
    #: they choose otherwise, and handed back to the household when that
    #: person's account goes.
    owner_user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("users.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    url: Mapped[str | None] = mapped_column(Text)
    #: Markdown.
    notes: Mapped[str | None] = mapped_column(Text)
    #: Why this is being waited on rather than bought, in the person's own
    #: words. Apart from `notes` on purpose: notes describe the thing, this is
    #: the reason for the pause — what a cooling-off is for — and it is what
    #: they are shown, and what the assistant reads back, when the urge
    #: returns.
    wait_reason: Mapped[str | None] = mapped_column(Text)
    #: What one costs, as the person entered it. What they all cost is
    #: `guide.wishlist.line_total`, never multiplied anywhere else.
    price: Mapped[Decimal] = mapped_column(Numeric(19, 4), default=0, nullable=False)
    #: How many are wanted; on a bought row, how many that purchase took.
    quantity: Mapped[int] = mapped_column(Integer, default=1, server_default="1", nullable=False)
    #: On a bought row split off by a partial purchase, the wanted item it
    #: came off (`WishlistService.bought`).
    bought_from_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("wishlist_items.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    #: The register transaction this purchase was, when the person linked
    #: one. It only points: the transaction is never written, and when it
    #: goes the purchase stays, unlinked.
    transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transactions.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    #: The envelope it would come out of — read-only, never written to. SET
    #: NULL when the category goes; a soft-deleted one reads as no envelope.
    category_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("categories.id", ondelete="SET NULL"),
        nullable=True,
        index=True,
    )
    #: This owner's one priority (see the index above).
    is_priority: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: 'wanted' | 'bought' | 'let_go' (`guide.wishlist.STATUSES`).
    status: Mapped[str] = mapped_column(String(20), default="wanted", nullable=False)
    #: Soft delete, so the change log's undo can flip an item back exactly as
    #: it was. Every wishlist query filters it.
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    cooling_until: Mapped[date | None] = mapped_column(Date)
    #: The cool-off's length in days, set whenever the cool-off is
    #: (`guide.wishlist.cooling_length`). Put back restarts a cool-off of
    #: this length from the day it comes back, so the length is the item's
    #: own, never re-read from a date the person may have edited. None with
    #: no cool-off.
    cooling_days: Mapped[int | None] = mapped_column(Integer)
    #: The person's own date the item was added, from the browser's
    #: `client_today` — what a cooling-off in days counts from. Not derivable
    #: from `created_at`, an instant whose date is tomorrow every evening west
    #: of UTC. Nullable only for rows that predate it (a restored old
    #: snapshot); read it through `guide.wishlist.added_on`, never directly.
    added_on: Mapped[date | None] = mapped_column(Date)
    #: The person's own date it was bought.
    bought_on: Mapped[date | None] = mapped_column(Date)
    #: What was actually paid, when they said; None is "not said", not zero.
    paid: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: The person's own date it was let go.
    let_go_on: Mapped[date | None] = mapped_column(Date)
    let_go_reason: Mapped[str | None] = mapped_column(Text)
    #: Where its picture is kept, under the attachments directory.
    picture_path: Mapped[str | None] = mapped_column(Text)
    #: How often its link's price is read: 'off' | 'daily' | 'weekly' | 'monthly'.
    check_cadence: Mapped[str] = mapped_column(String(10), default="off", nullable=False)
    next_check_on: Mapped[date | None] = mapped_column(Date)
    #: The price that would make it worth a look: 'none' | 'drop_pct' |
    #: 'at_or_under' (`guide.wishlist.mark_reached`).
    mark_kind: Mapped[str] = mapped_column(String(20), default="none", nullable=False)
    mark_value: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: The price when a percentage mark was set — what "down N%" is down from.
    mark_from: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: Why the last scheduled reading failed, if it did.
    last_check_error: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class BudgetView(Base):
    __tablename__ = "budget_views"
    __table_args__ = (
        # Unique among LIVE views only: deletes are soft, and a full constraint
        # burned every deleted view's name forever — "already exists" against a
        # list showing nothing.
        Index(
            "uq_budget_view_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    #: Leave categories this view has not placed out of it entirely, instead of
    #: collecting them under "Unassigned". Off by default: a category added
    #: after the view was built should surface rather than disappear, and the
    #: user opts into the tidier behaviour once they know the view is complete.
    hide_unassigned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    groups: Mapped[list["BudgetViewGroup"]] = relationship(
        back_populates="view",
        cascade="all, delete-orphan",
        order_by="BudgetViewGroup.sort_order",
    )
    placements: Mapped[list["BudgetViewPlacement"]] = relationship(
        back_populates="view", cascade="all, delete-orphan"
    )


class BudgetViewGroup(Base):
    """A group that exists only inside one view."""

    __tablename__ = "budget_view_groups"
    __table_args__ = (UniqueConstraint("view_id", "name", name="uq_budget_view_group_name"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    view_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("budget_views.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)

    view: Mapped["BudgetView"] = relationship(back_populates="groups")
    placements: Mapped[list["BudgetViewPlacement"]] = relationship(back_populates="group")


class BudgetViewPlacement(Base):
    """Where one category sits in one view.

    A category with no placement is not an error: it falls into an "Unassigned"
    bucket the client renders last. That is deliberate — a category added after
    a view was built must never silently vanish from it.

    `is_hidden` covers the explicit ask to leave categories out of a view's
    arithmetic without deleting anything.
    """

    __tablename__ = "budget_view_placements"
    __table_args__ = (UniqueConstraint("view_id", "category_id", name="uq_budget_view_placement"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    view_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("budget_views.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    category_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("categories.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    #: NULL means placed in the view but not in any of its groups — it shows
    #: under "Unassigned" alongside categories with no placement at all.
    group_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budget_view_groups.id", ondelete="SET NULL"), index=True
    )
    sort_order: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    is_hidden: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)

    view: Mapped["BudgetView"] = relationship(back_populates="placements")
    group: Mapped["BudgetViewGroup | None"] = relationship(back_populates="placements")
    category: Mapped["Category"] = relationship()


# ─── Credit Scores ───────────────────────────────────────────────────────────


class CreditScore(Base):
    """A credit score the person typed in, on a date, optionally from a
    named bureau. Nothing here is fetched: there is no API worth integrating
    for a household, and a number you looked up yourself is the honest one.
    Read by the Guide's credit-score tool as a line over time."""

    __tablename__ = "credit_scores"
    __table_args__ = (
        UniqueConstraint("budget_id", "recorded_on", "bureau", name="uq_credit_score_day_bureau"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    recorded_on: Mapped[date] = mapped_column(Date, nullable=False)
    score: Mapped[int] = mapped_column(Integer, nullable=False)
    #: 'equifax' | 'experian' | 'transunion' | a free label, or null.
    bureau: Mapped[str | None] = mapped_column(String(40))
    #: Where the number came from (a card issuer's dashboard, a bureau report).
    source: Mapped[str | None] = mapped_column(String(100))
    note: Mapped[str | None] = mapped_column(Text)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── Card endings ────────────────────────────────────────────────────────────


class AccountCardEnding(Base):
    """The last four digits of a card that pays from an account.

    A list, not a column on the account: one card account routinely has
    several numbers — a second cardholder's card, a replacement after fraud,
    and the device number Apple Pay and Google Pay print on receipts, whose
    last four differ from the plastic's. A receipt scan reads the ending off
    the receipt and asks which account owns it (`card_ending_owner`).

    Unique per budget: an ending that pointed at two accounts would answer
    that question with a guess, so the second one is refused instead.
    Not a secret — the account's own `account_number_last4` is kept in the
    clear for the same reason — and never more than four digits.
    """

    __tablename__ = "account_card_endings"
    __table_args__ = (UniqueConstraint("budget_id", "last4", name="uq_card_ending_budget_last4"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    account_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("accounts.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    last4: Mapped[str] = mapped_column(String(4), nullable=False)
    #: Whose card, or which wallet: "Jane's card", "Apple Pay". Optional.
    label: Mapped[str | None] = mapped_column(String(60))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


# ─── App Settings ────────────────────────────────────────────────────────────


class AppSetting(Base):
    __tablename__ = "app_settings"

    key: Mapped[str] = mapped_column(String(100), primary_key=True)
    value: Mapped[str | None] = mapped_column(Text)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


# ─── SimpleFIN Connections ────────────────────────────────────────────────────


class SimpleFINConnection(Base):
    """A bank connection: the encrypted SimpleFIN access URL for one budget.

    It belongs to the BUDGET. It used to belong to whoever pasted the setup
    token, and every guard asked "is this yours?" — so a second member of the
    budget saw linked accounts whose Sync button answered "Connection not
    found". Access is budget membership now, like every other budget-owned
    row (`dependencies.require_connection_access`).

    `budget_id` is declared before `user_id` so the budget stays the first
    NOT NULL foreign key, which is how `db/budget_scope` attributes a row.
    """

    __tablename__ = "simplefin_connections"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    #: Who connected it — the creator of record, and nothing more. It decides
    #: who (besides a budget owner) may remove the connection or list the
    #: bank's other accounts; it does not decide who may sync. Null once that
    #: account is gone: the budget keeps its bank link.
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL"), index=True
    )
    access_url_encrypted: Mapped[str] = mapped_column(Text, nullable=False)
    last_sync_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    requests_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_request_date: Mapped[date | None] = mapped_column(Date)
    sync_enabled: Mapped[bool] = mapped_column(Boolean, default=True, nullable=False)
    # The hours of the day (UTC, 0-23) this connection syncs itself. One
    # stored rule, not two: "every 4 hours" and "at 07:00 and 19:00" are both
    # just lists, so the scheduler has a single question to ask and there is
    # no second field that can come to disagree with this one. Empty = never.
    # Hour granularity is the honest limit — the job that reads this runs
    # hourly. Replaced daily_sync_time (one time a day) and
    # sync_interval_hours, which nothing ever read.
    sync_hours: Mapped[list[int]] = mapped_column(
        JSONB, default=list, server_default="[]", nullable=False
    )
    global_requests_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    account_requests_today: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    last_sync_error: Mapped[str | None] = mapped_column(Text)
    last_sync_error_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    user: Mapped["User | None"] = relationship()


# ─── Import Account Mappings ──────────────────────────────────────────────────


class ImportAccountMapping(Base):
    """What a person decided about an account name the last time they imported.

    Per user, and deliberately not derived from the accounts an import created:
    a skipped account leaves no row, and budget delete would take the memory
    with it. Never authoritative — it pre-fills a form the person still sees.
    The full argument is in migration c4e7b2a91d63.
    """

    __tablename__ = "import_account_mappings"
    __table_args__ = (
        UniqueConstraint("user_id", "account_key", name="uq_import_mapping_user_account"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    #: No index of its own — uq_import_mapping_user_account leads with it.
    user_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="CASCADE"), nullable=False
    )
    #: `domain.import_mapping.account_key(name)`, NOT the matcher's
    #: normalization — that one strips punctuation and would fold "Vehicle-A"
    #: and "Vehicle A", which are two accounts, into one memory.
    account_key: Mapped[str] = mapped_column(String(255), nullable=False)
    #: Casing as last seen, so nothing downstream has to title-case a name.
    account_name: Mapped[str] = mapped_column(String(255), nullable=False)
    #: Names match YNABAccountTypeChoice's fields: one vocabulary, wire to disk.
    account_type: Mapped[str] = mapped_column(String(30), nullable=False)
    on_budget: Mapped[bool] = mapped_column(Boolean, nullable=False)
    skip: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    close: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: Null for a mapping remembered before the step asked; the preview then
    #: guesses from the name.
    counts_as_savings: Mapped[bool | None] = mapped_column(Boolean)
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


# ─── Import Batches ───────────────────────────────────────────────────────────


class ImportBatch(Base):
    __tablename__ = "import_batches"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    source: Mapped[str] = mapped_column(String(20), nullable=False)
    source_file_name: Mapped[str | None] = mapped_column(String(255))
    transactions_imported: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    transactions_skipped: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    started_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    completed_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    error_message: Mapped[str | None] = mapped_column(Text)


# ─── Transaction Matches ──────────────────────────────────────────────────────


class TransactionMatch(Base):
    __tablename__ = "transaction_matches"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    synced_transaction_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transactions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    manual_transaction_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transactions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    confidence_score: Mapped[Decimal] = mapped_column(Numeric(3, 2), nullable=False)
    status: Mapped[str] = mapped_column(String(20), default="pending", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    synced_transaction: Mapped["Transaction"] = relationship(foreign_keys=[synced_transaction_id])
    manual_transaction: Mapped["Transaction"] = relationship(foreign_keys=[manual_transaction_id])


# ─── Transaction Attachments ─────────────────────────────────────────────────


class TransactionAttachment(Base):
    __tablename__ = "transaction_attachments"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    transaction_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transactions.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    filename: Mapped[str] = mapped_column(String(255), nullable=False)
    original_filename: Mapped[str] = mapped_column(String(255), nullable=False)
    content_type: Mapped[str] = mapped_column(String(100), nullable=False)
    file_size: Mapped[int] = mapped_column(Integer, nullable=False)
    width: Mapped[int | None] = mapped_column(Integer)
    height: Mapped[int | None] = mapped_column(Integer)
    # Path relative to ATTACHMENTS_DIR, recorded at upload time. The on-disk
    # location encodes the transaction date, so it must not be re-derived from
    # txn.date on read — the date may have been edited after upload.
    storage_path: Mapped[str | None] = mapped_column(String(500))
    # sha256 of the bytes as UPLOADED, not as stored — the stored copy is a
    # re-encoded WebP, so hashing it would never match a resubmission of the
    # original file. Detects the same receipt being submitted twice, which on a
    # budgeting app is a double-count, not just clutter. Nullable: rows created
    # before this column existed have no hash and simply never match.
    content_hash: Mapped[str | None] = mapped_column(String(64), index=True)
    # Soft delete so Cmd+Z can bring a receipt back; the bytes stay on disk
    # until attachment_sweep purges rows past deleted_at's grace period.
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    deleted_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    transaction: Mapped["Transaction"] = relationship(
        back_populates="attachments", foreign_keys=[transaction_id]
    )


# ─── AI Jobs ─────────────────────────────────────────────────────────────────


class AIJob(Base):
    """Persistent queue + permanent audit log for AI-assisted entry.

    Review semantics live on the created transaction (approved=False), not on
    job status: 'done' means the job produced its output. A receipt job that
    exhausts retries still creates a $0 stub transaction with the image
    attached, then lands in 'error' with transaction_id set.
    """

    __tablename__ = "ai_jobs"
    __table_args__ = (
        Index("ix_ai_jobs_budget_status", "budget_id", "status"),
        # Worker pickup scans only claimable rows
        Index(
            "ix_ai_jobs_queue",
            "available_at",
            postgresql_where=text("status = 'queued'"),
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    kind: Mapped[str] = mapped_column(String(20), nullable=False)  # 'receipt' | 'nl_parse'
    status: Mapped[str] = mapped_column(
        String(20), default="queued", nullable=False
    )  # 'queued' | 'processing' | 'done' | 'error'
    # Inputs: {account_id, original_filename, content_type, staged_paths,
    # text, client_today}. staged_paths (one per photo, in order) are
    # relative to ATTACHMENTS_DIR so queued jobs survive restarts and volume
    # remounts. original_filename and content_type describe the first photo;
    # a PDF is only ever a scan's one view, so content_type says whether the
    # scan is a PDF.
    payload: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    # Validated extraction output incl. line_items + suggested_split
    result: Mapped[dict | None] = mapped_column(JSONB)
    error: Mapped[str | None] = mapped_column(Text)
    # Which model processed this job (for audit and reprocessing decisions)
    model: Mapped[str | None] = mapped_column(String(100))
    attempts: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    max_attempts: Mapped[int] = mapped_column(Integer, default=3, nullable=False)
    # Retry backoff gate: the worker only claims jobs whose available_at has passed
    available_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    started_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    finished_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    transaction_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("transactions.id", ondelete="SET NULL"), index=True
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    #: Whether the transaction this job created is still waiting for the user.
    #: The rule is `AI_NEEDS_REVIEW` (repositories/txn_filters.py) — the SAME
    #: expression the nav badge's count reads, so the badge's number and the
    #: page's "Needs your approval" list cannot describe two different sets.
    #:
    #: Not a column: it is a fact about a row in another table, and that row
    #: changes (approved, deleted, posted) without this job changing at all.
    #: The client cannot compute it either — `AIJobResponse` carries a
    #: transaction id and nothing else about the transaction.
    #:
    #: Populated only by queries that ask, via `AIJobRepository.with_review`.
    #: Left alone it reads `None`, which `AIJobResponse` rejects — a path that
    #: forgets fails loudly instead of quietly reporting waiting work as done.
    needs_review: Mapped[bool] = query_expression()

    #: Which account the transaction this job created is in RIGHT NOW.
    #:
    #: Not `payload["account_id"]`, which is only the account the scan was
    #: submitted against: a row moved after the fact would leave the review
    #: list naming the account it came from, and naming the wrong account is
    #: the failure this field exists to prevent.
    #:
    #: Not a column, and not computable by the client, for the same reasons
    #: `needs_review` is not. Populated by the same loader, so a query that
    #: has one has both.
    transaction_account_id: Mapped[uuid.UUID | None] = query_expression()

    #: Which category the transaction this job created is filed in RIGHT NOW.
    #: None when it is uncategorized, a split parent, or there is no row.
    #:
    #: Not `result["draft"]["category"]`, which is the model's pick. That is a
    #: label, not an id, and it is the model's record, which a later
    #: correction must never overwrite. The review list shows both, so a pick
    #: the user changed still reads as a change.
    #:
    #: Not a column, and not computable by the client, for the same reasons
    #: `transaction_account_id` is not. Populated by the same loader.
    transaction_category_id: Mapped[uuid.UUID | None] = query_expression()

    #: Whether that transaction is a split parent: its own category is NULL
    #: by construction, and the server refuses a category on it, so the row
    #: reads "Split" rather than "Uncategorized" and offers no picker. False
    #: when there is no transaction. Populated by the same loader.
    transaction_is_split: Mapped[bool] = query_expression()

    #: The date of that transaction as it is now. None when there is no row.
    #: The category picker on the review list shows each envelope's Available
    #: for the month the row is dated in, and the draft's date is only what
    #: the model read. Populated by the same loader.
    transaction_date: Mapped[_PyDate | None] = query_expression()

    #: Which account owns the card that paid, read off the receipt
    #: (`result.draft.card_last4`) and looked up in `account_card_endings`.
    #: None when the receipt showed no card, or its ending is not on file.
    #:
    #: Not a column: an ending added or removed after the scan changes the
    #: answer, and the review list must show the answer as of now — that is
    #: what "Remember this card?" and "paid with another account's card"
    #: are drawn from. Populated by the same loader as `needs_review`.
    card_ending_account_id: Mapped[uuid.UUID | None] = query_expression()

    #: The receipt's photos stored on its row (`ai_job_views`), in order:
    #: one list, every photo a view of the same receipt. Empty until the
    #: receipt is placed — before that its photos are staged files
    #: (`payload.staged_paths`) — and for a description.
    #:
    #: Not a column: the rows are another table's. Populated by the same
    #: loader as `needs_review`; unloaded it reads None, which
    #: `AIJobResponse` rejects.
    attachment_ids: Mapped[list[uuid.UUID]] = query_expression()

    transaction: Mapped["Transaction | None"] = relationship(foreign_keys=[transaction_id])


class AIJobView(Base):
    """One photo of a scanned receipt. Several photos of one receipt are
    views read against each other (`domain.receipt_crosscheck`), never
    separate receipts."""

    __tablename__ = "ai_job_views"

    job_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_jobs.id", ondelete="CASCADE"), primary_key=True
    )
    attachment_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("transaction_attachments.id", ondelete="CASCADE"),
        primary_key=True,
        index=True,
    )
    position: Mapped[int] = mapped_column(Integer, nullable=False)


# ─── Tags ────────────────────────────────────────────────────────────────────


category_tags = Table(
    "category_tags",
    Base.metadata,
    Column(
        "category_id",
        UUID(as_uuid=True),
        ForeignKey("categories.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "tag_id",
        UUID(as_uuid=True),
        ForeignKey("tags.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    # The composite PK only covers the leading category_id
    Index("ix_category_tags_tag_id", "tag_id"),
)

payee_tags = Table(
    "payee_tags",
    Base.metadata,
    Column(
        "payee_id",
        UUID(as_uuid=True),
        ForeignKey("payees.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Column(
        "tag_id",
        UUID(as_uuid=True),
        ForeignKey("tags.id", ondelete="CASCADE"),
        primary_key=True,
    ),
    Index("ix_payee_tags_tag_id", "tag_id"),
)


class Tag(Base):
    __tablename__ = "tags"
    __table_args__ = (
        # Unique among LIVE rows only: deletes are soft, so a full constraint
        # burned a deleted row's name forever — "already exists" against a
        # list showing nothing. Same rule as budget_views/budget_filters.
        Index(
            "uq_tag_budget_name_live",
            "budget_id",
            "name",
            unique=True,
            postgresql_where=text("NOT is_deleted"),
        ),
        UniqueConstraint("budget_id", "system_key", name="uq_tag_budget_system_key"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(50), nullable=False)
    system_key: Mapped[str | None] = mapped_column(String(30), nullable=True)
    color_slot: Mapped[str | None] = mapped_column(String(20), nullable=True)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship()
    categories: Mapped[list["Category"]] = relationship(
        secondary=category_tags, back_populates="tags"
    )
    payees: Mapped[list["Payee"]] = relationship(secondary=payee_tags, back_populates="tags")


# ─── Liabilities ─────────────────────────────────────────────────────────────


class Asset(Base):
    """A thing the household owns whose worth is STATED and dated, never
    derived from a ledger — a home, a vehicle, anything appraised rather
    than transacted.

    Deliberately NOT an account. An account's balance is the sum of its
    transactions ("it appraised higher" is not a transaction), and "balance
    == sum of rows" is assumed at BALANCE_ROW's eight query sites plus two
    more that roll their own — a balance-mode toggle on Account would have
    had to fork all of them, and the two inline ones would have failed
    silently, reporting a valued account as $0. This is the symmetric twin
    of the unmanaged `Liability` instead: `manual_value` beside a dated
    snapshot series, joined to net worth through the same step function.

    `manual_value` and `value_as_of` travel together, always — the pair is
    denormalised from the newest snapshot and only ever written through
    `AssetRepository`'s newest-wins path. `Liability.manual_balance` carries
    no date, and the cost is visible there: net worth's current month uses
    it however old it is, so the freshest point on the chart is the one with
    no provenance. A self-reported number that can move net worth UP carries
    its date everywhere, or the reports stop being trustworthy.
    """

    __tablename__ = "assets"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # 'property' | 'vehicle' | 'other'. Nullable like Liability.liability_type.
    asset_type: Mapped[str | None] = mapped_column(String(30))
    # Denormalised from the newest snapshot; NULL until the first value point
    # is recorded. Before its first point an asset contributes NOTHING to net
    # worth — unless it is a tracked house with a purchase date, whose
    # estimate history counts from `acquired_on` (`tracking_start.stated_values`).
    manual_value: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    value_as_of: Mapped[_PyDate | None] = mapped_column(Date)
    # When the household bought it. Estimate history from before this day is
    # about someone else's house; nothing before it counts. A tracked house's
    # check fills it from the last sale when empty, and never overwrites it.
    acquired_on: Mapped[_PyDate | None] = mapped_column(Date)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: Whether its value is read online (a tracked house or car) —
    #: `property_filters.IS_VALUED_ONLINE`. Not a column: it is a fact about
    #: the profile tables and the asset's type, which change without this row
    #: changing. Populated only by `AssetRepository.with_valued_online`.
    valued_online: Mapped[bool] = query_expression()
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship()
    values: Mapped[list["AssetValueSnapshot"]] = relationship(
        back_populates="asset", passive_deletes=True, order_by="AssetValueSnapshot.date"
    )


class AssetValueSnapshot(Base):
    """Dated value point for an asset — one per day at most, the mirror of
    LiabilityBalanceSnapshot. History is the point: net worth is a time
    series, and a bare value column would either rewrite every past month
    when a new appraisal lands or need a step function anyway — which is
    this table with one row."""

    __tablename__ = "asset_value_snapshots"
    __table_args__ = (UniqueConstraint("asset_id", "date", name="uq_asset_value_date"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("assets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    date: Mapped[_PyDate] = mapped_column(Date, nullable=False)
    value: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    source: Mapped[str] = mapped_column(String(20), default="manual", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    asset: Mapped["Asset"] = relationship(back_populates="values")


class PropertyValuationSettings(Base):
    """A budget's settings for reading houses' estimated values from
    RealtyAPI (`services/property_valuations.py`): the key, how often, and
    which sites. At most one row per budget, made the first time the
    settings are saved; a budget with no row reads the defaults.

    The key is Fernet-encrypted with the bank-sync key (`services.secrets`),
    never served and never carried in a snapshot (`NOT_CARRIED_COLUMNS`).
    With no key here the installation's `REALTY_API_KEY` is used.

    The credit figures are the provider's own, read from the headers of the
    newest response — RealtyAPI bills by the request, and a check that
    errors still costs, so the balance is shown beside the cadence that
    spends it.
    """

    __tablename__ = "property_valuation_settings"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("budgets.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    api_key_encrypted: Mapped[str | None] = mapped_column(Text)
    #: `domain.dates.CHECK_CADENCES`.
    cadence: Mapped[str] = mapped_column(String(10), nullable=False, default="monthly")
    #: Provider keys (`integrations.realtyapi.providers.PROVIDERS`) to ask.
    providers: Mapped[list] = mapped_column(JSONB, nullable=False, default=list)
    #: `domain.valuations.BLEND_METHODS`: how the estimators become the
    #: figure recorded into the register.
    blend: Mapped[str] = mapped_column(String(10), nullable=False, default="median")
    credits_limit: Mapped[int | None] = mapped_column(Integer)
    credits_remaining: Mapped[int | None] = mapped_column(Integer)
    credits_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class PropertyProfile(Base):
    """Where a house is, for reading its estimated value online, and what
    the last reading found. One per asset, made when an address is first
    given.

    The provider ids are lookups cached so a routine check does not pay to
    find the house again; changing the address clears them.

    `details` is each site's latest facts, sale history and tax history,
    keyed by site (`integrations.realtyapi.parsers.PropertyDetails`): a
    site's entry is replaced when it answers and kept when it fails, and the
    merged view is shown, never summed. `provider_status` keeps each site's
    latest outcome apart, so a site the key cannot reach says so on its own
    row instead of failing the whole check.
    """

    __tablename__ = "property_profiles"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("assets.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    address: Mapped[str] = mapped_column(String(300), nullable=False)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    zpid: Mapped[str | None] = mapped_column(String(40))
    redfin_property_id: Mapped[str | None] = mapped_column(String(40))
    redfin_listing_id: Mapped[str | None] = mapped_column(String(40))
    next_check_on: Mapped[_PyDate | None] = mapped_column(Date)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    last_error_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    #: {provider: {"ok": bool, "error": str | None, "at": iso}} — each site's
    #: latest outcome.
    provider_status: Mapped[dict] = mapped_column(JSONB, nullable=False, default=dict)
    backfilled_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    details: Mapped[dict | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class VehicleValuationSettings(Base):
    """A budget's settings for reading cars' estimated values from CarAPI
    (`services/vehicle_valuations.py`): the key and how often. At most one
    row per budget; a budget with no row reads the defaults.

    The key is Fernet-encrypted like RealtyAPI's, never served and never
    carried in a snapshot (`NOT_CARRIED_COLUMNS`). With no key here the
    installation's `CAR_API_KEY` is used.

    The balance is CarAPI's own, from `X-RateLimit-Remaining` and
    `X-RateLimit-Reset` on its newest response: the free plan is a monthly
    allowance, and a check is refused before it would overspend it
    (`domain.credits`).
    """

    __tablename__ = "vehicle_valuation_settings"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("budgets.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    api_key_encrypted: Mapped[str | None] = mapped_column(Text)
    #: `domain.dates.CHECK_CADENCES`.
    cadence: Mapped[str] = mapped_column(String(10), nullable=False, default="monthly")
    credits_remaining: Mapped[int | None] = mapped_column(Integer)
    #: When CarAPI says the allowance resets.
    credits_renew_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    credits_seen_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class VehicleProfile(Base):
    """What a car is, for reading its estimated value online, and what the
    last reading found. One per asset, made when the car is first described.

    CarAPI prices a make, model and year — no trim — so those three are
    what it is asked, with the odometer when one is given. They come one of
    two ways: typed, sent as written (CarAPI matches them against its own
    list, `mercedes-benz`, `3-series`, and an unknown pair is a 404 that says
    so); or decoded from `vin` when it was saved, which also gives `fuel`
    (sent with each check) and the `decoded` facts the car's page shows. A
    VIN is decoded once; the figures never re-read it. The odometer is the
    household's figure in miles with the day it was read; CarAPI takes km,
    and the client converts.
    """

    __tablename__ = "vehicle_profiles"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("assets.id", ondelete="CASCADE"),
        nullable=False,
        unique=True,
    )
    make: Mapped[str] = mapped_column(String(60), nullable=False)
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    year: Mapped[int] = mapped_column(Integer, nullable=False)
    odometer_miles: Mapped[int | None] = mapped_column(Integer)
    odometer_on: Mapped[_PyDate | None] = mapped_column(Date)
    #: Set when the car was named by its VIN; then make, model and year are
    #: the decode's, and `fuel` and `decoded` with them.
    vin: Mapped[str | None] = mapped_column(String(17))
    fuel: Mapped[str | None] = mapped_column(String(20))
    #: `carapi.client.Decoded.details()`: engine, transmission, body …
    decoded: Mapped[dict | None] = mapped_column(JSONB)
    enabled: Mapped[bool] = mapped_column(Boolean, nullable=False, default=True)
    next_check_on: Mapped[_PyDate | None] = mapped_column(Date)
    last_checked_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    last_error: Mapped[str | None] = mapped_column(Text)
    last_error_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )


class AssetValuation(Base):
    """One estimator's figure for a house or a car on a day — the per-source series
    the value chart draws one line each from.

    Apart from `AssetValueSnapshot` on purpose: that register is one point a
    day and is what net worth reads, so five estimators writing into it
    would overwrite each other and sum into nonsense. Here every estimator
    keeps its own series; their blend (median or mean, the budget's choice)
    is what reaches the register on each check (`services/property_valuations.py`),
    and the blend of the history before the first check is what net worth
    reads from the purchase date (`Asset.acquired_on`). `kind` is 'value' or 'rent'.
    """

    __tablename__ = "asset_valuations"
    __table_args__ = (
        UniqueConstraint("asset_id", "kind", "estimator", "date", name="uq_asset_valuation_day"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    asset_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("assets.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    kind: Mapped[str] = mapped_column(String(10), nullable=False, default="value")
    estimator: Mapped[str] = mapped_column(String(30), nullable=False)
    date: Mapped[_PyDate] = mapped_column(Date, nullable=False)
    value: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class Liability(Base):
    """A first-class liability, independent of whether a full Account exists.

    linked_account_id set  ⇒ "managed": balance and payment history derive
    from that account's ledger.
    linked_account_id null ⇒ "unmanaged": balance is manual_balance; payments
    come from a linked budget category (Category.linked_liability_id) or manual
    balance snapshots.
    """

    __tablename__ = "liabilities"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False, index=True
    )
    name: Mapped[str] = mapped_column(String(100), nullable=False)
    # Authoritative only when linked_account_id IS NULL — the same rule as
    # manual_balance below. A managed liability's kind comes from its account's
    # type, which is why a companion stores none at all.
    # Unmanaged vocabulary: 'mortgage'|'auto'|'student'|'personal'|
    # 'credit_card'|'medical'|'other'
    liability_type: Mapped[str | None] = mapped_column(String(30))
    linked_account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="SET NULL"), unique=True
    )
    # The asset this debt is secured against — the house behind the mortgage,
    # the car behind the loan. NOT unique, unlike linked_account_id: one
    # account is one debt, but one house can secure a mortgage AND a HELOC,
    # and equity (value − Σ owed on the liabilities linked here) is only
    # right with that cardinality. ondelete=SET NULL never fires on a SOFT
    # delete, so AssetRepository.soft_delete nulls these itself — the same
    # duty AccountRepository.soft_delete carries for Category.linked_account_id.
    linked_asset_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("assets.id", ondelete="SET NULL"), index=True
    )
    # Authoritative only when linked_account_id IS NULL
    manual_balance: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    # Annual percent, e.g. 6.2500. Null = not known yet: a companion liability
    # created alongside its account starts with no terms, and zero is not a
    # stand-in — at zero the schedule reports never_pays_off. Both term columns
    # move together; LiabilityService.terms_complete is the single gate.
    interest_rate: Mapped[Decimal | None] = mapped_column(Numeric(7, 4))
    # Contractual payment — drives the baseline schedule. Null as above.
    #
    # For a card this is usually not a number but a RULE: "2% of the balance,
    # or $35, whichever is greater". Storing the figure a statement happened
    # to show freezes it at one balance, and every projection built on it is
    # then optimistic — the payoff date too early, the interest total too
    # small. The four columns below hold the rule; `minimum_payment` stays
    # authoritative for kind='fixed', which is what every existing row is and
    # stays. domain/minimum_payment.py evaluates it; nothing else may.
    minimum_payment: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    minimum_payment_kind: Mapped[str] = mapped_column(
        String(20), default="fixed", server_default="fixed", nullable=False
    )
    # Percent of the balance, e.g. 2.0000 for 2%.
    minimum_payment_percent: Mapped[Decimal | None] = mapped_column(Numeric(6, 4))
    # The "or $35" half. Without it a percentage rule asymptotes and the debt
    # never clears, so terms_complete treats its absence as incomplete.
    minimum_payment_floor: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    # Issuers charging a slice of principal PLUS the month's interest.
    minimum_payment_plus_interest: Mapped[bool] = mapped_column(
        Boolean, default=False, server_default="false", nullable=False
    )
    compounding: Mapped[str] = mapped_column(String(20), default="monthly", nullable=False)
    # A standing curtailment plan: what the household intends to pay each
    # month ABOVE the minimum. Every dollar of it is principal by
    # construction — amortization computes interest from the balance and the
    # clock, then principal = payment − interest — so this needs no
    # "principal vs interest" split of its own. Stored so the paydown page
    # can show the with-plan schedule persistently instead of asking for the
    # figure again every visit; the what-if input prefills from it.
    planned_extra_payment: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    origination_date: Mapped[_PyDate | None] = mapped_column(Date)
    original_principal: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    # Promotional financing ("0% until X"): interest_rate applies only after
    # promo_end_date. promo_deferred_interest marks retailer deals that charge
    # interest RETROACTIVELY when the balance isn't cleared by the deadline.
    promo_end_date: Mapped[_PyDate | None] = mapped_column(Date)
    promo_deferred_interest: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    # Explicit contractual term, when known (overrides the implied estimate)
    term_months: Mapped[int | None] = mapped_column(Integer)
    # WHEN the card's bill is due, stated one of two ways — the rule, not the
    # figure a statement happened to show. `payment_due_kind` picks:
    #
    #   'day_of_month' — `payment_due_day` (1-31), clamped in a short month.
    #   'cycle_days'   — `payment_due_cycle_days` days after
    #                    `payment_due_anchor`, the last due date actually seen.
    #
    # A fixed-length cycle walks its due date through the calendar, so storing
    # one as a day of the month is right for one cycle and wrong from the next
    # — the same "stored figure vs stored rule" trap `minimum_payment` carries.
    # domain/payment_due.py owns which combinations are storable.
    #
    # Statement metadata throughout: no projection reads any of it, and
    # amortization stays monthly and dateless by design. The next due DATE is
    # computed on the client (frontend/src/utils/paymentDue.ts), which is the
    # side that knows what day it is. Meaningful for cards; the UI offers it
    # nowhere else.
    payment_due_kind: Mapped[str] = mapped_column(
        String(20), default="day_of_month", server_default="day_of_month", nullable=False
    )
    payment_due_day: Mapped[int | None] = mapped_column(Integer)
    payment_due_cycle_days: Mapped[int | None] = mapped_column(Integer)
    payment_due_anchor: Mapped[_PyDate | None] = mapped_column(Date)
    #: Cards: the issuer's limit. Utilization (balance ÷ limit) is computed
    #: from it — domain/credit.py — for the liability page and the Guide
    #: checkup. Null when unknown; SimpleFIN does not carry it.
    credit_limit: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    # What the monthly bill is made of BESIDE principal and interest: escrowed
    # property tax, insurance, PMI, HOA dues. Optional and additive — a car
    # loan has none — and it never touches a projection: `minimum_payment` is
    # the P&I figure the schedule runs on, and these are the parts sitting
    # next to it. Stored as a list so a servicer's own line items can be
    # named; see domain/payment_composition.py for the shape and the rules.
    payment_components: Mapped[list | None] = mapped_column(JSONB)
    is_deleted: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    budget: Mapped["Budget"] = relationship()
    linked_account: Mapped["Account | None"] = relationship(foreign_keys=[linked_account_id])
    linked_category: Mapped["Category | None"] = relationship(
        back_populates="linked_liability", foreign_keys="Category.linked_liability_id"
    )
    snapshots: Mapped[list["LiabilityBalanceSnapshot"]] = relationship(
        back_populates="liability", passive_deletes=True, order_by="LiabilityBalanceSnapshot.date"
    )


class LiabilityBalanceSnapshot(Base):
    """Manual balance point for an unmanaged liability — one per day at most."""

    __tablename__ = "liability_balance_snapshots"
    __table_args__ = (UniqueConstraint("liability_id", "date", name="uq_liability_snapshot_date"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    liability_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("liabilities.id", ondelete="CASCADE"),
        nullable=False,
        index=True,
    )
    date: Mapped[date] = mapped_column(Date, nullable=False)  # type: ignore[reportGeneralTypeIssues]
    balance: Mapped[Decimal] = mapped_column(Numeric(19, 4), nullable=False)
    source: Mapped[str] = mapped_column(String(20), default="manual", nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    liability: Mapped["Liability"] = relationship(back_populates="snapshots")


# ─── AI chat and the model-call log ──────────────────────────────────────────


class AIConversation(Base):
    """One chat thread in the AI panel.

    Budget-scoped because a conversation is about a budget's money and makes no
    sense beside another one. `user_id` is SET NULL rather than CASCADE for the
    same reason `ChangeLog` does it: the history is a record of what happened,
    and it outlives the account that caused it.

    Listed in `SNAPSHOT_OMITTED` — a snapshot is a file the user hands to
    someone else, and a conversation is free prose they typed about their own
    accounts.
    """

    __tablename__ = "ai_conversations"
    __table_args__ = (Index("ix_ai_conversations_budget_updated", "budget_id", "updated_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    user_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("users.id", ondelete="SET NULL")
    )
    #: Derived from the first user message. Null until one is sent.
    title: Mapped[str | None] = mapped_column(String(200))
    #: The model this chat uses, when it is not the assistant's default. Null
    #: follows the default, so changing the default moves every chat that
    #: never chose.
    model: Mapped[str | None] = mapped_column(String(MODEL_NAME_MAX))
    #: A running summary of the messages too old to send verbatim, and the
    #: last message it covers (`AIMessage.seq`). The messages are kept; this
    #: is only what the model is given in their place. See `ai/history.py`.
    summary: Mapped[str | None] = mapped_column(Text)
    summary_through_seq: Mapped[int | None] = mapped_column(BigInteger)
    #: The model's token count for the last round trip, and the window it ran
    #: in: what "how full is this chat" divides. Null until an answer lands.
    context_tokens: Mapped[int | None] = mapped_column(Integer)
    context_window: Mapped[int | None] = mapped_column(Integer)
    archived: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), onupdate=func.now(), nullable=False
    )

    messages: Mapped[list["AIMessage"]] = relationship(
        back_populates="conversation", cascade="all, delete-orphan"
    )


class AIMessage(Base):
    """One turn in a conversation — user, assistant, or a tool result.

    **Column order is load-bearing.** This table has foreign keys to two tables
    in the budget graph, and `budget_scope.anchor_column()` picks the first
    NOT NULL foreign key in column order. `conversation_id` is declared before
    `ai_call_id` and `ai_call_id` is nullable, so the anchor is the
    conversation — the same trap `reconciliation_snapshots` documents.
    """

    __tablename__ = "ai_messages"
    __table_args__ = (Index("ix_ai_messages_conversation_seq", "conversation_id", "seq"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_conversations.id", ondelete="CASCADE"), nullable=False
    )
    # created_at is the transaction timestamp — identical for every row one
    # request writes — so this identity column is the only total order, which
    # is what replaying a conversation in order needs. Same reasoning as
    # ChangeLog.seq.
    seq: Mapped[int] = mapped_column(BigInteger, Identity(), nullable=False, unique=True)
    role: Mapped[str] = mapped_column(String(16), nullable=False)  # user|assistant|tool
    #: Empty for an assistant turn that only called tools and said nothing.
    content: Mapped[str] = mapped_column(Text, default="", nullable=False)
    thinking: Mapped[str | None] = mapped_column(Text)
    #: How long the model reasoned, across every round of the turn. Null for
    #: an answer with no reasoning, and for messages older than the column.
    thinking_ms: Mapped[int | None] = mapped_column(Integer)
    #: What the assistant asked for, verbatim from the model.
    tool_calls: Mapped[dict | None] = mapped_column(JSONB)
    tool_name: Mapped[str | None] = mapped_column(String(64))
    #: Which page the user was on, as the typed union the client sends.
    page_context: Mapped[dict | None] = mapped_column(JSONB)
    #: Whether the figures in this answer trace back to what was looked up.
    #: Stored rather than recomputed: the tool results it was checked against
    #: are not kept forever, and a verdict that quietly changes on reload is
    #: worse than one that is simply old.
    grounding: Mapped[dict | None] = mapped_column(JSONB)
    ai_call_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_calls.id", ondelete="SET NULL")
    )
    #: Who wrote a question. The chat log is the household's, so one
    #: conversation can hold more than one person's. Null on assistant turns.
    #:
    #: Deliberately NOT a foreign key. This table reaches its budget through
    #: its conversation (a CHILD in `db/budget_scope.py`), and a CHILD may
    #: point only at tables inside the budget graph; `users` is outside it.
    #: Nothing is lost: accounts are deactivated, never deleted, and an id
    #: that no longer resolves simply has no name to show.
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    conversation: Mapped["AIConversation"] = relationship(back_populates="messages")


class AIAction(Base):
    """A change to the budget the assistant proposed in a chat.

    A proposal is a row here and nothing else until a person confirms it:
    the budget is only written by `services/ai_actions.py` when the row goes
    from `pending` to `applied`. What happened to every proposal — confirmed,
    cancelled, applied without asking because a setting said so — stays on
    record with the conversation it was made in.

    Reaches its budget through its conversation, like `ai_messages`; the
    column order keeps `conversation_id` the first NOT NULL foreign key for
    the reason that class's docstring gives.
    """

    __tablename__ = "ai_actions"
    __table_args__ = (Index("ix_ai_actions_conversation", "conversation_id", "created_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    conversation_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_conversations.id", ondelete="CASCADE"), nullable=False
    )
    #: The answer it was proposed in. Null while that answer is still being
    #: written, and for a proposal whose answer never landed.
    message_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_messages.id", ondelete="SET NULL")
    )
    #: One of `ai.actions.KINDS`.
    kind: Mapped[str] = mapped_column(String(32), nullable=False)
    #: What exactly would change: envelope ids and the names they had when
    #: proposed, the amount, the month. Fixed at proposal time, so Confirm
    #: applies what the card showed and not something recomputed since. An
    #: applied `add_wish` gains one key, `wish_id`: the row it became.
    params: Mapped[dict] = mapped_column(JSONB, nullable=False)
    #: pending | applied | cancelled | failed.
    status: Mapped[str] = mapped_column(String(16), nullable=False, default=PENDING_ACTION)
    #: Why it failed, in words a person can act on.
    error: Mapped[str | None] = mapped_column(Text)
    #: True when it was applied without asking, because the kind's setting
    #: allowed it. A confirmation is what "ask once per chat" counts, and an
    #: unasked apply is not one.
    auto: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: The change-log batch the apply wrote, for Undo. Not a row id.
    batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    #: Who asked for it, and who confirmed or cancelled it. Accounts, outside
    #: the budget graph, so not foreign keys — see `ai_messages.user_id`.
    asked_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    decided_by: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    decided_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))


class PageSnapshot(Base):
    """What a product page said when it was read: its price, and a picture of
    it when the household keeps them.

    Kept by link, not by wish: a link read in a chat before the wish exists
    is still that wish's history once it does, and two wishes for the same
    thing share one. `link_key` is the link reduced to what makes it the same
    link (`ai.web.link_key`), and a wish finds its own by its url's key.

    This is the household's own record of what pages said — never anyone
    else's price history, and only as often as someone looked.

    A price someone entered by hand is a reading too (`source` "hand"): it
    belongs to one wish (`wish_id`) rather than to a link, so a wish with no
    link can have one, and its link columns are empty. `seen_on` is the day they chose,
    and `seen_at` only where it sorts (`page_snapshots.hand_sort_at`). Both
    kinds make one history (`PageSnapshotService.for_wishes`), so the price
    trail never has two sources to disagree.
    """

    __tablename__ = "page_snapshots"
    __table_args__ = (
        Index("ix_page_snapshots_budget_link_seen", "budget_id", "link_key", "seen_at"),
        Index("ix_page_snapshots_wish", "wish_id"),
        CheckConstraint(
            "(source = 'hand' AND wish_id IS NOT NULL AND link_key IS NULL"
            " AND seen_on IS NOT NULL)"
            " OR (source <> 'hand' AND wish_id IS NULL AND link_key IS NOT NULL"
            " AND url IS NOT NULL AND final_url IS NOT NULL AND via IS NOT NULL"
            " AND seen_on IS NULL)",
            name="ck_page_snapshots_hand_or_link",
        ),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    #: The wish a hand-entered price belongs to; null for a page's reading.
    wish_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("wishlist_items.id", ondelete="CASCADE")
    )
    #: The link as it was given, and the same reduced for matching. Null for a
    #: hand-entered price.
    url: Mapped[str | None] = mapped_column(Text)
    link_key: Mapped[str | None] = mapped_column(Text)
    #: Where the page ended up, after redirects.
    final_url: Mapped[str | None] = mapped_column(Text)
    title: Mapped[str | None] = mapped_column(Text)
    #: The price the page stated as data, when it stated one.
    price: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    currency: Mapped[str | None] = mapped_column(String(8))
    #: Which loader brought it: browser | flaresolverr | direct. Null by hand.
    via: Mapped[str | None] = mapped_column(String(16))
    #: What asked: chat | check, or hand for a price someone entered.
    source: Mapped[str] = mapped_column(String(16), nullable=False)
    #: For a hand-entered price: where it was seen ("in store"), if said.
    note: Mapped[str | None] = mapped_column(Text)
    #: For a hand-entered price: the day the person chose. Shown as is.
    seen_on: Mapped[_PyDate | None] = mapped_column(Date)
    #: Under ATTACHMENTS_DIR, when a screenshot was kept.
    screenshot_path: Mapped[str | None] = mapped_column(Text)
    #: Who asked. An account, outside the budget graph, as on ai_messages.
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    seen_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AIMemory(Base):
    """Something the household told the assistant that it keeps.

    Two kinds (`ai.memory.KINDS`): a thing someone considered buying and what
    they decided, and a fact about their plans. Budget-wide, like the chat
    log; `user_id` says who it came from. Forgetting is a real delete — the
    point of asking it to forget is that it is gone.
    """

    __tablename__ = "ai_memories"
    __table_args__ = (Index("ix_ai_memories_budget_updated", "budget_id", "updated_at"),)

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE"), nullable=False
    )
    #: item | fact.
    kind: Mapped[str] = mapped_column(String(8), nullable=False)
    #: The fact, or the name of the thing considered.
    text: Mapped[str] = mapped_column(Text, nullable=False)
    #: For an item: what it cost, when they said.
    amount: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: For an item: considering | waiting | bought | dropped.
    decision: Mapped[str | None] = mapped_column(String(16))
    #: Their reason, in their words.
    note: Mapped[str | None] = mapped_column(Text)
    #: For an item: the link they gave for it, if they did.
    url: Mapped[str | None] = mapped_column(Text)
    #: Who said it. An account, outside the budget graph, so not a foreign
    #: key — see `ai_messages.user_id`.
    user_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    #: The answer during which it was kept, so the chat can show it there.
    #: Null once that answer, or its conversation, is gone: the memory stays.
    message_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_messages.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )
    #: When it was last said, which is what "most recently touched" means
    #: for the prompt and for the limit. Set by `MemoryService.keep`, and
    #: deliberately with no `onupdate`: tying a memory to the answer that
    #: kept it is an update too, and must not count as it being said again.
    updated_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )


class AICall(Base):
    """One model round trip — the light, permanent half of the call log.

    Every call the app makes to a model lands here, whichever feature asked for
    it, because they all go through `igab.ai.gateway`. A tool loop writes one
    row per round, sharing a message id: collapsing a three-round loop into one
    row would hide exactly the step where a small local model goes wrong.

    `budget_id` is nullable because some calls belong to the installation
    rather than a budget — the availability probe and the model listing.
    """

    __tablename__ = "ai_calls"
    __table_args__ = (
        Index("ix_ai_calls_budget_created", "budget_id", "created_at"),
        Index("ix_ai_calls_feature_created", "feature", "created_at"),
    )

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    budget_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE")
    )
    #: An id from `igab.ai.features.FEATURES`; a guard test rejects any other.
    feature: Mapped[str] = mapped_column(String(40), nullable=False)
    model: Mapped[str] = mapped_column(String(100), nullable=False)
    host: Mapped[str] = mapped_column(String(200), nullable=False)
    endpoint: Mapped[str] = mapped_column(String(20), nullable=False)  # generate|chat
    status: Mapped[str] = mapped_column(String(20), nullable=False)  # ok|error|cancelled
    error: Mapped[str | None] = mapped_column(Text)
    #: Which round trip within one user turn, 0-based.
    round: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    #: Ollama reports these as prompt_eval_count / eval_count and the app used
    #: to discard both.
    prompt_tokens: Mapped[int | None] = mapped_column(Integer)
    completion_tokens: Mapped[int | None] = mapped_column(Integer)
    tool_call_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    thinking_enabled: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    conversation_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_conversations.id", ondelete="CASCADE")
    )
    job_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("ai_jobs.id", ondelete="SET NULL")
    )
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    payload: Mapped["AICallPayload | None"] = relationship(
        back_populates="call", cascade="all, delete-orphan", uselist=False
    )


class AICallPayload(Base):
    """The heavy, prunable half of a call record.

    Split from `ai_calls` so listing the log stays cheap while the detail view
    stays complete, and so retention can drop the bulk without losing the fact
    that a call happened. `ai_activity_retention_days` already draws that line
    for AI jobs: log rows age out, the user's own records do not.

    The primary key **is** the foreign key, which makes "two payloads for one
    call" unrepresentable rather than merely discouraged.
    """

    __tablename__ = "ai_call_payloads"

    ai_call_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True),
        ForeignKey("ai_calls.id", ondelete="CASCADE"),
        primary_key=True,
    )
    #: system, messages, options and tools, exactly as sent.
    request: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    response: Mapped[str | None] = mapped_column(Text)
    thinking: Mapped[str | None] = mapped_column(Text)
    #: One entry per tool the model called: what it asked for, what actually
    #: ran, and what came back.
    tool_trace: Mapped[list | None] = mapped_column(JSONB)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    call: Mapped["AICall"] = relationship(back_populates="payload")


class SyncRun(Base):
    """One bank sync, and what it actually did.

    Nothing recorded a sync before this. The only durable trace was
    `last_sync_at` on the connection and a `last_sync_error` that a successful
    run cleared — so a sync that succeeded while importing none of an
    account's transactions left behind exactly the same state as one that
    worked. That is how a re-linked bank account went nine days unnoticed:
    the app had no memory of what any run had done.

    Modelled on `ai_calls`: a light row per run, kept for a retention window,
    with the per-account detail in a child table so the list stays cheap.

    Not `ImportBatch`, which is a different thing wearing a similar name: that
    records a *file* import and has no window, no connection and no
    per-account outcome. It is also dead code, but `transactions.import_batch_id`
    still references its table, so retiring it is its own change.
    """

    __tablename__ = "sync_runs"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    #: The only total order. `created_at` is func.now(), the TRANSACTION
    #: timestamp, so a sync-all writing several runs stamps them all
    #: identically and "the latest run" becomes a coin flip — the same trap
    #: `change_log.seq` exists for.
    seq: Mapped[int] = mapped_column(BigInteger, Identity(), unique=True, nullable=False)
    connection_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("simplefin_connections.id", ondelete="CASCADE")
    )
    budget_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("budgets.id", ondelete="CASCADE")
    )
    #: manual | scheduled | account — how the run was started.
    trigger: Mapped[str] = mapped_column(String(20), default="manual", nullable=False)
    #: ok | error | rate_limited | degraded. "degraded" is the state that did
    #: not exist: the request succeeded and the outcome was still wrong.
    status: Mapped[str] = mapped_column(String(20), default="ok", nullable=False)
    #: What was asked of the bridge. A window wider than 90 days is capped
    #: server-side, so recording it is how that becomes visible.
    window_start: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    window_end: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    duration_ms: Mapped[int | None] = mapped_column(Integer)
    error: Mapped[str | None] = mapped_column(Text)
    #: The bridge's own `errlist`, which the client used to discard.
    bank_errors: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: Accounts whose stored bank id the feed no longer offers, with the
    #: replacement each should be relinked to.
    orphaned_links: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: Reconciled accounts whose ledger disagreed with the bank once this
    #: run's rows were in — see domain.bank_balance. The health check reads
    #: it from the latest run that covered the account, so a gap badges the
    #: nav until a sync of that account closes it.
    balance_drift: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: First syncs whose opening-balance row was declined as implausible —
    #: see `domain.bank_balance.anchor_verdict`. A refused anchor is the one
    #: outcome the drift check structurally cannot report, because the anchor
    #: is the row that defines drift to be zero.
    refused_anchors: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: First syncs that wrote no opening balance because the account already
    #: held rows from before the fetch window — one sentence each. Kept apart
    #: from `refused_anchors` because it is not a fault: nothing was declined
    #: as implausible, the person's own history simply needs no stand-in, and
    #: folding it in there would mark an ordinary migration's run degraded.
    anchors_skipped_for_history: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: Linked rows this run found missing from the feed inside the days it
    #: covered, and what it did to each: a pending hold it wrote is removed,
    #: anything a person entered or the bank posted is kept. One entry per
    #: row (`domain.bank_absence.Absence`), so the toast, the sync log and the
    #: accounts page can say which rows — a count alone cannot be restored.
    no_longer_reported: Mapped[list] = mapped_column(JSONB, default=list, nullable=False)
    #: The change-log batch every write of this run landed in. The sync
    #: log's "Undo this run" takes the batch back as a unit; Cmd+Z cannot,
    #: because these are not the person's own edits.
    change_batch_id: Mapped[uuid.UUID | None] = mapped_column(UUID(as_uuid=True))
    undone_at: Mapped[datetime | None] = mapped_column(DateTime(timezone=True))
    feed_txn_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    imported: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    skipped: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    #: Counts by `domain.enums.SkipReason`. One undifferentiated `skipped` is
    #: what made the outage unreadable.
    skip_reasons: Mapped[dict] = mapped_column(JSONB, default=dict, nullable=False)
    matched: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    adopted: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    cleared: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    review_queued: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    removed_pending: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    anchored: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    created_at: Mapped[datetime] = mapped_column(
        DateTime(timezone=True), server_default=func.now(), nullable=False
    )

    accounts: Mapped[list["SyncRunAccount"]] = relationship(
        back_populates="run", cascade="all, delete-orphan"
    )

    @property
    def attention(self) -> list[str]:
        """What this run found that needs a person, by kind — the rule the nav
        dot reads too (`domain.sync_attention`). Not a column: it is read from
        the fields above, and storing it would let the two drift. Needs
        `accounts` loaded; every repository read that serves a run loads it."""
        return findings_of(self).attention

    __table_args__ = (Index("ix_sync_runs_connection_created", "connection_id", "created_at"),)


class SyncRunAccount(Base):
    """What one sync run did to one account.

    `feed_newest_date` is the field worth the whole table: an account whose
    newest bank row is three months old is broken, and no count of imported
    or skipped rows says so.
    """

    __tablename__ = "sync_run_accounts"

    id: Mapped[uuid.UUID] = mapped_column(UUID(as_uuid=True), primary_key=True, default=new_uuid)
    sync_run_id: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), ForeignKey("sync_runs.id", ondelete="CASCADE"), nullable=False
    )
    account_id: Mapped[uuid.UUID | None] = mapped_column(
        UUID(as_uuid=True), ForeignKey("accounts.id", ondelete="SET NULL")
    )
    account_name: Mapped[str | None] = mapped_column(String(255))
    simplefin_account_id: Mapped[str | None] = mapped_column(String(255))
    #: Zero here, on an account the run was told to sync, is the signature of
    #: a bank link that no longer resolves.
    feed_txn_count: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    feed_oldest_date: Mapped[date | None] = mapped_column(Date)
    feed_newest_date: Mapped[date | None] = mapped_column(Date)
    imported: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    adopted: Mapped[int] = mapped_column(Integer, default=0, nullable=False)
    #: True when this run re-stamped existing rows with ids the bank re-issued.
    reidentified: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    orphaned: Mapped[bool] = mapped_column(Boolean, default=False, nullable=False)
    #: The bank's balance as this run received it, beside the ledger's cleared
    #: total once the run's rows were in. A gap between them on a reconciled
    #: account is the run's fault line (domain.bank_balance).
    bank_balance: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    ledger_cleared_balance: Mapped[Decimal | None] = mapped_column(Numeric(19, 4))
    #: Whether the two figures above agreed, for EVERY account the run
    #: touched — tracking accounts included, with no reconciled gate.
    #:
    #: `drift_is_a_fault` deliberately only raises on a reconciled account,
    #: which is right for alerting and left a whole class invisible: an
    #: inverted mortgage sat at a seven-figure error and nothing recorded
    #: that its two balances had ever disagreed. This is the quiet record,
    #: not the alarm. Null when either figure is unknown.
    balance_agrees: Mapped[bool | None] = mapped_column(Boolean)

    run: Mapped["SyncRun"] = relationship(back_populates="accounts")
