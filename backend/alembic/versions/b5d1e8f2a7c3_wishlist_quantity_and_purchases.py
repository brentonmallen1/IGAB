"""Wishlist items say how many are wanted; a purchase can take some of them.

`wishlist_items`:

- `quantity`, how many are wanted (or, on a bought row, how many that
  purchase took). Every existing item is one. `price` stays the price of one.
- `bought_from_id`: on a bought row split off a wanted item by a partial
  purchase, the item it came off. SET NULL when that item goes.
- `transaction_id`: the register transaction a purchase was, when the person
  linked one. It only points — the transaction is never written — and SET
  NULL when the transaction goes, so the purchase stays, unlinked.

Revision ID: b5d1e8f2a7c3
Revises: a9e3c5d17f42
Create Date: 2026-12-07
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

revision: str = "b5d1e8f2a7c3"
down_revision: str | Sequence[str] | None = "a9e3c5d17f42"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "wishlist_items",
        sa.Column("quantity", sa.Integer(), nullable=False, server_default="1"),
    )
    op.create_check_constraint("ck_wishlist_quantity_positive", "wishlist_items", "quantity >= 1")
    op.add_column(
        "wishlist_items",
        sa.Column(
            "bought_from_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("wishlist_items.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_wishlist_items_bought_from_id", "wishlist_items", ["bought_from_id"])
    op.add_column(
        "wishlist_items",
        sa.Column(
            "transaction_id",
            postgresql.UUID(as_uuid=True),
            sa.ForeignKey("transactions.id", ondelete="SET NULL"),
            nullable=True,
        ),
    )
    op.create_index("ix_wishlist_items_transaction_id", "wishlist_items", ["transaction_id"])


def downgrade() -> None:
    op.drop_index("ix_wishlist_items_transaction_id", table_name="wishlist_items")
    op.drop_column("wishlist_items", "transaction_id")
    op.drop_index("ix_wishlist_items_bought_from_id", table_name="wishlist_items")
    op.drop_column("wishlist_items", "bought_from_id")
    op.drop_constraint("ck_wishlist_quantity_positive", "wishlist_items", type_="check")
    op.drop_column("wishlist_items", "quantity")
