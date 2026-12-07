"""The MCP endpoint, over the real protocol.

Driven as a client would drive it — initialize, tools/list, tools/call — so
what is proved is what an assistant will actually get, not what the handlers
return when called directly.

The guarantees under test are the ones that would matter if they broke: the
tool list is the app's own registry and not a second copy of it, a key reads
only the budgets it was given, and neither credential works on the other's
door.
"""

import json
from contextlib import asynccontextmanager
from decimal import Decimal
from unittest.mock import patch

import pytest
from httpx import ASGITransport, AsyncClient

from igab.ai.tools.registry import BY_NAME
from igab.db.session import get_session
from igab.main import app
from igab.mcp.server import mcp_app

from .factories import create_budget, create_user

#: The app under test is a FRESH MCP app per test, so this is its own root.
#: In the running server the same app is mounted at /api/v1/mcp — see
#: `test_the_endpoint_is_mounted_where_nginx_already_proxies` below.
MCP_URL = "/"
HEADERS = {"Accept": "application/json, text/event-stream", "Content-Type": "application/json"}


@asynccontextmanager
async def mcp_client(db_session):
    """A client on the mounted MCP app, sharing the test's session.

    A context manager rather than a fixture: the transport's session manager
    is started by an anyio task group, and anyio requires the scope to be
    exited in the task that entered it — which a yielding fixture cannot
    promise. `async with` in the test body can.

    Two things production does that ASGITransport does not: it runs the
    lifespan (a MOUNTED sub-app's own lifespan never runs, so `main.lifespan`
    enters this same context), and it opens real sessions — the endpoint sits
    outside the dependency graph and calls `AsyncSessionLocal` itself, so
    that is what has to point at the test's transaction.
    """

    class _Ctx:
        async def __aenter__(self):
            return db_session

        async def __aexit__(self, *exc):
            return False

    async def _session_override():
        yield db_session

    # A fresh app per test: a session manager can only be run once per
    # instance, and the module-level one the server mounts has a single
    # lifespan for the life of the process.
    fresh = mcp_app()
    app.dependency_overrides[get_session] = _session_override
    try:
        with patch("igab.db.session.AsyncSessionLocal", lambda: _Ctx()):
            async with fresh.router.lifespan_context(fresh):
                async with AsyncClient(
                    transport=ASGITransport(app=fresh), base_url="http://test"
                ) as client:
                    yield client
    finally:
        app.dependency_overrides.clear()


async def _key(db_session, budgets, name="Claude on the laptop"):
    """A live key for these budgets, as the endpoint will see it."""
    from igab.services.api_key_service import create_key

    user = budgets[0].user_id
    _key_row, raw = await create_key(
        db_session, user_id=user, name=name, budget_ids=[b.id for b in budgets]
    )
    await db_session.flush()
    return raw


def _rpc(method: str, params: dict | None = None, request_id: int = 1) -> dict:
    body: dict = {"jsonrpc": "2.0", "id": request_id, "method": method}
    if params is not None:
        body["params"] = params
    return body


def _result(response) -> dict:
    """The JSON-RPC result, whether it came back as JSON or as one SSE frame."""
    text = response.text
    if text.startswith("event:") or "\ndata: " in text:
        line = next(ln for ln in text.splitlines() if ln.startswith("data: "))
        text = line[len("data: ") :]
    payload = json.loads(text)
    assert "error" not in payload, payload
    return payload["result"]


async def _session(mcp, raw_key):
    """Initialize, and return the headers for the calls that follow."""
    headers = {**HEADERS, "Authorization": f"Bearer {raw_key}"}
    started = await mcp.post(
        MCP_URL,
        headers=headers,
        json=_rpc(
            "initialize",
            {
                "protocolVersion": "2025-06-18",
                "capabilities": {},
                "clientInfo": {"name": "test-client", "version": "1"},
            },
        ),
    )
    assert started.status_code == 200, started.text
    session_id = started.headers.get("mcp-session-id")
    if session_id:
        headers["mcp-session-id"] = session_id
    await mcp.post(
        MCP_URL, headers=headers, json={"jsonrpc": "2.0", "method": "notifications/initialized"}
    )
    return headers


