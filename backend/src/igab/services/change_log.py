"""Change recording for the undo/audit system.

Write paths call `ChangeRecorder.record()` explicitly — no ORM-event magic —
so what lands in the log is exactly what the services decide is a
user-visible mutation. The standing rule is that EVERY user-visible mutation
records, because the global undo is LIFO over this log and any uncovered
domain makes ⌘Z silently revert something older and unrelated. Its corollary:
every MANUAL record must have a working inverse in undo_service, or the
first ⌘Z that reaches it jams on "cannot be undone". Auto-created side
effects (transfer payees, payees resolved during transaction entry, derived
tag syncs) are deliberately not recorded: undoing them independently would
orphan references. The deliberate exclusions — whole-budget deletes and
snapshot restores (they destroy this log itself), rows with no budget to
file under (users, app settings; `budget_id` here is NOT NULL), and bank
connections (a credential: a log entry could neither re-create one nor bring
a removed one back) — are named in the API modules that own them.

Snapshots hold every restorable field, serialized to JSON-safe values.
Keys starting with "_" carry undo bookkeeping (e.g. attachment ids moved by
a merge) and are never written back onto the entity.
"""

from __future__ import annotations

import datetime
import uuid
from contextlib import contextmanager
from decimal import Decimal, InvalidOperation
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from igab.db.models import (
    Account,
    AccountCardEnding,
    AccountType,
    Asset,
    AssetValueSnapshot,
    Budget,
    BudgetAssignment,
    BudgetFilter,
    BudgetMember,
    BudgetView,
    Category,
    CategoryGroup,
    CategoryPlan,
    CategoryTarget,
    ChangeLog,
    CreditScore,
    Liability,
    LiabilityBalanceSnapshot,
    PageSnapshot,
    Payee,
    PropertyProfile,
    PropertyValuationSettings,
    ReconciliationSnapshot,
    ScheduledTransaction,
    Tag,
    Transaction,
    TransactionAttachment,
    TransactionMatch,
    VehicleProfile,
    VehicleValuationSettings,
    WishlistItem,
    WishlistTag,
    new_uuid,
)
from igab.domain.import_identity import FILE_IMPORT_ORIGINS
from igab.domain.payee_names import samples_from_legacy
from igab.domain.projected_interest import PROJECTION_ORIGIN

ENTITY_MODELS: dict[str, type] = {
    "transaction": Transaction,
    "payee": Payee,
    "category": Category,
    "category_group": CategoryGroup,
    "assignment": BudgetAssignment,
    # The subject of a `reorder` of its groups (bookkeeping only), and of
    # plain `update`s to its own settings fields. Its create/delete are
    # deliberately unrecorded: this log lives INSIDE the budget — the
    # budget's existence is the log's precondition, and deleting it takes
    # the log with it.
    "budget": Budget,
    "wishlist_item": WishlistItem,
    "wishlist_tag": WishlistTag,
    # Membership pseudo-subject, like "category_tags": the entity is the
    # item whose wishlist tags moved; the record carries only `_tag_ids`.
    # (Records of the retired "wishlist_project" and "wishlist" reorder
    # subjects stay in old logs; with no model, undo refuses them by name.)
    "wishlist_item_tags": WishlistItem,
    # Hard-row entities (no is_deleted column): undo re-inserts from the
    # snapshot — see undo_service.HARD_ROW_NATURAL_KEY.
    "category_target": CategoryTarget,
    "liability_snapshot": LiabilityBalanceSnapshot,
    "credit_score": CreditScore,
    "card_ending": AccountCardEnding,
    "asset_value": AssetValueSnapshot,
    # A price entered by hand on a wish (a `page_snapshots` row, source
    # "hand"). A page's readings are never recorded: nobody removes them.
    "wish_price": PageSnapshot,
    "liability": Liability,
    "asset": Asset,
    # Where a house is, for reading its value online. A hard row: undoing
    # the first address removes it (the readings stay — they are the
    # asset's, `AssetValuation`).
    "property_profile": PropertyProfile,
    # The budget's cadence and sites. Only updates are recorded: the row is
    # made unrecorded the first time anything is saved
    # (`property_valuations.ensure_settings`), so undo can never delete the
    # stored key along with it. The key itself is never recorded.
    "property_settings": PropertyValuationSettings,
    # The same two for a car read from CarAPI, recorded the same ways.
    "vehicle_profile": VehicleProfile,
    "vehicle_settings": VehicleValuationSettings,
    "scheduled_transaction": ScheduledTransaction,
    "budget_view": BudgetView,
    "budget_filter": BudgetFilter,
    "tag": Tag,
    # Membership pseudo-subjects: the entity is the category/payee whose tag
    # set moved; the record carries only a `_tag_ids` bookkeeping dump.
    "category_tags": Category,
    "payee_tags": Payee,
    "account": Account,
    "account_type": AccountType,
    # A reconciliation is one hard row plus bookkeeping: `_transaction_ids`
    # it locked, `_account_before`/`_account_after` for the account's
    # last-reconciled stamp (kept out of the account snapshot on purpose).
    "reconciliation": ReconciliationSnapshot,
    "transaction_match": TransactionMatch,
    "category_plan": CategoryPlan,
    # Pseudo-subjects over the budget row: one Guide state key's value, or
    # one concept's binding rows. The record is all bookkeeping (_key/_value,
    # _concept_key/_rows) — undo_service has dedicated inverses.
    "guide_state": Budget,
    "guide_binding": Budget,
    # Composite-keyed (budget_id, user_id): entity_id carries the user id and
    # undo_service addresses the row itself, never via session.get.
    "budget_member": BudgetMember,
    "attachment": TransactionAttachment,
}

