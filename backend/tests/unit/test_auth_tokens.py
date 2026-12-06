"""Session tokens, after moving from python-jose to PyJWT.

python-jose was dropped for an advisory with no fixed release
(GHSA-3qf3-8w2g-rqmx). These pin what the swap must not change: a token
signed before it still opens a session, and anything not signed by this
server with the one allowed algorithm is refused.
"""

import base64
import hashlib
import hmac
import json
import time

import pytest

from igab.config import settings
from igab.domain.exceptions import AuthenticationError
from igab.services.auth_service import create_access_token, create_refresh_token, decode_token


def _b64(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode()


def _hand_signed(payload: dict, key: str, alg: str = "HS256") -> str:
    """A token built without any JWT library, the way python-jose wrote one."""
    header = _b64(json.dumps({"alg": alg, "typ": "JWT"}).encode())
    body = _b64(json.dumps(payload).encode())
    digest = {"HS256": hashlib.sha256, "HS512": hashlib.sha512}[alg]
    sig = hmac.new(key.encode(), f"{header}.{body}".encode(), digest).digest()
    return f"{header}.{body}.{_b64(sig)}"


def test_tokens_round_trip_with_their_kind():
    access = decode_token(create_access_token("u-1"))
    refresh = decode_token(create_refresh_token("u-1"))
    assert (access["sub"], access["type"]) == ("u-1", "access")
    assert (refresh["sub"], refresh["type"]) == ("u-1", "refresh")


def test_a_token_issued_before_the_swap_still_decodes():
    exp = int(time.time()) + 600
    token = _hand_signed({"sub": "u-1", "exp": exp, "type": "access"}, settings.SECRET_KEY)
    assert decode_token(token)["sub"] == "u-1"


def test_an_expired_token_is_refused():
    token = _hand_signed(
        {"sub": "u-1", "exp": int(time.time()) - 5, "type": "access"}, settings.SECRET_KEY
    )
    with pytest.raises(AuthenticationError):
        decode_token(token)


def test_a_token_signed_with_another_key_is_refused():
    token = _hand_signed(
        {"sub": "u-1", "exp": int(time.time()) + 600, "type": "access"},
        "not-" + settings.SECRET_KEY,
    )
    with pytest.raises(AuthenticationError):
        decode_token(token)


def test_an_algorithm_other_than_the_configured_one_is_refused():
    token = _hand_signed(
        {"sub": "u-1", "exp": int(time.time()) + 600, "type": "access"},
        settings.SECRET_KEY,
        alg="HS512",
    )
    with pytest.raises(AuthenticationError):
        decode_token(token)


def test_an_unsigned_token_is_refused():
    header = _b64(json.dumps({"alg": "none", "typ": "JWT"}).encode())
    body = _b64(json.dumps({"sub": "u-1", "exp": int(time.time()) + 600}).encode())
    with pytest.raises(AuthenticationError):
        decode_token(f"{header}.{body}.")


def test_garbage_is_refused_not_raised():
    for token in ("", "a.b", "not a token", "a.b.c"):
        with pytest.raises(AuthenticationError):
            decode_token(token)