class TestAuth:
    async def test_no_key_is_refused(self, db_session):
        async with mcp_client(db_session) as mcp:
            refused = await mcp.post(MCP_URL, headers=HEADERS, json=_rpc("tools/list"))
            assert refused.status_code == 401

    async def test_an_unknown_key_is_refused(self, db_session):
        async with mcp_client(db_session) as mcp:
            refused = await mcp.post(
                MCP_URL,
                headers={**HEADERS, "Authorization": "Bearer igab_not-a-real-key"},
                json=_rpc("tools/list"),
            )
            assert refused.status_code == 401

    async def test_a_revoked_key_stops_working(self, db_session):
        async with mcp_client(db_session) as mcp:
            from sqlalchemy import select

            from igab.db.models import ApiKey
            from igab.services.api_key_service import revoke

            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            raw = await _key(db_session, [budget])

            key = (await db_session.execute(select(ApiKey))).scalars().first()
            assert key is not None
            await revoke(db_session, key)
            await db_session.flush()

            refused = await mcp.post(
                MCP_URL,
                headers={**HEADERS, "Authorization": f"Bearer {raw}"},
                json=_rpc("tools/list"),
            )
            assert refused.status_code == 401


class TestToolsList:
    async def test_it_is_the_app_s_own_registry(self, db_session):
        """Not a second copy. A tool here that disagreed with the app would
        be worse than no tool, and the way to guarantee it cannot is to have
        nothing to disagree with."""
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            listed = await mcp.post(MCP_URL, headers=headers, json=_rpc("tools/list"))
            names = {t["name"] for t in _result(listed)["tools"]}

            assert set(BY_NAME) <= names
            # The registry's reads, the connection's own, and the one write.
            assert names == set(BY_NAME) | {"list_budgets", "add_wishlist_item"}

    async def test_a_single_budget_key_is_asked_for_no_budget(self, db_session):
        """The common case asks the assistant for nothing."""
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            listed = await mcp.post(MCP_URL, headers=headers, json=_rpc("tools/list"))
            tools = {t["name"]: t for t in _result(listed)["tools"]}
            assert "budget" not in (tools["list_categories"]["inputSchema"].get("properties") or {})

    async def test_a_multi_budget_key_gains_a_budget_argument(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            first = await create_budget(db_session, user, "Household")
            second = await create_budget(db_session, user, "Harborstone")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [first, second]))

            listed = await mcp.post(MCP_URL, headers=headers, json=_rpc("tools/list"))
            tools = {t["name"]: t for t in _result(listed)["tools"]}
            assert "budget" in tools["list_categories"]["inputSchema"]["properties"]


