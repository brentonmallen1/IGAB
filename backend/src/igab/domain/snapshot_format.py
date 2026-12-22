"""The on-disk shape of a budget snapshot, and the rules for reading one back.

A snapshot is an ``.igab.zip``: a manifest plus one NDJSON member per table.

    manifest.json
    tables/accounts.ndjson
    tables/transactions.ndjson
    …

Zip, because the manifest reads **without touching a data row** — which is what
makes "validate before mutating anything" cheap, and what an inspect endpoint
serves from; because per-table members decouple write order from read order;
because attachment bytes can drop in later as ``attachments/…`` with no format
change; and because single-line rows stream in both directions at O(one row)
memory, which a single JSON document cannot.

This module is pure: it knows the format, the codec and the compatibility
rules, and it never opens a file or a session. The service around it does the
I/O, so every branch here is a one-line test.

**Money is encoded as a string, never a float.** A snapshot is a file someone
restores a year later; ``0.1 + 0.2`` is not a risk worth taking with a ledger,
and the client already reads canonical decimal strings through
``parseApiDecimal``.

**An unhandled column type raises.** Falling back to ``str()`` would write a
value nothing can read back, and it would do it silently — which is how a
restore discovers, a year later, that one column has been prose all along.
"""

import json
from collections.abc import Mapping, Sequence
from dataclasses import dataclass, field
from datetime import date, datetime
from decimal import Decimal
from types import MappingProxyType
from typing import Any
from uuid import UUID

from sqlalchemy import (
    BigInteger,
    Boolean,
    Column,
    Date,
    DateTime,
    Float,
    Integer,
    MetaData,
    Numeric,
    String,
    Table,
    Text,
)
from sqlalchemy.dialects.postgresql import JSONB
from sqlalchemy.dialects.postgresql import UUID as PG_UUID

from igab.db.budget_scope import budget_tables
from igab.db.models import Base
from igab.domain.price_seen import HAND

FORMAT = "igab.budget-snapshot"
VERSION = 1
MIN_SUPPORTED_VERSION = 1

#: The one member every snapshot has, readable without touching a data row.
MANIFEST_MEMBER = "manifest.json"


def is_snapshot_manifest(raw: bytes | None) -> bool:
    """Whether a zip's ``manifest.json`` bytes declare THIS format.

    The one spelling of "is this file ours": the unified import preview uses
    it to pick a reader, and the YNAB parser uses it to say "wrong importer"
    instead of "no Register CSV". Neither the filename nor the member's mere
    presence can answer it — a browser's duplicate-download rename
    ("… (1).zip") strips any suffix convention, and the YNAB-shaped export
    writes a ``manifest.json`` too (saying ``igab.budget-export``). The
    ``format`` field is the discriminator.
    """
    if raw is None:
        return False
    try:
        data = json.loads(raw)
    except (ValueError, UnicodeDecodeError):
        return False
    return isinstance(data, dict) and data.get("format") == FORMAT


#: The one hard floor on age, and the only one. Snapshots exported before this
#: migration carry account_type values whose *meaning* changed — 'loan' became
#: mortgage / auto_loan / student_loan — so their rows would import cleanly and
#: describe the wrong thing, which is worse than refusing.
#:
#: Nothing else is a hard gate. Refusing on any revision mismatch would make it
#: impossible to restore last month's backup, which is the entire point of
#: having one; a blunt gate is a rule people learn to defeat.
MIN_SUPPORTED_REVISION = "d2e6a9c53b71"

