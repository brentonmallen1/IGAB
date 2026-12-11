"""Which houses and cars have their value read online — one predicate each.

The scheduled run and the settings' monthly-cost estimate both ask "which
houses would a check read". They were spelled twice and disagreed: the cost
estimate left out `asset_type`, so a house whose type was changed after it
got an address was counted in the cost and never checked.
"""

from sqlalchemy import ColumnElement, and_, exists, or_, select

from igab.db.models import Asset, PropertyProfile, VehicleProfile

#: A live property with tracking on. Join `PropertyProfile` to `Asset` first.
IS_TRACKED_HOUSE: ColumnElement[bool] = and_(
    Asset.is_deleted == False,  # noqa: E712
    Asset.asset_type == "property",
    PropertyProfile.enabled == True,  # noqa: E712
)


#: A live vehicle with tracking on. Join `VehicleProfile` to `Asset` first.
IS_TRACKED_CAR: ColumnElement[bool] = and_(
    Asset.is_deleted == False,  # noqa: E712
    Asset.asset_type == "vehicle",
    VehicleProfile.enabled == True,  # noqa: E712
)


#: Whether this asset's value is read online — a tracked house or a tracked
#: car. Correlated on `Asset`, for `with_expression` on a plain asset query.
#: Built from the two predicates above, so "which assets a run would check"
#: and "which assets the sidebar says are valued online" are one answer. The
#: sidebar said "Manually valued" on every asset before this was served.
IS_VALUED_ONLINE: ColumnElement[bool] = or_(
    exists(
        select(1)
        .select_from(PropertyProfile)
        .where(PropertyProfile.asset_id == Asset.id, IS_TRACKED_HOUSE)
    ),
    exists(
        select(1)
        .select_from(VehicleProfile)
        .where(VehicleProfile.asset_id == Asset.id, IS_TRACKED_CAR)
    ),
)