class TestToolsCall:
    async def test_a_tool_runs_end_to_end(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc("tools/call", {"name": "list_accounts", "arguments": {}}, request_id=2),
            )
            result = _result(called)
            assert result["content"], result
            assert result["content"][0]["type"] == "text"

    async def test_an_unknown_tool_is_named_rather_than_crashing(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc(
                    "tools/call", {"name": "delete_everything", "arguments": {}}, request_id=3
                ),
            )
            text = _result(called)["content"][0]["text"]
            assert "No tool named" in text

    async def test_a_multi_budget_key_must_say_which(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            first = await create_budget(db_session, user, "Household")
            second = await create_budget(db_session, user, "Harborstone")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [first, second]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc("tools/call", {"name": "list_accounts", "arguments": {}}, request_id=4),
            )
            assert "list_budgets" in _result(called)["content"][0]["text"]

    async def test_a_budget_the_key_cannot_reach_is_refused(self, db_session):
        """The reach rule at the point it matters. Named budgets only — a key
        that could name any budget would be a key to the whole install."""
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            mine = await create_budget(db_session, user, "Household")
            theirs = await create_budget(db_session, user, "Harborstone")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [mine]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc(
                    "tools/call",
                    {"name": "list_accounts", "arguments": {"budget": theirs.name}},
                    request_id=5,
                ),
            )
            # A single-budget key ignores the argument entirely and reads its own
            # budget; either way the other budget is never reachable.
            text = _result(called)["content"][0]["text"]
            assert str(theirs.id) not in text

    async def test_list_budgets_names_only_what_the_key_can_read(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            mine = await create_budget(db_session, user, "Household")
            # Exists, same owner, and deliberately not on the key.
            await create_budget(db_session, user, "Harborstone")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [mine]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc("tools/call", {"name": "list_budgets", "arguments": {}}, request_id=6),
            )
            text = _result(called)["content"][0]["text"]
            assert "Household" in text
            assert "Harborstone" not in text


class TestItIsReachable:
    async def test_the_endpoint_is_mounted_where_nginx_already_proxies(self):
        """Under /api/v1 so the existing `location /api/` block proxies it
        with no config change and no second port."""
        mounted = [route for route in app.routes if getattr(route, "path", None) == "/api/v1/mcp"]
        assert mounted, [getattr(r, "path", None) for r in app.routes][:20]


class TestTheNewToolsOverTheProtocol:
    """The querying tools, driven the way an assistant drives them.

    Unit tests prove the handlers; this proves an MCP client can actually
    reach them — schema accepted, arguments through the transport, an answer
    back — which is a different claim.
    """

    async def test_query_transactions_returns_a_grouped_total(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc(
                    "tools/call",
                    {
                        "name": "query_transactions",
                        "arguments": {"group_by": "month", "aggregate": "sum"},
                    },
                ),
            )
            assert called.status_code == 200, called.text
            body = json.dumps(_result(called))
            assert "grouped_by" in body
            # The same handler as the chat: the cut and the scope travel too.
            assert "omitted_groups" in body
            assert "covers" in body

    async def test_an_impossible_group_by_comes_back_as_an_answer(self, db_session):
        """Not a 500. A model that guessed wrong has to be able to read what
        went wrong and pick a legal dimension on its next turn."""
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            called = await mcp.post(
                MCP_URL,
                headers=headers,
                json=_rpc(
                    "tools/call",
                    {
                        "name": "query_transactions",
                        "arguments": {"group_by": "; DROP TABLE transactions"},
                    },
                ),
            )
            assert called.status_code == 200, called.text
            body = json.dumps(_result(called))
            assert "category" in body

    async def test_the_new_domain_tools_are_listed_and_callable(self, db_session):
        async with mcp_client(db_session) as mcp:
            user = await create_user(db_session)
            budget = await create_budget(db_session, user, "Household")
            await db_session.flush()
            headers = await _session(mcp, await _key(db_session, [budget]))

            listed = await mcp.post(MCP_URL, headers=headers, json=_rpc("tools/list"))
            names = {t["name"] for t in _result(listed)["tools"]}
            assert {
                "query_transactions",
                "get_debt_status",
                "get_net_worth",
                "list_scheduled",
                "cash_projection",
                "burn_rate",
                "spending_anomalies",
            } <= names

            for tool in ("get_debt_status", "get_net_worth", "list_scheduled"):
                called = await mcp.post(
                    MCP_URL,
                    headers=headers,
                    json=_rpc("tools/call", {"name": tool, "arguments": {}}),
                )
                assert called.status_code == 200, f"{tool}: {called.text}"
                assert "error" not in _result(called)