#: Budget-owned tables a snapshot deliberately leaves behind, each with the
#: reason. Data rather than prose, because "why isn't X in my backup?" is a
#: question this feature will be asked for as long as it exists.
SNAPSHOT_OMITTED: Mapping[str, str] = MappingProxyType(
    {
        "budget_members": "Membership is authorization. Carrying it would "
        "grant the exporter's collaborators access to the importer's budget.",
        "change_log": "Undo history. seq is an Identity column, user_id may "
        "name nobody on this installation, and before/after are JSONB full of "
        "ids no remapper can reach without a second copy of the field list. "
        "Undoing across a restore is meaningless anyway.",
        "ai_jobs": "A work queue whose payloads embed staged file paths under ATTACHMENTS_DIR.",
        "ai_job_views": "Rides out with its job (ai_jobs), and names the "
        "receipt's attachments, which are not in the file either.",
        "category_month_snapshots": "Derived cache. Rebuilt from transactions "
        "and assignments on the first read after import.",
        "budget_snapshot_meta": "The validity flag for that cache. Carrying it "
        "would declare a freshly imported budget's cache valid when no cache "
        "has been computed.",
        "transaction_attachments": "The bytes are not in the file, and "
        "storage_path embeds the source transaction id.",
        "ai_conversations": "Chat transcripts. Free prose the user typed about "
        "their own accounts, employers and institutions, which a snapshot "
        "would carry into whoever they hand the file to. Kept out of clones "
        "for the same reason -- a duplicate budget is a fresh start, not a "
        "copy of what someone asked the assistant.",
        "ai_messages": "Rides out with its conversation, and carries the "
        "verbatim prompts and model answers besides.",
        "ai_actions": "Rides out with its conversation: what the assistant "
        "proposed changing there, and what became of each proposal.",
        "wishlist_mark_seen": "When each person last opened a wishlist item, "
        "which only clears their menu dot. A read receipt naming people who may "
        "not be on the installation it lands in; without it a reached mark "
        "shows its dot again once, which is the honest default.",
        "ai_memories": "What the household told the assistant to keep: their "
        "plans and the purchases they weighed, in their own words. Personal "
        "prose, kept out of a snapshot and of a clone for the reason the "
        "conversations are.",
        "ai_calls": "The model-call log. A record of what this installation "
        "did, not a part of the budget, and it is what retention prunes.",
        "ai_call_payloads": "Whole prompts and whole model responses, with the "
        "budget's real figures and payee names rendered into them.",
        "sync_runs": "The bank-sync log. A record of what this installation "
        "did, not part of the budget, and what retention prunes. Carrying it "
        'would also restore stale findings as live ones: a months-old "this '
        'account no longer matches the bank" would badge a link that was '
        "fixed long ago.",
        "sync_run_accounts": "Rides out with its run, and names the bank's own "
        "account strings besides.",
        "simplefin_connections": "The budget's bank connections. Each holds "
        "an encrypted access URL: a credential, and the file is something the "
        "person hands to someone else. It could not be used elsewhere anyway "
        "-- it is encrypted with this installation's key -- and a duplicate "
        "budget syncing through its source's connection would have one feed "
        "writing the same rows into both. A restore leaves the budget's own "
        "connections standing (PRESERVED_ON_RESTORE).",
        "property_valuation_settings": "The budget's RealtyAPI key, cadence and "
        "sites. The key is a credential, and the file is something the person "
        "hands to someone else -- encrypted with this installation's key, it "
        "could not be read elsewhere anyway. A restore in place leaves the "
        "budget's own settings standing (PRESERVED_ON_RESTORE); a copy starts "
        "from the defaults and the server's REALTY_API_KEY.",
        "vehicle_valuation_settings": "The budget's CarAPI key and cadence, "
        "left behind for the RealtyAPI settings' reason: the key is a "
        "credential. A restore in place leaves them standing "
        "(PRESERVED_ON_RESTORE); a copy starts from the defaults and the "
        "server's CAR_API_KEY.",
        "api_key_budgets": "Which read-only keys may reach this budget. "
        "Authorization, like budget_members: carrying it would point the "
        "exporter's assistant keys at the importer's budget. The key itself "
        "lives on the other side of the join and is not budget data at all.",
    }
)

