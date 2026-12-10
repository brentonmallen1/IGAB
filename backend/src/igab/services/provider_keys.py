"""Which key a paid valuation service is called with: the budget's own,
stored encrypted, or else the installation's from the environment.

One reading for RealtyAPI (houses) and CarAPI (cars), so "where does this
key come from" is answered the same way on both settings pages.
"""

from typing import Literal

from igab.services import secrets

KeySource = Literal["budget", "environment", "none"]


def key_source(encrypted: str | None, environment: str) -> KeySource:
    """'budget' | 'environment' | 'none' — which key a check would use."""
    if encrypted:
        return "budget"
    if environment.strip():
        return "environment"
    return "none"


def api_key(encrypted: str | None, environment: str) -> str | None:
    """The key itself, decrypted; None with neither."""
    if encrypted:
        return secrets.decrypt(encrypted)
    return environment.strip() or None