# Restorable fields per entity. is_deleted is excluded on purpose — the
# delete/restore lifecycle is carried by the change's `action`, not the
# snapshot. Timestamps are excluded because they are server-managed.
SNAPSHOT_FIELDS: dict[str, tuple[str, ...]] = {
    "transaction": (
        "account_id",
        "date",
        "entered_date",
        "entered_amount",
        "bank_posted_date",
        "amount",
        "bank_amount",
        "bank_payee",
        "payee_id",
        "category_id",
        # Provenance, restored alongside category_id so an undone edit does not
        # leave a row filed in one category while claiming it "was" another.
        "prior_category_id",
        "prior_category_name",
        "memo",
        "cleared",
        "approved",
        "latitude",
        "longitude",
        "transfer_id",
        "parent_transaction_id",
        "is_split",
        "import_id",
        "import_batch_id",
        "import_description",
        "sync_id",
        "sync_source",
        "created_via",
        "scheduled_transaction_id",
        # Restored with the row so undoing a retire or a decline puts the
        # projection back as a projection, not as an ordinary interest row.
        "projected_interest_month",
        "linked_transaction_id",
        "link_confidence",
        "has_sync_source",
    ),
    "payee": (
        "name",
        "default_category_id",
        "transfer_account_id",
        "mapping_samples",
        "match_pattern",
    ),
    "category": (
        "category_group_id",
        "name",
        "subtitle",
        "sort_order",
        "note",
        "is_archived",
        "linked_account_id",
        "linked_liability_id",
        "savings_mode",
        "system_key",
    ),
    "category_group": ("name", "sort_order", "is_archived", "is_system"),
    "assignment": ("category_id", "month", "assigned"),
    # The person's fields. Left out on purpose: `next_check_on` and
    # `last_check_error` (the price check's own bookkeeping, which undo must
    # not roll back as a side effect).
    "wishlist_item": (
        "name",
        "vendor",
        "owner_user_id",
        "url",
        "notes",
        "wait_reason",
        "price",
        "quantity",
        "bought_from_id",
        "transaction_id",
        "category_id",
        "is_priority",
        "status",
        "cooling_until",
        "cooling_days",
        "added_on",
        "bought_on",
        "paid",
        "let_go_on",
        "let_go_reason",
        "picture_path",
        "check_cadence",
        "mark_kind",
        "mark_value",
        "mark_from",
    ),
    "wishlist_tag": ("name",),
    "category_target": (
        "category_id",
        "target_type",
        "target_amount",
        "target_date",
        "check_after_day",
        "weekday",
        "target_limit",
    ),
    "liability": (
        "name",
        "liability_type",
        "linked_account_id",
        "linked_asset_id",
        "manual_balance",
        "interest_rate",
        "minimum_payment",
        "minimum_payment_kind",
        "minimum_payment_percent",
        "minimum_payment_floor",
        "minimum_payment_plus_interest",
        "compounding",
        "planned_extra_payment",
        "origination_date",
        "original_principal",
        "promo_end_date",
        "promo_deferred_interest",
        "term_months",
        "payment_due_kind",
        "payment_due_day",
        "payment_due_cycle_days",
        "payment_due_anchor",
        "credit_limit",
    ),
    "liability_snapshot": ("liability_id", "date", "balance", "source"),
    "credit_score": ("recorded_on", "score", "bureau", "source", "note"),
    "card_ending": ("account_id", "last4", "label"),
    # manual_value/value_as_of are derived from the newest surviving value
    # point, but they snapshot anyway: a value-point operation records the
    # pair's move as an explicit asset update in the same batch, so undo
    # restores it by field instead of re-running the derivation.
    "asset": ("name", "asset_type", "manual_value", "value_as_of", "acquired_on"),
    "asset_value": ("asset_id", "date", "value", "source"),
    # The person's fields only: the cached site ids, the next check and the
    # last reading are the check's bookkeeping, not something undo restores.
    # The site ids, the one-time history flag and the details belong to the
    # address: a new address clears them (`forget_site_ids`), so undoing it
    # must put them back, or the old house comes back with no Details tab
    # and pays its one-time credits again.
    "property_profile": (
        "asset_id",
        "address",
        "enabled",
        "zpid",
        "redfin_property_id",
        "redfin_listing_id",
        "backfilled_at",
        "details",
        "provider_status",
    ),
    # Never `api_key_encrypted` — a credential has no place in the log.
    "property_settings": ("cadence", "providers", "blend"),
    # The person's fields only; the next check and the last reading are the
    # check's bookkeeping.
    "vehicle_profile": (
        "asset_id",
        "make",
        "model",
        "year",
        "odometer_miles",
        "odometer_on",
        # A VIN's decode with it, so undoing a VIN change puts back the car
        # the old VIN named — no decode runs on undo.
        "vin",
        "fuel",
        "decoded",
        "enabled",
    ),
    # Never `api_key_encrypted`.
    "vehicle_settings": ("cadence",),
    "wish_price": (
        "wish_id",
        "price",
        "currency",
        "source",
        "note",
        "seen_on",
        "user_id",
        "seen_at",
    ),
    "scheduled_transaction": (
        "account_id",
        "amount",
        "payee_id",
        "category_id",
        "memo",
        "frequency",
        "start_date",
        "end_date",
        "second_day_of_month",
        "days_before_reminder",
        "transfer_account_id",
        "last_created_date",
        "next_occurrence_date",
        "import_id",
    ),
    # Child rows (groups/placements, selections) are hard-replaced on every
    # save, so update records carry them as bookkeeping dumps — see
    # `view_children_dump` and `filter_selection_dump`.
    "budget_view": ("name", "sort_order", "hide_unassigned"),
    "budget_filter": ("name", "sort_order"),
    "tag": ("name", "system_key", "color_slot"),
    # Bookkeeping-only records; empty so a stray snapshot() call is harmless.
    "category_tags": (),
    "payee_tags": (),
    "wishlist_item_tags": (),
    # Sync/reconcile bookkeeping (first_sync_complete, last_simplefin_sync_at,
    # simplefin_balance, last_reconciled_*) is deliberately absent: those are
    # not user edits, and undo must not roll them back as a side effect.
    "account": (
        "name",
        "account_type_id",
        "account_type",
        "on_budget",
        "counts_as_savings",
        "counts_toward_emergency_fund",
        "classification",
        "is_closed",
        "sort_order",
        "note",
        "simplefin_account_id",
        "simplefin_account_name",
        "simplefin_sync_enabled",
        "budget_start_date",
    ),
    "account_type": (
        "key",
        "label",
        "classification",
        "default_on_budget",
        "default_counts_as_savings",
        "description",
        "is_system",
        "sort_order",
    ),
    "reconciliation": (
        "account_id",
        "reconciled_at",
        "statement_balance",
        "cleared_balance",
        "adjustment_amount",
        "adjustment_transaction_id",
        "note",
    ),
    "transaction_match": (
        "synced_transaction_id",
        "manual_transaction_id",
        "confidence_score",
        "status",
    ),
    # `payload` is the whole JSONB plan document — JSON-safe by construction.
    "category_plan": ("name", "payload"),
    "budget": (
        "name",
        "currency_code",
        "number_format",
        "date_format",
        "time_format",
        "funding_day",
        "import_reviewed_at",
        # The history-mode switch, so ⌘Z puts a budget back on the figures it
        # had; db/invalidation clears the snapshot cache on the way back too.
        "history_mode",
    ),
    "guide_state": (),
    "guide_binding": (),
    "budget_member": ("role",),
    # A rotate's update record carries only `_degrees` bookkeeping — its
    # inverse is the complementary rotation, not a field restore.
    "attachment": (
        "transaction_id",
        "filename",
        "original_filename",
        "content_type",
        "file_size",
        "width",
        "height",
        "storage_path",
        "content_hash",
    ),
}