#: Columns forced to a fixed value when a snapshot lands in a **different**
#: budget than it left. A duplicate has never been connected to a bank, and two
#: Accounts sharing a simplefin_account_id means one sync writes the same rows
#: into both budgets.
#:
#: Applied at import and never at export: doing it on export would be simpler
#: and wrong, because restore-in-place would then silently break a working bank
#: link. "Don't fight over the same feed" is a property of *duplication*.
#:
#: Row-level sync_id / sync_source are deliberately kept — they are ledger
#: provenance scoped by account_id, so uq_transactions_account_sync_id cannot
#: collide across budgets, and keeping them means deduplication still works if
#: the copy is later linked to the same bank.
REDACT_ON_NEW_BUDGET: Mapping[tuple[str, str], Any] = MappingProxyType(
    {
        ("accounts", "simplefin_account_id"): None,
        ("accounts", "simplefin_account_name"): None,
        # Which connection served it. The copy has no connections at all.
        ("accounts", "simplefin_connection_id"): None,
        # The bridge's institution behind it — the same link the copy lacks.
        ("accounts", "simplefin_conn_ref"): None,
        ("accounts", "simplefin_balance"): None,
        ("accounts", "simplefin_balance_date"): None,
        # The remembered sign frame is a fact about an institution reached
        # through a link the copy does not have. Kept, it would apply one
        # bank's convention to whatever the copy is later linked to — and a
        # wrongly remembered frame inverts every amount it touches.
        ("accounts", "simplefin_sign_frame"): None,
        ("accounts", "last_simplefin_sync_at"): None,
        # Back to the schema default rather than to False: the copy is not
        # connected to anything, so the source's paused/enabled preference
        # says nothing about it, and a later link should behave normally.
        ("accounts", "simplefin_sync_enabled"): True,
        ("accounts", "first_sync_complete"): False,
        # A copy reading the same house would bill the same RealtyAPI account
        # twice for one figure. Tracking is switched back on by a person, in
        # the copy, if they want it there.
        ("property_profiles", "enabled"): False,
        # The same for a car: one CarAPI allowance, spent once per figure.
        ("vehicle_profiles", "enabled"): False,
    }
)


#: Columns of a carried table whose value a snapshot leaves behind, each with
#: the reason. Written as null and read back as null whatever a file says.
#:
#: A wishlist item's picture follows the receipts' rule (`AttachmentSummary`):
#: the bytes are not in the file, so the path to them is not either. Carried,
#: a duplicate would share the source's file (and lose it when the source
#: replaced its picture and the sweep let the old one go), and a hand-edited
#: file could point the column at any file under ATTACHMENTS_DIR. A restore
#: in place puts back the pictures of the items that come back, as it does a
#: transaction's receipts (`budget_snapshot._reattach_pictures`).
NOT_CARRIED_COLUMNS: Mapping[tuple[str, str], str] = MappingProxyType(
    {
        ("wishlist_items", "picture_path"): "The picture's bytes are not in the "
        "file, and the path names the source item's own folder.",
        # A price entered by hand never has a picture; a file that says one
        # does could otherwise point the column at any file it liked.
        ("page_snapshots", "screenshot_path"): "Only a page's reading has a "
        "picture, and those are not carried (PARTLY_CARRIED).",
    }
)


#: Carried tables of which only some rows travel, each with the reason. The
#: rule itself is `carries_row`, asked of every row on the way out and again
#: on the way in, so a hand-assembled file cannot bring back what an export
#: never writes.
#:
#: A price someone entered by hand is the household's own record — they saw
#: it in a shop or a flyer, and nothing can read it again — so it travels,
#: and lands on its item by the item's new id like any other reference. A
#: page's reading does not: its picture is a file the snapshot does not
#: carry, a page is read again in a second, and the readings are kept by link
#: rather than by item, as this installation's record of what pages said.
PARTLY_CARRIED: Mapping[str, str] = MappingProxyType(
    {
        "page_snapshots": "Only prices entered by hand travel. A page's "
        "reading stays behind: its picture is a file the snapshot does not "
        "carry, and the page can be read again in a second.",
    }
)


