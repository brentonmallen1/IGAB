import datetime
import re
import uuid
from decimal import Decimal
from typing import Literal

from pydantic import Field, field_validator, model_validator

from igab.api.v1.schemas.base import ApiModel
from igab.api.v1.schemas.tag import TagOutSimple
from igab.domain.enums import UserClearedStatus
from igab.domain.merging import MergeKeep, TransferOutcome
from igab.domain.money import Money
from igab.domain.payee_names import MATCH_PATTERN_MAX, dedupe_samples


class SplitCreate(ApiModel):
    amount: Money
    category_id: uuid.UUID | None = None
    payee_id: uuid.UUID | None = None
    payee_name: str | None = None
    memo: str | None = None
    #: An existing line to update in place (PUT …/splits); omit for a new line.
    id: uuid.UUID | None = None


class ConvertToSplitRequest(ApiModel):
    splits: list[SplitCreate]


class ReplaceSplitsRequest(ApiModel):
    """The split's lines as they should be: named lines are updated, unnamed
    ones created, missing ones removed. They must sum to the parent — to
    `amount` when it is given, which corrects the split's total in the same
    change (it cannot move on its own; the total is the lines' sum)."""

    splits: list[SplitCreate]
    amount: Money | None = None


#: The most parents one split-lines request may name — the register's own page
#: cap (`limit` on the budget listing), since the client asks for the split
#: parents on the page it has loaded.
MAX_SPLIT_LINE_PARENTS = 5000


class SplitLinesRequest(ApiModel):
    """The split parents whose lines the register wants drawn.

    A body rather than a query string: a page of split ids outgrows the 8 KB
    request line nginx and uvicorn accept long before it reaches the cap."""

    parent_ids: list[uuid.UUID] = Field(max_length=MAX_SPLIT_LINE_PARENTS)


class TransactionCreate(ApiModel):
    account_id: uuid.UUID
    date: datetime.date
    amount: Money
    payee_id: uuid.UUID | None = None
    payee_name: str | None = None
    category_id: uuid.UUID | None = None
    memo: str | None = None
    cleared: UserClearedStatus = UserClearedStatus.UNCLEARED
    approved: bool = True
    transfer_account_id: uuid.UUID | None = None
    splits: list[SplitCreate] | None = None
    # Opt-in mobile capture; powers nearby-payee suggestions. Never money.
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)

    @model_validator(mode="after")
    def _location_both_or_neither(self) -> "TransactionCreate":
        if (self.latitude is None) != (self.longitude is None):
            raise ValueError("latitude and longitude must be provided together")
        return self


class TransactionUpdate(ApiModel):
    """PATCH body: omitted fields are untouched; an explicit null clears the
    nullable fields (category_id, payee_id, memo, latitude/longitude)."""

    #: Move the row to another account. Not nullable in the sense the others
    #: are — a row is always in an account, so an explicit null is refused
    #: rather than read as "clear it" (`_REQUIRED_FIELDS`). What a move is
    #: allowed to do lives in `domain.account_move`.
    account_id: uuid.UUID | None = None
    date: datetime.date | None = None
    amount: Money | None = None
    payee_id: uuid.UUID | None = None
    category_id: uuid.UUID | None = None
    memo: str | None = None
    cleared: UserClearedStatus | None = None
    approved: bool | None = None
    #: Make (or repoint) this row into a transfer to the given account —
    #: explicit null breaks a linked transfer, or clears an orphan leg's
    #: transfer payee. See TransactionService.update for the full semantics.
    #: The editor's "Transfer to account" toggle used to send this and be
    #: silently dropped (extra='ignore' Pydantic default behavior on an
    #: undeclared field): a no-op repair path.
    transfer_account_id: uuid.UUID | None = None
    #: With transfer_account_id: link THIS existing row in the target account
    #: as the partner, instead of searching/creating. The disambiguation the
    #: transfer-candidates endpoint feeds.
    transfer_partner_transaction_id: uuid.UUID | None = None
    #: With transfer_account_id: write the far leg even though the target
    #: account holds rows that could be it. Without this the server refuses
    #: rather than guess — creating alongside the real far leg double-counts
    #: the money. This is the picker's "none of these, create it" answer.
    transfer_create_partner: bool = False
    latitude: float | None = Field(None, ge=-90, le=90)
    longitude: float | None = Field(None, ge=-180, le=180)

    @model_validator(mode="after")
    def _location_both_or_neither(self) -> "TransactionUpdate":
        lat_sent = "latitude" in self.model_fields_set
        lng_sent = "longitude" in self.model_fields_set
        mismatched_null = lat_sent and (self.latitude is None) != (self.longitude is None)
        if lat_sent != lng_sent or mismatched_null:
            raise ValueError("latitude and longitude must be provided together")
        return self

    @model_validator(mode="after")
    def _transfer_fields_consistent(self) -> "TransactionUpdate":
        if "transfer_account_id" in self.model_fields_set and "payee_id" in self.model_fields_set:
            raise ValueError(
                "Send either transfer_account_id or payee_id, not both — "
                "a transfer's payee is derived from its destination"
            )
        if self.transfer_partner_transaction_id is not None and self.transfer_account_id is None:
            raise ValueError("transfer_partner_transaction_id requires transfer_account_id")
        return self


