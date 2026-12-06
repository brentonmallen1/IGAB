"""Dev CLI: generate a sample budget for an existing user, bypassing auth.

    PYTHONPATH=src uv run python -m igab.sample_budget --email you@example.com

Wired up as `just sample-budget <email>`. `--member other@example.com` shares
the budget with another existing account before it is filled, so the
wishlist's second person's wants are theirs rather than the household's.
"""

import argparse
import asyncio
import sys
from collections.abc import Sequence

from sqlalchemy import select

from igab.db.models import Budget, BudgetMember, User
from igab.db.session import AsyncSessionLocal
from igab.repositories.account_repo import AccountRepository
from igab.repositories.category_repo import (
    BudgetAssignmentRepository,
    CategoryGroupRepository,
    CategoryRepository,
)
from igab.repositories.liability_repo import LiabilityRepository
from igab.repositories.payee_repo import PayeeRepository
from igab.repositories.reconciliation_repo import ReconciliationRepository
from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
from igab.repositories.tag_repo import TagRepository, seed_system_tags
from igab.repositories.target_repo import TargetRepository
from igab.repositories.transaction_repo import TransactionRepository
from igab.sample_budget.generator import SampleBudgetGenerator, SampleResult
from igab.services.account_type_service import ensure_account_types_seeded


async def create_sample_budget_for_user(
    user: User,
    name: str,
    session,
    tier: str = "starter",
    members: Sequence[User] = (),
) -> SampleResult:
    budget = Budget(user_id=user.id, name=name)
    session.add(budget)
    await session.flush()
    # Membership is the authorization source of truth (see _grant_owner in
    # api/v1/budgets.py) — without this row the budget is invisible to its owner.
    session.add(BudgetMember(budget_id=budget.id, user_id=user.id, role="owner"))
    for member in members:
        session.add(BudgetMember(budget_id=budget.id, user_id=member.id, role="member"))
    await session.flush()
    await session.refresh(budget)
    await seed_system_tags(session, budget.id)
    await ensure_account_types_seeded(session, budget.id)

    generator = SampleBudgetGenerator(
        session,
        budget.id,
        account_repo=AccountRepository(session),
        category_group_repo=CategoryGroupRepository(session),
        category_repo=CategoryRepository(session),
        payee_repo=PayeeRepository(session),
        transaction_repo=TransactionRepository(session),
        assignment_repo=BudgetAssignmentRepository(session),
        tag_repo=TagRepository(session),
        target_repo=TargetRepository(session),
        scheduled_repo=ScheduledTransactionRepository(session),
        reconciliation_repo=ReconciliationRepository(session),
        liability_repo=LiabilityRepository(session),
        tier=tier,
    )
    return await generator.generate()


async def _main() -> int:
    parser = argparse.ArgumentParser(description="Generate a sample budget")
    parser.add_argument("--email", required=True, help="Email of the owning user")
    parser.add_argument("--name", default="Sample Budget", help="Name for the new budget")
    parser.add_argument(
        "--tier",
        choices=("starter", "full"),
        default="starter",
        help="starter = quick demo; full = complex household superset",
    )
    parser.add_argument(
        "--member",
        action="append",
        default=[],
        help="Email of another existing account to share the budget with (repeatable)",
    )
    args = parser.parse_args()

    async with AsyncSessionLocal() as session:
        result = await session.execute(select(User).where(User.email == args.email))
        user = result.scalar_one_or_none()
        if user is None:
            print(f"No user with email {args.email}", file=sys.stderr)
            return 1

        members = []
        for email in args.member:
            found = await session.execute(select(User).where(User.email == email))
            member = found.scalar_one_or_none()
            if member is None:
                print(f"No user with email {email}", file=sys.stderr)
                return 1
            members.append(member)

        existing = await session.execute(
            select(Budget).where(Budget.user_id == user.id, Budget.name == args.name)
        )
        if existing.scalar_one_or_none() is not None:
            print(f"Budget '{args.name}' already exists — pick another --name", file=sys.stderr)
            return 1

        counts = await create_sample_budget_for_user(
            user, args.name, session, tier=args.tier, members=members
        )
        await session.commit()

    print(f"Created '{args.name}':")
    for field_name, value in vars(counts).items():
        print(f"  {field_name}: {value}")
    return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(_main()))