def carries_row(table_name: str, row: Mapping[str, Any]) -> bool:
    """Whether one row of a carried table travels (`PARTLY_CARRIED`)."""
    if table_name == "page_snapshots":
        return row.get("source") == HAND
    return True


def blank_not_carried(table_name: str, row: dict[str, Any]) -> dict[str, Any]:
    """`row` with every `NOT_CARRIED_COLUMNS` value of its table nulled."""
    for (table, column), _ in NOT_CARRIED_COLUMNS.items():
        if table == table_name and column in row:
            row[column] = None
    return row


@dataclass(frozen=True)
class AttachmentSummary:
    """What happened to receipts. Attachments are excluded in v1 and the file
    says so out loud, so the UI can tell someone *before* they restore.

    This is a correctness rule, not a size optimisation. AttachmentService
    writes ``YYYY/MM/DD/<transaction_id>/<file>.webp`` and its delete unlinks
    the file. Import the rows without the bytes and two transactions share one
    path — delete either and a receipt vanishes from the other budget. v2 adds
    ``attachments/<new_txn_id>/<file>`` to the zip and rewrites storage_path on
    insert; that is the only correct shape.
    """

    included: bool = False
    omitted_count: int = 0


@dataclass(frozen=True)
class SnapshotManifest:
    """Everything needed to decide whether a file can be read, without
    reading a single data row."""

    format: str
    format_version: int
    alembic_revision: str
    app_version: str
    exported_at: str
    source_budget_id: str
    budget_name: str
    #: table -> columns AS EXPORTED. The compatibility check diffs this
    #: against live metadata; it is not decoration.
    columns: Mapping[str, Sequence[str]] = field(default_factory=dict)
    row_counts: Mapping[str, int] = field(default_factory=dict)
    omitted_tables: Mapping[str, str] = field(default_factory=dict)
    attachments: AttachmentSummary = field(default_factory=AttachmentSummary)

    def to_dict(self) -> dict[str, Any]:
        return {
            "format": self.format,
            "format_version": self.format_version,
            "alembic_revision": self.alembic_revision,
            "app_version": self.app_version,
            "exported_at": self.exported_at,
            "source_budget_id": self.source_budget_id,
            "budget_name": self.budget_name,
            "columns": {t: list(c) for t, c in self.columns.items()},
            "row_counts": dict(self.row_counts),
            "omitted_tables": dict(self.omitted_tables),
            "attachments": {
                "included": self.attachments.included,
                "omitted_count": self.attachments.omitted_count,
            },
        }

    @classmethod
    def from_dict(cls, raw: Mapping[str, Any]) -> "SnapshotManifest":
        attachments = raw.get("attachments") or {}
        return cls(
            format=str(raw.get("format", "")),
            format_version=int(raw.get("format_version", 0)),
            alembic_revision=str(raw.get("alembic_revision", "")),
            app_version=str(raw.get("app_version", "")),
            exported_at=str(raw.get("exported_at", "")),
            source_budget_id=str(raw.get("source_budget_id", "")),
            budget_name=str(raw.get("budget_name", "")),
            columns={t: list(c) for t, c in (raw.get("columns") or {}).items()},
            row_counts=dict(raw.get("row_counts") or {}),
            omitted_tables=dict(raw.get("omitted_tables") or {}),
            attachments=AttachmentSummary(
                included=bool(attachments.get("included", False)),
                omitted_count=int(attachments.get("omitted_count", 0)),
            ),
        )


def carried_tables(metadata: MetaData = Base.metadata) -> tuple[Table, ...]:
    """The budget's tables a snapshot actually writes, in insert order."""
    return tuple(t for t in budget_tables(metadata) if t.name not in SNAPSHOT_OMITTED)


def exported_columns(table: Table) -> tuple[str, ...]:
    """Column names written for one table, in schema order."""
    return tuple(column.name for column in table.columns)


# ─── Codec ────────────────────────────────────────────────────────────────────


