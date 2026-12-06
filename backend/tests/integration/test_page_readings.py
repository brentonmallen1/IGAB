"""What a wish's page said each time someone read it: kept from a chat or
from Check now, matched to the wish by its link, served as a price trail,
and pictures kept where the household asked for them."""

import os
import time
import uuid
from datetime import date, timedelta
from decimal import Decimal

import httpx
import pytest
from sqlalchemy import select

from igab.ai import web
from igab.ai.tools.context import build_tool_context
from igab.ai.tools.web_handlers import read_link
from igab.config import settings as app_settings
from igab.db.models import PageSnapshot
from igab.services.page_loaders import Loaded
from igab.services.page_snapshots import PageSnapshotService
from igab.tasks.attachment_sweep import sweep_orphaned_attachment_files
from igab.utils.clock import today_server_local

from .factories import create_budget
from .test_ai_actions_api import _say, _tool
from .test_ai_actions_api import chat as chat  # noqa: F401  (the fixture)
from .test_ai_web_api import DESK, PAGE, PASTE, _switch_on
from .test_ai_web_api import net as net  # noqa: F401  (the fixture)

TODAY = date(2026, 9, 15)


def priced(amount: str) -> str:
    return PAGE.replace('content="350.00"', f'content="{amount}"')


def answering(net, body: str) -> None:
    net.answer = lambda request: httpx.Response(
        200, stream=httpx.ByteStream(body.encode()), headers={"content-type": "text/html"}
    )


@pytest.fixture(autouse=True)
def pictures_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))
    return tmp_path


async def _wish(api_client, budget, url: str | None = DESK, **body):
    body.setdefault("name", "Oak standing desk")
    body.setdefault("price", "380")
    body.setdefault("client_today", TODAY.isoformat())
    if url is not None:
        body["url"] = url
    r = await api_client.post(f"/api/v1/{budget.id}/wishlist", json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _items(api_client, budget) -> list[dict]:
    return (await api_client.get(f"/api/v1/{budget.id}/wishlist")).json()["items"]


def _check(api_client, budget, wish):
    return api_client.post(f"/api/v1/{budget.id}/wishlist/{wish['id']}/readings")


class TestReadInAChat:
    async def test_a_read_link_is_kept_and_its_wish_shows_the_price(
        self, chat, api_client, db_session, net
    ):
        await _switch_on(api_client)
        await chat.ask(PASTE, _tool("read_link", {"url": DESK}), _say("An oak desk at $350."))
        (kept,) = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert (kept.price, kept.currency, kept.source, kept.via) == (
            Decimal("350.0000"),
            "USD",
            "chat",
            "direct",
        )
        # The same link, written slightly differently, is the same wish.
        await _wish(api_client, chat.budget, url="https://Shop.Example.com/desks/oak/")
        (item,) = await _items(api_client, chat.budget)
        assert item["price_seen"]["price"] == 350.0
        assert item["price_seen"]["readings"] == 1

    async def test_the_reading_is_committed_by_itself(self, db_session, api_client, monkeypatch):
        """Nothing else commits a chat turn's session (`ai_chat.chat` opens its
        own, and only memories and actions commit on it): a reading left to it
        would be thrown away when the session closes. Called directly, since
        the chat harness shares one session with everything that commits."""

        class Reader:
            async def visit(self, url):
                page = {"title": "Oak standing desk", "price": 350.0, "currency": "USD"}
                return page, Loaded(PAGE, url, "direct")

        budget = await create_budget(db_session, api_client.test_user)
        ctx = await build_tool_context(db_session, budget.id, TODAY)
        ctx.web = Reader()  # type: ignore[assignment]
        commits: list[int] = []
        real = db_session.commit

        async def counted():
            rows = (await db_session.execute(select(PageSnapshot))).scalars().all()
            commits.append(len(rows))
            await real()

        monkeypatch.setattr(db_session, "commit", counted)
        result = await read_link(ctx, {"url": DESK})
        assert result["status"] == "read"
        assert commits == [1]

    async def test_one_that_could_not_be_read_keeps_nothing(
        self, chat, api_client, db_session, net
    ):
        def down(request):
            raise httpx.ConnectError("refused")

        net.answer = down
        await _switch_on(api_client)
        await chat.ask(PASTE, _tool("read_link", {"url": DESK}), _say("Could not read it."))
        assert (await db_session.execute(select(PageSnapshot))).scalars().all() == []


class TestCheckNow:
    async def test_it_reads_the_wishs_page_and_keeps_what_it_said(
        self, api_client, db_session, net
    ):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget)
        answering(net, priced("380.00"))
        first = await _check(api_client, budget, wish)
        assert first.status_code == 200, first.text
        assert first.json()["source"] == "check" and first.json()["price"] == 380.0
        answering(net, priced("349.00"))
        await _check(api_client, budget, wish)

        (item,) = await _items(api_client, budget)
        seen = item["price_seen"]
        assert (seen["price"], seen["earlier"]["price"], seen["readings"]) == (349.0, 380.0, 2)
        listed = (
            await api_client.get(f"/api/v1/{budget.id}/wishlist/{wish['id']}/readings")
        ).json()
        assert [r["price"] for r in listed] == [349.0, 380.0]
        kept = (await db_session.execute(select(PageSnapshot))).scalars().first()
        assert kept is not None and kept.user_id == api_client.test_user.id

    async def test_not_while_link_reading_is_off(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget)
        r = await _check(api_client, budget, wish)
        assert r.status_code == 409 and "switched off" in r.json()["detail"]
        assert net.requests == []

    async def test_not_for_a_wish_with_no_link(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget, url=None)
        r = await _check(api_client, budget, wish)
        assert r.status_code == 409 and "no link" in r.json()["detail"]

    async def test_a_link_into_the_network_is_not_read_however_it_was_saved(
        self, api_client, db_session, net
    ):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget, url="http://192.168.1.1/admin")
        r = await _check(api_client, budget, wish)
        assert r.status_code == 409 and "public internet" in r.json()["detail"]
        assert net.requests == []

    async def test_a_currency_in_words_keeps_the_price_without_one(
        self, api_client, db_session, net
    ):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget)
        answering(net, priced("380.00").replace('content="USD"', 'content="US Dollar"'))
        r = await _check(api_client, budget, wish)
        assert r.status_code == 200, r.text
        assert (r.json()["price"], r.json()["currency"]) == (380.0, None)

    async def test_a_page_with_no_price_is_a_look_but_no_price(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget)
        answering(net, "<title>Desk</title><body>Call for a price.</body>")
        r = await _check(api_client, budget, wish)
        assert r.json()["price"] is None
        (item,) = await _items(api_client, budget)
        assert item["price_seen"] is None