class TransactionClassification(ApiModel):
    """Why a transaction counts the way it does in reports."""

    #: None for a split whose legs do not share one class — see
    #: `activity_class.rolled_up_classes`, the same roll-up the Timeline reads.
    activity_class: str | None
    #: Short human label for the class, e.g. "Savings", or "Split".
    label: str
    #: Stable rule identifier — safe to branch on, unlike the prose.
    reason: str
    #: A sentence completing "This counts as <label> because …".
    explanation: str


class TransactionResponse(ApiModel):
    id: uuid.UUID
    budget_id: uuid.UUID
    account_id: uuid.UUID
    date: datetime.date
    entered_date: datetime.date | None = None
    #: The amount this row had before the bank's posted amount replaced it
    #: (see `Transaction.entered_amount`); None when the bank never changed it.
    entered_amount: Decimal | None = None
    bank_posted_date: datetime.date | None = None
    amount: Decimal
    bank_amount: Decimal | None = None
    bank_payee: str | None = None
    payee_id: uuid.UUID | None
    category_id: uuid.UUID | None
    #: What this row was filed in before that category was deleted. Provenance
    #: for display only — the register shows "was: Groceries" beside the Needs
    #: Category chip. Never a category: the row is uncategorized, and
    #: `needs_category` below is the field that says so. See
    #: `Transaction.prior_category_id`.
    prior_category_id: uuid.UUID | None = None
    prior_category_name: str | None = None
    #: Server's answer to "does the user still have to file this?", so clients
    #: never re-derive it. Required, not optional: a missing value must fail
    #: here rather than reach the register as a quiet False. See
    #: `Transaction.needs_category` and `NEEDS_CATEGORY`.
    needs_category: bool
    #: Waits on the person, as the review counts say (`Transaction.awaiting_*`).
    #: Required: a path that forgets raises rather than hiding work.
    awaiting_approval: bool
    awaiting_category: bool
    #: The person's row, matched to a charge the bank has not posted yet: it
    #: clears by itself when the charge does. Server-computed
    #: (`USER_ROW_ON_HOLD` in txn_filters.py) — the client has no bank id to
    #: read, and the sync's own sweep reads the same expression. Required: a
    #: path that forgot would draw the row as unmatched.
    bank_pending: bool
    #: The month this row counts in for budget math, and whether that is before
    #: the import month of an anchored budget (where editing it moves no
    #: envelope). Server-computed (`BUDGET_MONTH`, `PREDATES_IMPORT` in
    #: txn_filters.py) and required, like needs_category: a late arrival
    #: counts in the month after its date, and a path that forgot the loader
    #: must raise rather than say it counts in its own.
    counts_in_month: datetime.date
    predates_import: bool
    #: The account on the other side of a transfer, or None for a plain
    #: transaction. Server-computed (`COUNTERPART_ACCOUNT_ID` in
    #: txn_filters.py) because a linked leg's payee can be null or wrong and
    #: the partner row may not be loaded client-side. Declared without a
    #: default so the key always serializes — but since None is legal, a path
    #: that skips the loader degrades silently to "not a transfer" instead of
    #: raising like needs_category does. test_transfer_counterpart.py sweeps
    #: the serializing paths for exactly that gap.
    counterpart_account_id: uuid.UUID | None
    #: `payee_id`, or for a split leg its parent's payee — the leg itself has
    #: none. Server-computed (`PAYEE_OF_RECORD_ID` in txn_filters.py) because
    #: a list of legs does not carry their parents. No default, like
    #: counterpart_account_id; test_split_leg_payee.py sweeps the paths.
    payee_of_record_id: uuid.UUID | None
    memo: str | None
    cleared: str
    approved: bool
    transfer_id: uuid.UUID | None
    parent_transaction_id: uuid.UUID | None
    is_split: bool
    import_id: str | None
    import_description: str | None
    sync_id: str | None
    sync_source: str | None
    #: Where the row came from — see `Transaction.created_via`. None = unknown.
    created_via: str | None = None
    #: The schedule this row was entered from, or None. Declared without a
    #: default so the key always serializes.
    scheduled_transaction_id: uuid.UUID | None
    #: The month this row is the app's projection of a loan's interest for —
    #: written from the terms on file and replaced when the lender's own row
    #: arrives — or None for every other row. Declared without a default so
    #: the key always serializes. See `Transaction.projected_interest_month`.
    projected_interest_month: datetime.date | None
    has_sync_source: bool
    latitude: float | None = None
    longitude: float | None = None
    created_at: datetime.datetime
    updated_at: datetime.datetime

    model_config = {"from_attributes": True}


