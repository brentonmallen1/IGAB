"""Which houses have their value read online — one predicate.

The scheduled run and the settings' monthly-cost estimate both ask "which
houses would a check read". They were spelled twice and disagreed: the cost
estimate left out `asset_type`, so a house whose type was changed after it
got an address was counted in the cost and never checked.
"""

from sqlalchemy import ColumnElement, and_

from igab.db.models import Asset, PropertyProfile

#: A live property with tracking on. Join `PropertyProfile` to `Asset` first.
IS_TRACKED_HOUSE: ColumnElement[bool] = and_(
    Asset.is_deleted == False,  # noqa: E712
    Asset.asset_type == "property",
    PropertyProfile.enabled == True,  # noqa: E712
)