class UnsupportedColumnType(TypeError):
    """A column whose type this format has no encoding for.

    Raised rather than falling back to ``str()``: a value written by a fallback
    is a value nothing can read back, and nothing would have said so.
    """


def column_kind(column: Column[Any]) -> str:
    """Which of the codec's encodings this column uses."""
    type_ = column.type
    # JSONB before the scalar checks: it is not a String, but a dialect type
    # that must pass through untouched.
    if isinstance(type_, JSONB):
        return "json"
    if isinstance(type_, PG_UUID):
        return "uuid"
    if isinstance(type_, Numeric) and not isinstance(type_, Float):
        return "decimal"
    if isinstance(type_, DateTime):
        return "datetime"
    if isinstance(type_, Date):
        return "date"
    if isinstance(type_, Boolean):
        return "bool"
    if isinstance(type_, (BigInteger, Integer)):
        return "int"
    if isinstance(type_, Float):
        return "float"
    if isinstance(type_, (String, Text)):
        return "str"
    raise UnsupportedColumnType(
        f"{column.table.name}.{column.name} is {type(type_).__name__}, which "
        f"snapshot_format has no encoding for. Add one here and to "
        f"test_snapshot_format, rather than letting it be written as prose."
    )


def encode_value(column: Column[Any], value: Any) -> Any:
    """One column value, as it is written to NDJSON."""
    kind = column_kind(column)
    if value is None:
        return None
    if kind == "uuid":
        return str(value)
    if kind == "decimal":
        # str(), not float(): Decimal("100.0000") must come back with its
        # scale intact, and money must never round-trip through binary.
        return str(value)
    if kind in ("date", "datetime"):
        return value.isoformat()
    if kind == "json":
        return value
    if kind == "bool":
        return bool(value)
    if kind == "int":
        return int(value)
    if kind == "float":
        return float(value)
    return str(value)


def decode_value(column: Column[Any], value: Any) -> Any:
    """The inverse of :func:`encode_value`, for one column value."""
    kind = column_kind(column)
    if value is None:
        return None
    if kind == "uuid":
        return value if isinstance(value, UUID) else UUID(str(value))
    if kind == "decimal":
        return value if isinstance(value, Decimal) else Decimal(str(value))
    if kind == "datetime":
        return value if isinstance(value, datetime) else datetime.fromisoformat(str(value))
    if kind == "date":
        if isinstance(value, datetime):
            return value.date()
        return value if isinstance(value, date) else date.fromisoformat(str(value))
    if kind == "json":
        return value
    if kind == "bool":
        return bool(value)
    if kind == "int":
        return int(value)
    if kind == "float":
        return float(value)
    return str(value)


def encode_row(table: Table, row: Mapping[str, Any]) -> dict[str, Any]:
    return {c.name: encode_value(c, row.get(c.name)) for c in table.columns}


def decode_row(table: Table, row: Mapping[str, Any]) -> dict[str, Any]:
    """Decode the columns the file actually carries.

    Columns missing from ``row`` are left out rather than defaulted to None —
    a column added since the export must take its schema default, not a null
    that would fail a NOT NULL constraint the compatibility check already
    cleared.
    """
    return {c.name: decode_value(c, row[c.name]) for c in table.columns if c.name in row}


# ─── Compatibility ────────────────────────────────────────────────────────────


@dataclass(frozen=True)
class Compatibility:
    """Whether a file can be read, and what will be lost if it is."""

    refusals: tuple[str, ...] = ()
    warnings: tuple[str, ...] = ()
    #: table -> columns present in the file and gone from the schema
    dropped_columns: Mapping[str, tuple[str, ...]] = field(default_factory=dict)

    @property
    def ok(self) -> bool:
        return not self.refusals