class BankMatchResponse(ApiModel):
    """What entering or editing a row did about the bank's copy of it
    (`TransactionMatchingService.match_entered`)."""

    #: `merged`: the bank's copy was folded into this row. `review`: the pair
    #: is queued as a possible duplicate.
    action: Literal["merged", "review"]
    match_id: uuid.UUID
    bank_transaction_id: uuid.UUID
    #: What undoing the merge is addressed by; None for a review.
    batch_id: uuid.UUID | None


class TransactionWriteResponse(TransactionResponse):
    """A create's or an edit's answer: the row as saved, and what became of
    the bank's copy of it, when there was one.

    `bank_match` is required and nullable. A row typed after the bank's copy
    arrived may be merged with it on the way in; the screen has to say so —
    one row appears where the person may expect two — and a path that forgot
    the field would merge in silence.
    """

    bank_match: BankMatchResponse | None


class TransactionUpdateResponse(TransactionWriteResponse):
    """A PATCH's answer: the row as saved, and whether the request wrote anything.

    The service drops fields that did not change (the editor sends every one it
    shows) and records no change-log row for a PATCH that changed nothing, so a
    200 alone cannot tell a save from a no-op. The editor needs to: a transfer
    whose payee was edited in a box the body never read came back 200 with
    nothing written, and the dialog closed as if it had worked.

    Required — a path that forgot to say would report nothing as a save.
    """

    changed: bool


class BudgetTransactionListResponse(ApiModel):
    """Paged drill-down listing; totals cover the full filter match, not just the page."""

    transactions: list[TransactionResponse]
    total_count: int
    total_amount: Decimal
    #: Transaction id → the account's balance as of that row. Populated only
    #: when `running_balance` was asked for on a single-account listing, and
    #: empty otherwise — a running total across accounts is not a balance of
    #: anything. A pending row has no entry: it has not moved the balance, and
    #: a zero there would read as one that had.
    running_balances: dict[str, Decimal] = {}


class BulkClearedUpdate(ApiModel):
    transaction_ids: list[uuid.UUID]
    cleared: UserClearedStatus


class BulkCategorize(ApiModel):
    transaction_ids: list[uuid.UUID]
    category_id: uuid.UUID


class BulkDelete(ApiModel):
    transaction_ids: list[uuid.UUID]


class BulkApprove(ApiModel):
    transaction_ids: list[uuid.UUID]


class BulkItemFailure(ApiModel):
    id: uuid.UUID
    reason: str


class BulkActionResult(ApiModel):
    updated: list[uuid.UUID]
    failed: list[BulkItemFailure]
    # Change-log batch covering the whole bulk action, for undo
    batch_id: uuid.UUID | None = None


class DeleteTransactionResult(ApiModel):
    """Returned by transaction delete so the UI can offer toast-undo."""

    batch_id: uuid.UUID


class PendingReviewCount(ApiModel):
    unapproved: int
    uncategorized: int
    unapproved_only: int = 0
    uncategorized_only: int = 0
    both: int = 0
    total: int = 0


class MergeKeepRequest(ApiModel):
    """Which row each field of the merged transaction is kept from — the id
    of one of the two being merged. Absent leaves the default: the kept
    row's value, or the other row's where it has none. `memo` may also be
    "both", which joins two different memos (the default)."""

    date: uuid.UUID | None = None
    payee: uuid.UUID | None = None
    category: uuid.UUID | None = None
    memo: uuid.UUID | Literal["both"] | None = None

    def to_domain(self) -> MergeKeep:
        return MergeKeep(date=self.date, payee=self.payee, category=self.category, memo=self.memo)


class MergeTransactionsRequest(ApiModel):
    transaction_ids: list[uuid.UUID]
    survivor_id: uuid.UUID | None = None
    keep: MergeKeepRequest | None = None


class AcceptMatchRequest(ApiModel):
    """The picks made in the duplicate review, for the merge an accept is."""

    keep: MergeKeepRequest | None = None


class MergeChoiceResponse(ApiModel):
    """One field of a merge's result: the row its value comes from (None
    when neither row has one, "both" for two memos joined), and whether the
    other row's value could be picked instead."""

    source: uuid.UUID | Literal["both"] | None
    choosable: bool

    model_config = {"from_attributes": True}


class MergeChoicesResponse(ApiModel):
    """Read off `domain.merging.MergedBookkeeping`, which names the payee and
    category by their columns."""

    date: MergeChoiceResponse
    payee: MergeChoiceResponse = Field(validation_alias="payee_id")
    category: MergeChoiceResponse = Field(validation_alias="category_id")
    memo: MergeChoiceResponse

    model_config = {"from_attributes": True}


