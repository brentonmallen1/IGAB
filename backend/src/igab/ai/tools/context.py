"""What a tool is allowed to touch.

Built once per chat turn and handed to every handler. It carries the budget the
request is scoped to — never a model-supplied one — and the already-constructed
services, so a handler is a call and a shape, not a wiring exercise.
"""

import uuid
from dataclasses import dataclass
from datetime import date
from typing import TYPE_CHECKING

from igab.ai.tools.shape import TOOL_RESULT_MAX_CHARS

if TYPE_CHECKING:
    from sqlalchemy.ext.asyncio import AsyncSession

    from igab.guide.service import GuideService
    from igab.guide.wishlist_service import WishlistService
    from igab.repositories.account_repo import AccountRepository
    from igab.repositories.category_repo import CategoryRepository
    from igab.repositories.payee_repo import PayeeRepository
    from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
    from igab.repositories.target_repo import TargetRepository
    from igab.repositories.transaction_repo import TransactionRepository
    from igab.services.ai_actions import ActionService
    from igab.services.ai_memory import MemoryService
    from igab.services.budget_service import BudgetService
    from igab.services.liability_service import LiabilityService
    from igab.services.report_service import ReportService
    from igab.services.web_reader import WebReader


@dataclass
class ToolContext:
    """The budget, the clock, and the services a handler may delegate to."""

    budget_id: uuid.UUID
    #: The browser's date. Report methods take it as `today` and read the
    #: server's day without it (`services/report_day.py`), so pass it to every
    #: one; anything this layer resolves itself ("last month") must use it too.
    today: date
    session: "AsyncSession"
    reports: "ReportService"
    budgets: "BudgetService"
    guide: "GuideService"
    categories: "CategoryRepository"
    accounts: "AccountRepository"
    transactions: "TransactionRepository"
    payees: "PayeeRepository"
    liabilities: "LiabilityService"
    scheduled: "ScheduledTransactionRepository"
    wishlist: "WishlistService"
    targets: "TargetRepository"
    #: How large one result may be before it is summarized, sized from the
    #: context window this turn was given.
    result_max_chars: int = TOOL_RESULT_MAX_CHARS
    #: Proposing changes, for a chat turn where the household allows any.
    #: None everywhere else — the MCP endpoint in particular — and a tool that
    #: proposes a change answers "not available" without it.
    actions: "ActionService | None" = None
    #: Keeping and searching what the household told the assistant, for a
    #: chat turn with memory switched on. None everywhere else, the MCP
    #: endpoint included.
    memory: "MemoryService | None" = None
    #: Reading a page the person pasted a link to, for a chat turn where the
    #: household allows it and they have pasted one. None everywhere else,
    #: the MCP endpoint included.
    web: "WebReader | None" = None
    #: Who is asking, by the name the chat calls them, for a chat turn. Which
    #: envelopes are "my own" follows from it (`people.owns`). None on the
    #: MCP endpoint, which speaks for nobody in particular.
    asker: str | None = None
    #: The same person's user id, for a chat turn: whose priority a purchase
    #: would be measured against (`wishlist.priority_share`). None on MCP.
    asker_id: uuid.UUID | None = None
    #: What the person has said in the part of this chat still in play,
    #: oldest first: where a link they discussed is found. Empty on MCP.
    said: tuple[str, ...] = ()


async def build_tool_context(session, budget_id: uuid.UUID, today: date) -> ToolContext:
    """Build the services a tool may delegate to.

    Constructed directly rather than through the request's dependency graph,
    because the streaming path builds this against its own session — and now
    because the MCP endpoint has no request dependency graph at all.

    One builder for both doors. Two would be two lists of repositories to
    keep in step, and the one that fell behind would be the one where a tool
    quietly stopped working.
    """
    from igab.guide.service import GuideService
    from igab.guide.wishlist_service import WishlistService
    from igab.repositories.account_repo import AccountRepository
    from igab.repositories.category_repo import (
        CategoryRepository,
    )
    from igab.repositories.liability_repo import LiabilityRepository
    from igab.repositories.payee_repo import PayeeRepository
    from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
    from igab.repositories.target_repo import TargetRepository
    from igab.repositories.transaction_repo import TransactionRepository
    from igab.services.budget_service_factory import budget_service_for
    from igab.services.liability_service import LiabilityService
    from igab.services.report_service import ReportService

    category_repo = CategoryRepository(session)
    account_repo = AccountRepository(session)
    transaction_repo = TransactionRepository(session)
    budgets = budget_service_for(session)
    return ToolContext(
        budget_id=budget_id,
        today=today,
        session=session,
        reports=ReportService(session),
        # The one builder, so a lookup reads the budget the way the grid and a
        # confirmed change do — import anchor included.
        budgets=budgets,
        guide=GuideService(session),
        categories=category_repo,
        accounts=account_repo,
        transactions=transaction_repo,
        payees=PayeeRepository(session),
        liabilities=LiabilityService(
            LiabilityRepository(session), account_repo, category_repo, transaction_repo
        ),
        scheduled=ScheduledTransactionRepository(session),
        # On the same budget service, so the envelope a wish names reads the
        # balances the month lookup returns.
        wishlist=WishlistService(session, budget_service=budgets),
        targets=TargetRepository(session),
    )
