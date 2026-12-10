from fastapi import APIRouter

from igab.api.route import CommitRoute
from igab.api.v1 import (
    account_types,
    accounts,
    ai,
    ai_actions,
    ai_chat,
    ai_jobs,
    ai_memory,
    api_keys,
    assets,
    attachments,
    auth,
    backups,
    budget_filters,
    budget_members,
    budget_snapshots,
    budget_views,
    budgets,
    card_endings,
    categories,
    category_plans,
    changes,
    credit_scores,
    emergency_fund,
    guide,
    imports,
    liabilities,
    page_readings,
    property_valuations,
    reconciliation,
    reports,
    scheduled_transactions,
    settings,
    simplefin,
    system,
    tags,
    transactions,
    users,
    vehicle_valuations,
    wishlist,
)

api_router = APIRouter(route_class=CommitRoute)

api_router.include_router(auth.router, prefix="/auth", tags=["auth"])
api_router.include_router(users.router, tags=["users"])
api_router.include_router(budget_members.router, tags=["budget-members"])
api_router.include_router(budgets.router, tags=["budgets"])
api_router.include_router(accounts.router, tags=["accounts"])
api_router.include_router(assets.router, tags=["assets"])
api_router.include_router(property_valuations.router, tags=["property-valuations"])
api_router.include_router(vehicle_valuations.router, tags=["vehicle-valuations"])
api_router.include_router(account_types.router, tags=["account-types"])
api_router.include_router(categories.router, tags=["categories"])
api_router.include_router(category_plans.router, tags=["category-plans"])
api_router.include_router(changes.router, tags=["changes"])
api_router.include_router(transactions.router, tags=["transactions"])
api_router.include_router(imports.router, tags=["imports"])
api_router.include_router(settings.router, tags=["settings"])
api_router.include_router(system.router, tags=["system"])
api_router.include_router(backups.router, tags=["backups"])
api_router.include_router(api_keys.router, tags=["api-keys"])
api_router.include_router(reports.router, tags=["reports"])
api_router.include_router(guide.router, tags=["guide"])
api_router.include_router(emergency_fund.router, tags=["emergency-fund"])
api_router.include_router(wishlist.router, tags=["wishlist"])
api_router.include_router(page_readings.router, tags=["wishlist"])
api_router.include_router(ai.router, tags=["ai"])
api_router.include_router(ai_jobs.router, tags=["ai-jobs"])
api_router.include_router(ai_chat.router, tags=["ai-chat"])
api_router.include_router(ai_actions.router, tags=["ai-chat"])
api_router.include_router(ai_memory.router, tags=["ai-chat"])
api_router.include_router(simplefin.router, tags=["simplefin"])
api_router.include_router(scheduled_transactions.router, tags=["scheduled-transactions"])
api_router.include_router(reconciliation.router, tags=["reconciliation"])
api_router.include_router(budget_filters.router, tags=["budget-filters"])
api_router.include_router(budget_views.router, tags=["budget-views"])
api_router.include_router(budget_snapshots.router, tags=["budget-snapshots"])
api_router.include_router(attachments.router, tags=["attachments"])
api_router.include_router(tags.router, tags=["tags"])
api_router.include_router(liabilities.router, tags=["liabilities"])
api_router.include_router(credit_scores.router, tags=["credit-scores"])
api_router.include_router(card_endings.router, tags=["card-endings"])