def check_compatibility(
    manifest: SnapshotManifest,
    metadata: MetaData = Base.metadata,
    *,
    current_revision: str = "",
    revision_history: Sequence[str] = (),
) -> Compatibility:
    """Reconcile a file against the live schema.

    Real reconciliation, not a version equality check: what matters is whether
    every column this schema *requires* is in the file, not whether the two
    were built by the same migration.

    ``revision_history`` is the running app's revisions, oldest first, as the
    caller reads them from the migration scripts. Given it, a file older than
    :data:`MIN_SUPPORTED_REVISION` is refused. Without it the age of a revision
    cannot be known, so only equality is reported — as a warning.
    """
    refusals: list[str] = []
    warnings: list[str] = []
    dropped: dict[str, tuple[str, ...]] = {}

    if manifest.format != FORMAT:
        refusals.append(f"This is not an IGAB budget snapshot (it says {manifest.format!r}).")
        return Compatibility(tuple(refusals), tuple(warnings), dropped)

    if not MIN_SUPPORTED_VERSION <= manifest.format_version <= VERSION:
        refusals.append(
            f"Snapshot format v{manifest.format_version} cannot be read by this "
            f"version of IGAB, which reads v{MIN_SUPPORTED_VERSION}–v{VERSION}."
        )
        return Compatibility(tuple(refusals), tuple(warnings), dropped)

    refusals.extend(_revision_refusals(manifest, revision_history))
    warnings.extend(_revision_warnings(manifest, current_revision, revision_history))

    live = {table.name: table for table in carried_tables(metadata)}

    for table_name in manifest.columns:
        if table_name not in live:
            warnings.append(
                f"The file carries {table_name}, which this version of IGAB no "
                f"longer stores. Its rows will be skipped."
            )

    for name, table in live.items():
        if name not in manifest.columns:
            warnings.append(
                f"The file predates the {name} table, so the imported budget "
                f"will have none of those rows."
            )
            continue

        in_file = set(manifest.columns[name])
        in_schema = {column.name for column in table.columns}

        gone = tuple(sorted(in_file - in_schema))
        if gone:
            dropped[name] = gone
            warnings.append(f"{name}: {', '.join(gone)} no longer exist and will be dropped.")

        for column in table.columns:
            if column.name in in_file:
                continue
            if column.nullable or column.default is not None or column.server_default is not None:
                continue
            refusals.append(
                f"{name}.{column.name} is required and the file does not carry "
                f"it. This snapshot is too old to import into this version of "
                f"IGAB."
            )

    return Compatibility(tuple(refusals), tuple(warnings), dropped)


def predates_revision(file_revision: str, revision: str, revision_history: Sequence[str]) -> bool:
    """Whether a file exported at `file_revision` was taken before `revision`.

    False whenever age cannot be known — no history, or either revision not in
    it (a file from a newer IGAB) — so a caller acting on "older" never acts on
    a guess.
    """
    if file_revision not in revision_history or revision not in revision_history:
        return False
    return revision_history.index(file_revision) < revision_history.index(revision)


def _revision_refusals(manifest: SnapshotManifest, revision_history: Sequence[str]) -> list[str]:
    if not predates_revision(manifest.alembic_revision, MIN_SUPPORTED_REVISION, revision_history):
        return []
    return [
        f"This snapshot predates migration {MIN_SUPPORTED_REVISION}, which "
        f"changed what an account type means. Its accounts would import "
        f"cleanly and describe the wrong thing."
    ]


def _revision_warnings(
    manifest: SnapshotManifest, current_revision: str, revision_history: Sequence[str]
) -> list[str]:
    if not manifest.alembic_revision:
        return ["The file does not say which schema version produced it."]
    if revision_history and manifest.alembic_revision not in revision_history:
        return [
            f"Schema version {manifest.alembic_revision} is not one this "
            f"installation knows — the file may come from a newer IGAB."
        ]
    if current_revision and manifest.alembic_revision != current_revision:
        return [
            f"The file was exported at schema version "
            f"{manifest.alembic_revision}; this installation is at "
            f"{current_revision}. Columns are reconciled individually, so this "
            f"is usually fine."
        ]
    return []