def view_children_dump(groups: Any, placements: Any) -> dict[str, Any]:
    """Bookkeeping dump of a view's groups and placements, canonically
    ordered so two dumps compare with ==. Group ids ride along because
    placements reference them; placement rows are identified by category
    (their own ids churn on every save)."""
    return {
        "_groups": sorted(
            ({"id": str(g.id), "name": g.name, "sort_order": g.sort_order} for g in groups),
            key=lambda g: g["id"],
        ),
        "_placements": sorted(
            (
                {
                    "category_id": str(p.category_id),
                    "group_id": str(p.group_id) if p.group_id else None,
                    "sort_order": p.sort_order,
                    "is_hidden": p.is_hidden,
                }
                for p in placements
            ),
            key=lambda p: p["category_id"],
        ),
    }


def filter_selection_dump(selections: Any, tag_selections: Any = ()) -> dict[str, Any]:
    """Bookkeeping dump of a filter's category and tag sets, sorted for ==."""
    return {
        "_category_ids": sorted(str(s.category_id) for s in selections),
        "_tag_ids": sorted(str(s.tag_id) for s in tag_selections),
    }


def binding_rows_dump(rows: Any) -> list[dict[str, Any]]:
    """Canonical dump of one Guide concept's binding rows, sorted for ==.
    Ids are left out — replace_concept reissues them on every save."""
    dumped = [
        {
            "mode": r.mode,
            "entity_type": r.entity_type,
            "entity_id": serialize_value(r.entity_id),
            "answer": r.answer,
            "amount": serialize_value(r.amount),
            "as_of": serialize_value(r.as_of),
            "note": r.note,
        }
        for r in rows
    ]
    return sorted(dumped, key=lambda d: tuple(str(d[k]) for k in sorted(d)))