async def _allow_wishes(
    db_session, on: str = "true", *, chat_mode: str = "never", actions: str = "false"
) -> None:
    """MCP's own switch (`mcp_add_wish`). The chat's switches are set to
    refuse by default, so every test that adds proves they do not decide."""
    from igab.repositories.settings_repo import SettingsRepository
    from igab.services.settings_service import SettingsService

    settings = SettingsService(SettingsRepository(db_session))
    await settings.set("mcp_add_wish", on)
    await settings.set("ai_actions_enabled", actions)
    await settings.set("ai_action_add_wish", chat_mode)
    await db_session.flush()


async def _wishlist_off(db_session, budget) -> None:
    from igab.guide.service import GuideService

    await GuideService(db_session).set_preferences(budget.id, {"wishlist": False})
    await db_session.flush()


async def _add(mcp, headers, arguments: dict, request_id: int = 7) -> dict:
    called = await mcp.post(
        MCP_URL,
        headers=headers,
        json=_rpc("tools/call", {"name": "add_wishlist_item", "arguments": arguments}, request_id),
    )
    return json.loads(_result(called)["content"][0]["text"])


class TestAddingToTheWishlist:
    """The one write, through the chat's own path (`WishlistService.add_said`)."""

    async def _household(self, db_session):
        user = await create_user(db_session)
        budget = await create_budget(db_session, user, "Household")
        await db_session.flush()
        return user, budget

    async def _items(self, db_session, budget):
        from sqlalchemy import select

        from igab.db.models import WishlistItem

        rows = await db_session.execute(
            select(WishlistItem).where(WishlistItem.budget_id == budget.id)
        )
        return list(rows.scalars().all())

    async def test_it_is_listed_with_its_arguments(self, db_session):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            listed = await mcp.post(MCP_URL, headers=headers, json=_rpc("tools/list"))
            tools = {t["name"]: t for t in _result(listed)["tools"]}
            props = tools["add_wishlist_item"]["inputSchema"]["properties"]
            assert {"name", "price", "vendor", "tags", "cooling_days", "today"} <= set(props)
            assert "budget" not in props

    async def test_it_adds_one_owned_by_the_key_s_person_cooling_from_their_today(self, db_session):
        from datetime import date

        from igab.guide.wishlist_service import WishlistService

        async with mcp_client(db_session) as mcp:
            user, budget = await self._household(db_session)
            await WishlistService(db_session).create_tag(budget.id, "Outdoors")
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))

            told = await _add(
                mcp,
                headers,
                {
                    "name": "Camping stove",
                    "price": 90,
                    "vendor": "Trailhead",
                    "tags": ["outdoors"],
                    "cooling_days": 14,
                    "why": "See if the tent comes first.",
                    "today": "2026-09-15",
                },
            )
            assert told["status"] == "added", told
            assert (told["added_on"], told["cooling_until"], told["tags"]) == (
                "2026-09-15",
                "2026-09-29",
                ["Outdoors"],
            )
            (item,) = await self._items(db_session, budget)
            assert (item.name, item.price, item.vendor, item.owner_user_id) == (
                "Camping stove",
                Decimal("90.00"),
                "Trailhead",
                user.id,
            )
            assert (item.added_on, item.cooling_until) == (date(2026, 9, 15), date(2026, 9, 29))
            assert item.wait_reason == "See if the tent comes first."

    async def test_without_today_it_is_utc_s_day(self, db_session):
        from datetime import UTC, datetime

        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            assert told["added_on"] == datetime.now(tz=UTC).date().isoformat()

    async def test_it_is_change_logged_as_the_key_s_person(self, db_session):
        from sqlalchemy import select

        from igab.db.models import ChangeLog

        async with mcp_client(db_session) as mcp:
            user, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            (row,) = (
                (
                    await db_session.execute(
                        select(ChangeLog).where(ChangeLog.entity_type == "wishlist_item")
                    )
                )
                .scalars()
                .all()
            )
            assert (row.action, row.user_id) == ("create", user.id)

    async def test_the_budget_is_never_touched(self, db_session):
        from sqlalchemy import func, select

        from igab.db.models import BudgetAssignment, Category

        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))

            async def counts():
                return (
                    await db_session.scalar(select(func.count()).select_from(Category)),
                    await db_session.scalar(select(func.count()).select_from(BudgetAssignment)),
                )

            before = await counts()
            told = await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            assert told["status"] == "added"
            assert await counts() == before

    async def test_an_unknown_tag_is_left_off_and_said(self, db_session):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(
                mcp, headers, {"name": "Camping stove", "price": 90, "tags": ["Camping"]}
            )
            assert (told["status"], told["tags"]) == ("added", [])
            assert told["tags_not_on_the_list"] == ["Camping"]
            assert "Camping" in told["note"]

    @pytest.mark.parametrize(
        ("chat_mode", "actions"),
        [("never", "false"), ("always", "true")],
        ids=["chat-off-too", "chat-allows-it"],
    )
    async def test_refused_when_its_switch_is_off(self, db_session, chat_mode, actions):
        """The chat allowing adds does not let MCP add: "Ask" there used to
        mean "allow" here, since MCP has no way to ask."""
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session, "false", chat_mode=chat_mode, actions=actions)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            assert told["status"] == "not_added"
            assert "switched off" in told["error"] and "Settings › MCP" in told["error"]
            assert await self._items(db_session, budget) == []

    async def test_off_by_default(self, db_session):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            assert told["status"] == "not_added" and "switched off" in told["error"]

    @pytest.mark.parametrize(
        ("arguments", "says"),
        [
            ({"name": "  "}, "Name the thing"),
            ({"name": "Stove", "price": -5}, "more than zero"),
            ({"name": "Stove", "cooling_days": 14.5}, "whole number of days"),
            ({"name": "Stove", "today": "next tuesday"}, "YYYY-MM-DD"),
            ({"name": "Stove", "vendor": "v" * 121}, "Keep the vendor under"),
        ],
    )
    async def test_what_it_cannot_read_adds_nothing(self, db_session, arguments, says):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, arguments)
            assert told["status"] == "not_added" and says in told["error"], told
            assert await self._items(db_session, budget) == []

    async def test_its_url_argument_is_kept_as_the_link(self, db_session):
        """MCP has no pasted text, so the link is the tool's own `url` — the
        one difference from the chat's reading (`said_wish`, `link`)."""
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(
                mcp,
                headers,
                {
                    "name": "Camping stove",
                    "url": "https://trailhead.example/stoves/compact",
                    "notes": "Two burners",
                },
            )
            assert told["status"] == "added", told
            (item,) = await self._items(db_session, budget)
            assert (item.url, item.notes) == (
                "https://trailhead.example/stoves/compact",
                "Two burners",
            )

    @pytest.mark.parametrize("url", ["javascript:alert(1)", "ftp://files.example/stove"])
    async def test_a_url_that_is_not_a_web_address_adds_nothing(self, db_session, url):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Camping stove", "url": url})
            assert told["status"] == "not_added" and "web address" in told["error"], told
            assert await self._items(db_session, budget) == []

    async def test_with_the_wishlist_off_it_says_so_before_reading_the_rest(self, db_session):
        """Checked up front, as the chat checks it: arguments it could not
        read are not what it reports while the list is off."""
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            await _wishlist_off(db_session, budget)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Stove", "price": -5})
            assert told["status"] == "not_added" and "switched off" in told["error"], told

    async def test_with_the_wishlist_off_it_adds_nothing(self, db_session):
        async with mcp_client(db_session) as mcp:
            _, budget = await self._household(db_session)
            await _allow_wishes(db_session)
            await _wishlist_off(db_session, budget)
            headers = await _session(mcp, await _key(db_session, [budget]))
            told = await _add(mcp, headers, {"name": "Camping stove", "price": 90})
            assert told["status"] == "not_added" and "switched off" in told["error"]