class MergePreviewLine(ApiModel):
    amount: Decimal
    category_id: uuid.UUID | None
    memo: str | None

    model_config = {"from_attributes": True}


class MergePreviewResponse(ApiModel):
    """The transaction a merge would leave behind. Served, never composed on
    the client: `TransactionService.preview_merge` builds it from the same
    preparation the merge writes from."""

    survivor_id: uuid.UUID
    deleted_id: uuid.UUID
    date: datetime.date
    amount: Decimal
    #: The kept row's own amount, when the bank's posted amount replaces it.
    replaced_amount: Decimal | None
    #: None beside a `payee_name` when the merge would create the payee.
    payee_id: uuid.UUID | None
    #: The payee as the merged row will read it. Served because taking a
    #: transfer over can name a payee that does not exist until the merge.
    payee_name: str | None
    category_id: uuid.UUID | None
    memo: str | None
    cleared: str
    is_split: bool
    #: The split lines the result carries; empty when it is not a split.
    lines: list[MergePreviewLine]
    has_bank_record: bool
    import_description: str | None
    bank_posted_date: datetime.date | None
    transfer: TransferOutcome | None
    choices: MergeChoicesResponse = Field(validation_alias="bookkeeping")

    #: Validated straight from the service's `MergePreview`, so a field
    #: added there and missed here fails instead of being copied by hand.
    model_config = {"from_attributes": True}


class SimilarTransactionResponse(ApiModel):
    id: uuid.UUID
    date: datetime.date
    amount: Decimal
    payee_id: uuid.UUID | None
    memo: str | None
    cleared: str
    import_description: str | None

    model_config = {"from_attributes": True}


class PayeeCreate(ApiModel):
    name: str


class PayeeUpdate(ApiModel):
    name: str | None = None
    default_category_id: uuid.UUID | None = None
    mapping_samples: list[str] | None = None
    match_pattern: str | None = None

    @field_validator("mapping_samples")
    @classmethod
    def normalize_samples(cls, v: list[str] | None) -> list[str]:
        # An explicit null clears the list. An absent field stays absent — the
        # endpoint dumps with exclude_unset, so this only runs when it was sent.
        return dedupe_samples(v or [])

    @field_validator("match_pattern")
    @classmethod
    def validate_match_pattern(cls, v: str | None) -> str | None:
        if v is None:
            return v
        v = v.strip()
        if not v:
            return None
        # Checked here rather than as `max_length` on the field so the refusal
        # is a sentence: the client shows a validator's message to the person
        # and falls back to "Could not save" for the schema's own.
        if len(v) > MATCH_PATTERN_MAX:
            raise ValueError(f"A match pattern can be at most {MATCH_PATTERN_MAX} characters")
        try:
            re.compile(v)
        except re.error as exc:
            raise ValueError(f"Invalid regular expression: {exc}") from exc
        return v


class PayeeResponse(ApiModel):
    id: uuid.UUID
    budget_id: uuid.UUID
    name: str
    default_category_id: uuid.UUID | None
    transfer_account_id: uuid.UUID | None
    mapping_samples: list[str]
    match_pattern: str | None = None
    tags: list[TagOutSimple] = []

    model_config = {"from_attributes": True}


class PayeeWithCount(PayeeResponse):
    transaction_count: int
    last_used: datetime.date | None = None
    #: Live scheduled transactions naming this payee. Required, not optional:
    #: the Payees page decides "unused" from it, and a listing path that
    #: forgot it would offer the payee next month's rent posts under for
    #: deletion.
    scheduled_count: int


class BulkPayeeDelete(ApiModel):
    payee_ids: list[uuid.UUID]


class PayeeMergeRequest(ApiModel):
    target_id: uuid.UUID


class PayeeMergeResult(ApiModel):
    """Returned by payee merge so the UI can offer toast-undo."""

    change_id: uuid.UUID


class CategoryGuessResponse(ApiModel):
    """The category a new row for this payee and amount would be filed to
    on Save (`TransactionService.guess_category_for`), or null for none."""

    category_id: uuid.UUID | None


class NearbyPayeeResponse(ApiModel):
    """A payee the user has transacted with near the given point."""

    id: uuid.UUID
    name: str
    default_category_id: uuid.UUID | None
    distance_m: float
    visit_count: int
    last_date: datetime.date


class DuplicatePayeeEntry(ApiModel):
    id: uuid.UUID
    name: str
    transaction_count: int


class DuplicatePayeeGroup(ApiModel):
    """A group of payees that appear to be duplicates based on fuzzy matching."""

    payees: list[DuplicatePayeeEntry]
    similarity: int
