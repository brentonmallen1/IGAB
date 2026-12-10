"""Whether a paid check may spend: the credit rule both valuation services
(RealtyAPI for houses, CarAPI for cars) obey.

**Credits are not spent blind, and never past the quota.** A check that the
last-seen balance cannot cover is refused before a request is made. The
household chose this over paying overage on a plan that allows it
(2026-12-09): a check that would overspend waits for the renewal instead.

**A balance is believed until it may have renewed.** When the service says
when its quota resets, until then; otherwise for `TRUSTED_FOR` after it was
read. After that the only way to learn the balance is to ask — refusing
forever on a balance read last month would stop checks for good.

Pure: the caller hands in what it last saw.
"""

from datetime import datetime, timedelta

#: How long a balance with no stated renewal is believed.
TRUSTED_FOR = timedelta(days=7)


def credits_refusal(
    *,
    service: str,
    cost: int,
    remaining: int | None,
    seen_at: datetime | None,
    now: datetime,
    renews_at: datetime | None = None,
) -> str | None:
    """Why a check costing `cost` should not be tried, or None."""
    if remaining is None or seen_at is None:
        return None
    believed_until = renews_at if renews_at is not None else seen_at + TRUSTED_FOR
    if now >= believed_until:
        return None
    if remaining >= cost:
        return None
    return (
        f"This check needs {cost} {service} credits and the account has "
        f"{remaining} left. Checks start again when the credits renew."
    )