#: The sources a bare ⌘Z may take back: the person's own acts. An import is
#: one — they picked the file and pressed Import. `system` (sync, scheduler)
#: and `ai` land in the background and keep their own undo surfaces, so a
#: run arriving between an edit and its ⌘Z is never what gets undone.
UNDO_KEY_SOURCES = ("manual", "import")


def source_for(created_via: str | None) -> str:
    """The change-log `source` a row's origin implies.

    `created_via` is where the row came from (domain: manual | import | ynab
    | sync | scheduled | projection | ai_receipt | ai_nl); `source` is who acted, as
    Activity renders it. One mapping, so a sync-created row can no longer be
    logged as a manual entry — which every one of them was, before this
    existed. A projected interest row is the app's own writing (`system`),
    so a bare ⌘Z never lands on one; it leaves with the payment's batch.
    """
    if created_via is None:
        return "manual"
    if created_via.startswith("ai"):
        return "ai"
    if created_via in FILE_IMPORT_ORIGINS:
        return "import"
    if created_via in ("sync", "scheduled", PROJECTION_ORIGIN):
        return "system"
    return "manual"


def serialize_value(value: Any) -> Any:
    if isinstance(value, uuid.UUID):
        return str(value)
    if isinstance(value, Decimal):
        return str(value)
    if isinstance(value, datetime.datetime | datetime.date):
        return value.isoformat()
    return value


def snapshot(entity_type: str, obj: Any) -> dict[str, Any]:
    """JSON-safe snapshot of an entity's restorable fields. `obj` may be an
    ORM instance or a plain dict (bulk-import rows); fields the object lacks
    are omitted (ORM rows always carry every column)."""
    fields = SNAPSHOT_FIELDS[entity_type]
    if isinstance(obj, dict):
        return {f: serialize_value(obj[f]) for f in fields if f in obj}
    return {f: serialize_value(getattr(obj, f)) for f in fields if hasattr(obj, f)}