class TestCheckNowIsTheWatchsCheck:
    """Check now and the daily watch read through one function
    (`price_checks.check_price`): what one leaves on the item, so does the
    other."""

    async def test_a_page_that_cannot_be_read_is_kept_on_the_item(
        self, api_client, db_session, net
    ):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget, check_cadence="weekly")

        def down(request):
            raise httpx.ConnectError("refused")

        net.answer = down
        r = await _check(api_client, budget, wish)
        assert r.status_code == 409
        (item,) = await _items(api_client, budget)
        assert item["last_check_error"] == r.json()["detail"]
        week = (today_server_local() + timedelta(days=7)).isoformat()
        assert item["next_check_on"] == week

        answering(net, priced("349.00"))
        assert (await _check(api_client, budget, wish)).status_code == 200
        (item,) = await _items(api_client, budget)
        assert item["last_check_error"] is None

    async def test_with_no_cadence_there_is_no_next_check(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget)
        answering(net, priced("349.00"))
        await _check(api_client, budget, wish)
        (item,) = await _items(api_client, budget)
        assert item["next_check_on"] is None

    async def test_link_reading_off_leaves_the_item_alone(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        wish = await _wish(api_client, budget, check_cadence="daily")
        r = await _check(api_client, budget, wish)
        assert r.status_code == 409
        (item,) = await _items(api_client, budget)
        assert item["last_check_error"] is None
        assert item["next_check_on"] == wish["next_check_on"]


class TestANewLinkIsReadOnce:
    async def test_the_save_that_gives_a_wish_a_link_says_to_read_it(
        self, api_client, db_session, net
    ):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        r = await api_client.post(
            f"/api/v1/{budget.id}/wishlist",
            json={"name": "Desk", "price": "380", "url": DESK, "client_today": TODAY.isoformat()},
        )
        assert r.json()["read_link"] is True

    async def test_not_while_link_reading_is_off(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        assert (await _wish(api_client, budget))["read_link"] is False

    async def test_not_for_the_same_link_written_differently(self, api_client, db_session, net):
        budget = await create_budget(db_session, api_client.test_user)
        await _switch_on(api_client)
        wish = await _wish(api_client, budget)
        url = f"/api/v1/{budget.id}/wishlist/{wish['id']}"
        same = await api_client.patch(url, json={"url": "https://Shop.Example.com/desks/oak/"})
        assert same.json()["read_link"] is False
        other = await api_client.patch(url, json={"url": "https://shop.example.com/desks/walnut"})
        assert other.json()["read_link"] is True
        rename = await api_client.patch(url, json={"name": "Walnut desk"})
        assert rename.json()["read_link"] is False


class TestPictures:
    async def _record(self, db_session, budget, picture: bytes | None, url: str = DESK):
        loaded = Loaded(PAGE, url, "browser", picture)
        page = {"title": "Oak standing desk", "price": 350.0, "currency": "USD"}
        snapshot = await PageSnapshotService(db_session).record(
            budget.id, url, page, loaded, source="check"
        )
        await db_session.flush()
        return snapshot

    async def test_a_picture_is_kept_and_served(self, api_client, db_session, pictures_dir):
        budget = await create_budget(db_session, api_client.test_user)
        snapshot = await self._record(db_session, budget, b"\xff\xd8jpeg")
        assert (pictures_dir / snapshot.screenshot_path).read_bytes() == b"\xff\xd8jpeg"
        r = await api_client.get(f"/api/v1/{budget.id}/page-snapshots/{snapshot.id}/screenshot")
        assert r.status_code == 200
        assert r.headers["content-type"] == "image/jpeg" and r.content == b"\xff\xd8jpeg"

    async def test_not_to_another_budget(self, api_client, db_session):
        mine = await create_budget(db_session, api_client.test_user)
        other = await create_budget(db_session, api_client.test_user)
        snapshot = await self._record(db_session, mine, b"\xff\xd8jpeg")
        r = await api_client.get(f"/api/v1/{other.id}/page-snapshots/{snapshot.id}/screenshot")
        assert r.status_code == 404

    async def test_a_reading_without_one(self, api_client, db_session):
        budget = await create_budget(db_session, api_client.test_user)
        snapshot = await self._record(db_session, budget, None)
        r = await api_client.get(f"/api/v1/{budget.id}/page-snapshots/{snapshot.id}/screenshot")
        assert r.status_code == 404

    async def test_only_the_latest_readings_are_kept(
        self, api_client, db_session, pictures_dir, monkeypatch
    ):
        monkeypatch.setattr(web, "SNAPSHOTS_KEPT", 2)
        budget = await create_budget(db_session, api_client.test_user)
        first = await self._record(db_session, budget, b"\xff\xd8one")
        path = pictures_dir / first.screenshot_path
        for _ in range(2):
            await self._record(db_session, budget, b"\xff\xd8more")
        rows = (await db_session.execute(select(PageSnapshot))).scalars().all()
        assert len(rows) == 2 and first.id not in {r.id for r in rows}
        # The picture waits for the sweep: deleted now, a rollback would
        # bring the row back without it.
        assert path.exists()
        old = time.time() - 3 * 86400
        os.utime(path, (old, old))
        await sweep_orphaned_attachment_files(db_session)
        assert not path.exists()

    async def test_the_nightly_sweep_leaves_them_alone(self, api_client, db_session, pictures_dir):
        budget = await create_budget(db_session, api_client.test_user)
        snapshot = await self._record(db_session, budget, b"\xff\xd8jpeg")
        kept = pictures_dir / snapshot.screenshot_path
        stray = kept.parent / f"{uuid.uuid4()}.jpg"
        stray.write_bytes(b"x")
        old = time.time() - 3 * 86400
        for path in (kept, stray):
            os.utime(path, (old, old))
        await sweep_orphaned_attachment_files(db_session)
        assert kept.exists() and not stray.exists()


class TestTheSetting:
    async def test_off_as_shipped_and_only_on_or_off(self, api_client):
        listed = {s["key"]: s["value"] for s in (await api_client.get("/api/v1/settings")).json()}
        assert listed[web.SETTING_SCREENSHOTS] == "false"
        r = await api_client.put(
            f"/api/v1/settings/{web.SETTING_SCREENSHOTS}", json={"value": "sometimes"}
        )
        assert r.status_code == 422