def coerce_value(model: Any, field: str, value: Any) -> Any:
    """Convert a JSON snapshot value back to the column's Python type."""
    if model is Payee and field == "mapping_samples":
        # Snapshots recorded before the list migration hold the comma string;
        # the column is a non-null list now, so null reads as empty.
        return samples_from_legacy(value)
    if value is None:
        return None
    if field not in model.__table__.columns:
        # A snapshot recorded before a column was dropped (category_targets
        # .repeat_frequency) still names it; there is nothing to restore it
        # into. Callers skip such fields — see undo_service._restore_fields.
        return None
    col_type = model.__table__.columns[field].type
    type_name = type(col_type).__name__
    if type_name == "UUID":
        return uuid.UUID(value)
    if type_name == "Numeric":
        return Decimal(value)
    if type_name == "Date":
        return datetime.date.fromisoformat(value)
    if type_name == "DateTime":
        return datetime.datetime.fromisoformat(value)
    return value


def values_equal(a: Any, b: Any) -> bool:
    """Snapshot-value comparison tolerant of Decimal scale ('12.34' vs
    '12.3400') — DB round-trips normalize Numeric scale."""
    if a == b:
        return True
    if isinstance(a, str) and isinstance(b, str):
        try:
            return Decimal(a) == Decimal(b)
        except InvalidOperation:
            return False
    return False


def snapshots_match(current: dict[str, Any], recorded: dict[str, Any]) -> list[str]:
    """Fields where the entity's current state differs from the recorded
    snapshot (undo bookkeeping keys ignored). Empty list = clean.

    A key the recorded snapshot carries and the current one does not is a
    field the model no longer snapshots — a dropped column such as
    category_targets.repeat_frequency — and not an edit; `snapshot()` always
    emits every live field, so a missing key can mean nothing else. Without
    this every pre-migration record read as "edited since" and refused undo.
    """
    return [
        key
        for key, recorded_value in recorded.items()
        if not key.startswith("_")
        and key in current
        and not values_equal(current.get(key), recorded_value)
    ]


class ChangeRecorder:
    """Session-bound recorder. `batch()` groups every record made inside the
    outermost open batch under one batch_id, so compound operations (splits,
    transfers, bulk actions, merges) undo as a unit."""

    def __init__(self, session: AsyncSession) -> None:
        self.session = session
        self._batch_id: uuid.UUID | None = None
        # Who is acting. Stamped by the request-layer dependency factories
        # (where CurrentUser is in scope); worker/scheduler recorders leave it
        # None, which renders as the source ('AI', 'system') in the UI.
        self.actor_user_id: uuid.UUID | None = None
        # How many rows this recorder has written. A request reads it either
        # side of a mutation to learn whether anything was recorded — the only
        # reliable "did this change anything", since `_record_txn` and its
        # siblings already decline to record a no-op.
        self.recorded = 0

    @contextmanager
    def batch(self, batch_id: uuid.UUID | None = None):
        """Group everything recorded inside into one undo unit.

        `batch_id` joins an batch another recorder already opened. A compound
        operation that crosses services (a move that also drops a goal and
        archives an envelope — three recorders) would otherwise undo one
        keystroke at a time, which is how money and the envelope it came from
        could part company. Passing the id where the collaborator
        takes one is the same trick; this is for the ones that do not.
        """
        owner = self._batch_id is None
        if owner:
            self._batch_id = batch_id or new_uuid()
        try:
            yield self._batch_id
        finally:
            if owner:
                self._batch_id = None

    @property
    def current_batch_id(self) -> uuid.UUID | None:
        """The open batch, for handing to ANOTHER service's recorder so a
        compound operation that crosses services still undoes as one unit
        (batch_id is just a column — it does not care which recorder wrote
        the row). None outside a batch, which `record` treats as unbatched."""
        return self._batch_id

    async def record(
        self,
        *,
        budget_id: uuid.UUID,
        entity_type: str,
        entity_id: uuid.UUID,
        action: str,
        before: dict[str, Any] | None = None,
        after: dict[str, Any] | None = None,
        source: str = "manual",
        batch_id: uuid.UUID | None = None,
    ) -> ChangeLog:
        row = ChangeLog(
            id=new_uuid(),
            budget_id=budget_id,
            entity_type=entity_type,
            entity_id=entity_id,
            action=action,
            before=before,
            after=after,
            batch_id=batch_id if batch_id is not None else self._batch_id,
            source=source,
            user_id=self.actor_user_id,
        )
        self.session.add(row)
        self.recorded += 1
        return row
