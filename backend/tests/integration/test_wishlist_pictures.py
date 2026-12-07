"""A wishlist item's picture, and the dialogs' other reads: "Fill from link",
how an item would end, and each tag's counts.

A picture is uploaded or fetched from the page "Fill from link" read; either
way it is kept beside the receipts, shrunk and upright, undone by ⌘Z, kept by
the nightly sweep while anything (or ⌘Z) can still name it, and — like a
receipt — not carried in a snapshot, but put back by a restore in place.
"""

import io
import json
import os
import time
import zipfile
from datetime import date

import httpx
import pytest
from PIL import Image
from sqlalchemy import func, select
from starlette.datastructures import UploadFile

from igab.ai import web
from igab.config import settings as app_settings
from igab.db.models import PageSnapshot, WishlistItem
from igab.tasks.attachment_sweep import sweep_orphaned_attachment_files

from .factories import create_budget
from .test_ai_web_api import _switch_on
from .test_ai_web_api import net as net  # noqa: F401  (the fixture)

TODAY = date(2026, 12, 5)
TENT = "https://shop.example.com/tents/ul-3p"
TENT_PICTURE = "https://shop.example.com/img/ul-3p.png"
TENT_PAGE = (
    "<html><head><title>Ultralight tent, 3-person | Trailhead Outfitters</title>"
    '<meta property="og:site_name" content="Trailhead Outfitters">'
    '<meta property="og:image" content="/img/ul-3p.png">'
    '<script type="application/ld+json">{"@type":"Product","name":"Ultralight tent, 3-person",'
    '"offers":{"price":"449.00","priceCurrency":"USD"}}</script>'
    "</head><body><p>Three people, two doors.</p></body></html>"
)


def _png(width: int = 64, height: int = 48) -> bytes:
    out = io.BytesIO()
    Image.new("RGB", (width, height), (40, 120, 90)).save(out, "PNG")
    return out.getvalue()


@pytest.fixture(autouse=True)
def attachments_dir(tmp_path, monkeypatch):
    monkeypatch.setattr(app_settings, "ATTACHMENTS_DIR", str(tmp_path))
    return tmp_path


@pytest.fixture
async def budget(api_client, db_session):
    return await create_budget(db_session, api_client.test_user)


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Trekking poles")
    body.setdefault("price", "119")
    body.setdefault("client_today", TODAY.isoformat())
    r = await api_client.post(_url(budget), json=body)
    assert r.status_code == 201, r.text
    return r.json()


async def _upload(
    api_client, budget, item, content: bytes, kind: str = "image/png", batch: str | None = None
):
    data = {"client_today": TODAY.isoformat()}
    if batch is not None:
        data["batch"] = batch
    return await api_client.put(
        f"{_url(budget)}/{item['id']}/picture",
        files={"file": ("photo.png", content, kind)},
        data=data,
    )


async def _item(api_client, budget, item_id):
    items = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
    return next(i for i in items["items"] if i["id"] == item_id)


async def _undo(api_client, budget):
    r = await api_client.post(f"/api/v1/{budget.id}/changes/undo")
    assert r.status_code == 200, r.text


def _serving(net, picture: bytes = b"", page: str = TENT_PAGE) -> None:
    def answer(request: httpx.Request) -> httpx.Response:
        if request.url.path.startswith("/img/"):
            return httpx.Response(
                200, stream=httpx.ByteStream(picture), headers={"content-type": "image/png"}
            )
        return httpx.Response(
            200, stream=httpx.ByteStream(page.encode()), headers={"content-type": "text/html"}
        )

    net.answer = answer


class TestUploading:
    async def test_it_is_kept_shrunk_upright_and_served(self, api_client, budget):
        item = await _add(api_client, budget)
        r = await _upload(api_client, budget, item, _png(3000, 2000))
        assert r.status_code == 200, r.text
        key = r.json()["picture_key"]
        assert key
        got = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert got.status_code == 200
        assert got.headers["content-type"] == "image/webp"
        kept = Image.open(io.BytesIO(got.content))
        # Shrunk to what a card or the dialog can show, its shape kept.
        assert (kept.width, kept.height) == (1200, 800)
        assert (await _item(api_client, budget, item["id"]))["picture_key"] == key

    async def test_an_item_without_one_has_none_to_serve(self, api_client, budget):
        item = await _add(api_client, budget)
        assert item["picture_key"] is None
        r = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert r.status_code == 404

    async def test_a_file_that_is_not_a_picture_is_refused(self, api_client, budget):
        item = await _add(api_client, budget)
        r = await _upload(api_client, budget, item, b"not a picture at all")
        assert r.status_code == 400
        assert "not a picture" in r.json()["detail"]
        pdf = await _upload(api_client, budget, item, b"%PDF-1.4", kind="application/pdf")
        assert pdf.status_code == 400
        assert (await _item(api_client, budget, item["id"]))["picture_key"] is None

    async def test_a_picture_chosen_while_adding_undoes_with_the_add(self, api_client, budget):
        """The add form sends its picture once the item exists, joined to
        the add's batch: one undo takes back the item and its picture."""
        item = await _add(api_client, budget)
        assert item["change_batch"]
        r = await _upload(api_client, budget, item, _png(), batch=item["change_batch"])
        assert r.status_code == 200, r.text
        await _undo(api_client, budget)
        items = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
        assert items["items"] == []

    async def test_only_its_own_add_can_be_joined(self, api_client, budget):
        tent = await _add(api_client, budget, name="Tent")
        poles = await _add(api_client, budget)
        r = await _upload(api_client, budget, poles, _png(), batch=tent["change_batch"])
        assert r.status_code == 400
        assert (await _item(api_client, budget, poles["id"]))["picture_key"] is None

    async def test_a_picture_after_another_change_is_its_own_undo(self, api_client, budget):
        """Undo is LIFO: had the picture joined the add with a tag made in
        between, ⌘Z would take back the add and its picture around the tag.
        It joins only while the add is still the newest change."""
        item = await _add(api_client, budget)
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": "Outdoors"})
        assert r.status_code == 201, r.text
        r = await _upload(api_client, budget, item, _png(), batch=item["change_batch"])
        assert r.status_code == 200, r.text
        assert r.json()["picture_key"]

        await _undo(api_client, budget)  # the picture, on its own
        assert (await _item(api_client, budget, item["id"]))["picture_key"] is None
        await _undo(api_client, budget)  # then the tag
        listed = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
        assert listed["tags"] == [] and [i["id"] for i in listed["items"]] == [item["id"]]
        await _undo(api_client, budget)  # then the add
        listed = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
        assert listed["items"] == []

    async def test_one_too_large_is_refused_without_reading_it_whole(
        self, api_client, budget, monkeypatch
    ):
        from igab.api.v1 import attachments

        monkeypatch.setattr(attachments, "MAX_FILE_SIZE", 100)
        reads: list[int] = []
        real = UploadFile.read

        async def counted(self, size: int = -1):
            reads.append(size)
            return await real(self, size)

        monkeypatch.setattr(UploadFile, "read", counted)
        item = await _add(api_client, budget)
        r = await _upload(api_client, budget, item, _png())
        assert r.status_code == 400
        assert r.json()["detail"] == attachments.TOO_LARGE_DETAIL
        # One byte past the limit is all it took to know.
        assert reads == [101]
        assert (await _item(api_client, budget, item["id"]))["picture_key"] is None

    async def test_replacing_it_is_undone_back_to_the_first(self, api_client, budget, db_session):
        item = await _add(api_client, budget)
        first = (await _upload(api_client, budget, item, _png())).json()["picture_key"]
        second = (await _upload(api_client, budget, item, _png(80, 80))).json()["picture_key"]
        assert first != second
        await _undo(api_client, budget)
        assert (await _item(api_client, budget, item["id"]))["picture_key"] == first
        # The first file was left on disk for exactly this.
        r = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert r.status_code == 200
        assert Image.open(io.BytesIO(r.content)).size == (64, 48)

    async def test_removing_it_is_undone(self, api_client, budget):
        item = await _add(api_client, budget)
        key = (await _upload(api_client, budget, item, _png())).json()["picture_key"]
        r = await api_client.delete(
            f"{_url(budget)}/{item['id']}/picture", params={"today": TODAY.isoformat()}
        )
        assert r.status_code == 200, r.text
        assert r.json()["picture_key"] is None
        await _undo(api_client, budget)
        assert (await _item(api_client, budget, item["id"]))["picture_key"] == key

    async def test_another_budgets_item_is_not_found(self, api_client, budget, db_session):
        other = await create_budget(db_session, api_client.test_user)
        item = await _add(api_client, other)
        r = await _upload(api_client, budget, item, _png())
        assert r.status_code == 404

    async def test_a_path_outside_the_pictures_folder_is_never_served(
        self, api_client, budget, db_session, attachments_dir
    ):
        (attachments_dir / "secret.txt").write_text("not yours")
        item = await _add(api_client, budget)
        row = await db_session.get(WishlistItem, item["id"])
        row.picture_path = "wishlist/../secret.txt"
        await db_session.flush()
        r = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert r.status_code == 404


class TestFillFromLink:
    async def test_refused_while_link_reading_is_off(self, api_client, budget, net):
        r = await api_client.post(f"{_url(budget)}/link-fill", json={"url": TENT})
        assert r.status_code == 409
        assert "switched off" in r.json()["detail"]
        assert net.requests == []

    async def test_the_fields_a_page_offers_and_nothing_kept(
        self, api_client, budget, net, db_session
    ):
        await _switch_on(api_client)
        _serving(net)
        r = await api_client.post(f"{_url(budget)}/link-fill", json={"url": TENT})
        assert r.status_code == 200, r.text
        assert r.json() == {
            "url": TENT,
            "title": "Ultralight tent, 3-person",
            "vendor": "Trailhead Outfitters",
            "price": 449.0,
            "currency": "USD",
            "price_left_out": False,
            "image_url": TENT_PICTURE,
        }
        # Read, not kept: no reading, no item.
        assert await db_session.scalar(select(func.count()).select_from(PageSnapshot)) == 0
        assert await db_session.scalar(select(func.count()).select_from(WishlistItem)) == 0

    async def test_a_page_inside_the_network_is_refused(self, api_client, budget, net):
        await _switch_on(api_client)
        net.names["router.example.com"] = ["192.168.1.1"]
        r = await api_client.post(
            f"{_url(budget)}/link-fill", json={"url": "http://router.example.com/"}
        )
        assert r.status_code == 409
        assert "public internet" in r.json()["detail"]


class TestAPictureFromALink:
    async def test_saved_with_the_item_in_one_change(self, api_client, budget, net, db_session):
        await _switch_on(api_client)
        _serving(net, _png(400, 300))
        item = await _add(api_client, budget, url=TENT, picture_url=TENT_PICTURE)
        assert item["picture_key"]
        assert item["picture_note"] is None
        got = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert Image.open(io.BytesIO(got.content)).size == (400, 300)
        # One change: ⌘Z takes the item away, picture and all.
        await _undo(api_client, budget)
        items = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
        assert items["items"] == []

    async def test_one_that_cannot_be_fetched_leaves_the_item_saved(self, api_client, budget, net):
        await _switch_on(api_client)

        def missing(request):
            return httpx.Response(404, stream=httpx.ByteStream(b""))

        net.answer = missing
        item = await _add(api_client, budget, picture_url=TENT_PICTURE)
        assert item["picture_key"] is None
        assert "404" in item["picture_note"]

    async def test_one_that_is_not_a_picture_leaves_the_item_saved(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, b"<html>not an image</html>")
        item = await _add(api_client, budget, picture_url=TENT_PICTURE)
        assert (item["picture_key"], item["picture_note"]) == (
            None,
            "That picture could not be read.",
        )

    async def test_one_inside_the_network_is_never_fetched(self, api_client, budget, net):
        await _switch_on(api_client)
        net.names["cdn.example.com"] = ["10.0.0.5"]
        item = await _add(api_client, budget, picture_url="https://cdn.example.com/a.png")
        assert item["picture_key"] is None
        assert "public internet" in item["picture_note"]
        assert net.requests == []

    async def test_one_too_large_is_not_kept(self, api_client, budget, net, monkeypatch):
        await _switch_on(api_client)
        monkeypatch.setattr(web, "MAX_PICTURE_BYTES", 100)
        _serving(net, _png(400, 300))
        item = await _add(api_client, budget, picture_url=TENT_PICTURE)
        assert item["picture_key"] is None
        assert "too large" in item["picture_note"]

    async def test_an_svg_is_not_a_picture_to_keep(self, api_client, budget, net):
        await _switch_on(api_client)
        net.answer = lambda request: httpx.Response(
            200, stream=httpx.ByteStream(b"<svg/>"), headers={"content-type": "image/svg+xml"}
        )
        item = await _add(api_client, budget, picture_url=TENT_PICTURE)
        assert item["picture_key"] is None
        assert item["picture_note"] == "That link is not a picture that can be kept."

    async def test_with_reading_off_it_says_so(self, api_client, budget, net):
        item = await _add(api_client, budget, picture_url=TENT_PICTURE)
        assert item["picture_key"] is None
        assert "switched off" in item["picture_note"]
        assert net.requests == []

    async def test_nothing_is_fetched_while_the_wishlist_is_off(
        self, api_client, budget, net, db_session
    ):
        """The switch is checked before the picture is fetched, on the add
        and the edit alike."""
        await _switch_on(api_client)
        _serving(net, _png(90, 60))
        item = await _add(api_client, budget)
        r = await api_client.put(f"/api/v1/{budget.id}/guide/preferences", json={"wishlist": False})
        assert r.status_code == 200, r.text
        r = await api_client.post(
            _url(budget),
            json={"name": "Tent", "picture_url": TENT_PICTURE, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 409 and "switched off" in r.json()["detail"]
        r = await api_client.patch(
            f"{_url(budget)}/{item['id']}",
            json={"picture_url": TENT_PICTURE, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 409 and "switched off" in r.json()["detail"]
        assert net.requests == []

    async def test_an_edit_replaces_the_picture(self, api_client, budget, net):
        await _switch_on(api_client)
        item = await _add(api_client, budget)
        _serving(net, _png(90, 60))
        r = await api_client.patch(
            f"{_url(budget)}/{item['id']}",
            json={"picture_url": TENT_PICTURE, "client_today": TODAY.isoformat()},
        )
        assert r.status_code == 200, r.text
        assert r.json()["picture_key"]


class TestAPictureFromTheReadAfterASave:
    """Saved with a link and no picture, the read the form makes straight
    after the save keeps the picture the page names — "grab it from the
    link" without pressing Fill from link. Only that read: Check now and
    the nightly watch never add a change nobody made."""

    def _read(self, api_client, budget, item, **body):
        return api_client.post(f"{_url(budget)}/{item['id']}/readings", json=body or None)

    async def test_an_add_gets_its_pages_picture_in_the_same_undo(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, _png(400, 300))
        item = await _add(api_client, budget, url=TENT)
        assert item["picture_key"] is None
        r = await self._read(
            api_client, budget, item, take_picture=True, batch=item["change_batch"]
        )
        assert r.status_code == 200, r.text
        assert r.json()["price"] == 449.0
        got = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert Image.open(io.BytesIO(got.content)).size == (400, 300)
        # "Add it" is still one ⌘Z, picture and all.
        await _undo(api_client, budget)
        items = (await api_client.get(_url(budget), params={"today": TODAY.isoformat()})).json()
        assert items["items"] == []

    async def test_an_edit_gets_it_as_a_change_of_its_own(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, _png())
        item = await _add(api_client, budget)
        r = await api_client.patch(
            f"{_url(budget)}/{item['id']}",
            json={"url": TENT, "client_today": TODAY.isoformat()},
        )
        assert r.json()["read_link"] is True
        assert (await self._read(api_client, budget, item, take_picture=True)).status_code == 200
        assert (await _item(api_client, budget, item["id"]))["picture_key"]
        await _undo(api_client, budget)
        after = await _item(api_client, budget, item["id"])
        assert (after["picture_key"], after["url"]) == (None, TENT)

    async def test_check_now_reads_the_price_and_nothing_else(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, _png())
        item = await _add(api_client, budget, url=TENT)
        assert (await self._read(api_client, budget, item)).status_code == 200
        assert (await _item(api_client, budget, item["id"]))["picture_key"] is None
        assert not any(r.url.path.startswith("/img/") for r in net.requests)

    async def test_a_picture_it_already_has_is_kept(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, _png(90, 60))
        item = await _add(api_client, budget, url=TENT)
        mine = (await _upload(api_client, budget, item, _png(64, 48))).json()["picture_key"]
        assert (await self._read(api_client, budget, item, take_picture=True)).status_code == 200
        assert (await _item(api_client, budget, item["id"]))["picture_key"] == mine

    async def test_one_that_cannot_be_kept_leaves_the_reading(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, b"<html>not an image</html>")
        item = await _add(api_client, budget, url=TENT)
        r = await self._read(api_client, budget, item, take_picture=True)
        assert r.status_code == 200, r.text
        assert (await _item(api_client, budget, item["id"]))["picture_key"] is None

    async def test_another_items_add_is_not_joined(self, api_client, budget, net):
        await _switch_on(api_client)
        _serving(net, _png())
        tent = await _add(api_client, budget, name="Tent")
        poles = await _add(api_client, budget, url=TENT)
        r = await self._read(
            api_client, budget, poles, take_picture=True, batch=tent["change_batch"]
        )
        assert r.status_code == 200, r.text
        assert (await _item(api_client, budget, poles["id"]))["picture_key"] is None


class TestEndingPreview:
    """What the Bought and Let go dialogs say before anything is marked."""

    async def _poles(self, api_client, budget):
        return await _add(
            api_client, budget, cooling_days=30, client_today=date(2026, 10, 31).isoformat()
        )

    async def _preview(self, api_client, budget, item, **params):
        params.setdefault("today", TODAY.isoformat())
        return await api_client.get(f"{_url(budget)}/{item['id']}/ending", params=params)

    async def test_bought_today_after_the_cool_off(self, api_client, budget):
        poles = await self._poles(api_client, budget)
        r = await self._preview(api_client, budget, poles, outcome="bought", on=TODAY.isoformat())
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["ending"] == {
            "on": "2026-12-05",
            "days": 35,
            "vs_cooling": 5,
            "waited_out": True,
        }
        assert (body["figures"]["bought_after_cooling"], body["figures"]["bought_count"]) == (1, 1)
        assert body["in_window"] is True
        # Nothing was marked.
        assert (await _item(api_client, budget, poles["id"]))["status"] == "wanted"

    async def test_another_day_before_the_cool_off_ended(self, api_client, budget):
        poles = await self._poles(api_client, budget)
        r = await self._preview(api_client, budget, poles, outcome="bought", on="2026-11-22")
        assert r.json()["ending"]["vs_cooling"] == -8
        assert r.json()["figures"]["bought_after_cooling"] == 0

    async def test_a_day_before_it_was_added_says_why_not(self, api_client, budget):
        poles = await self._poles(api_client, budget)
        r = await self._preview(api_client, budget, poles, outcome="bought", on="2026-10-30")
        assert r.status_code == 422
        assert "added on 2026-10-31" in r.json()["detail"]

    async def test_let_go_today(self, api_client, budget):
        poles = await self._poles(api_client, budget)
        r = await self._preview(api_client, budget, poles, outcome="let_go")
        assert r.json()["ending"]["days"] == 35
        assert r.json()["figures"]["not_spent_total"] == 119.0
        assert r.json()["figures"]["let_go_count"] == 1


class TestTagCounts:
    async def test_each_tag_counts_its_items_by_status(self, api_client, budget):
        r = await api_client.post(f"{_url(budget)}/tags", json={"name": "Outdoors"})
        outdoors = r.json()
        assert (outdoors["wanted"], outdoors["bought"], outdoors["let_go"]) == (0, 0, 0)
        tags = [outdoors["id"]]
        await _add(api_client, budget, name="Tent", tag_ids=tags)
        await _add(api_client, budget, name="Stove", tag_ids=tags)
        poles = await _add(api_client, budget, name="Poles", tag_ids=tags)
        kayak = await _add(api_client, budget, name="Kayak", tag_ids=tags)
        today = {"client_today": TODAY.isoformat()}
        r = await api_client.post(
            f"{_url(budget)}/{poles['id']}/bought", json={"on": TODAY.isoformat(), **today}
        )
        assert r.status_code == 200, r.text
        await api_client.post(f"{_url(budget)}/{kayak['id']}/let-go", json=today)
        [listed] = (await api_client.get(f"{_url(budget)}/tags")).json()
        assert (listed["wanted"], listed["bought"], listed["let_go"]) == (2, 1, 1)


class TestTheSweep:
    async def test_a_named_picture_is_kept_and_one_let_go_is_kept_for_undo(
        self, api_client, budget, db_session, attachments_dir
    ):
        item = await _add(api_client, budget)
        await _upload(api_client, budget, item, _png())
        await _upload(api_client, budget, item, _png(80, 80))
        files = sorted((attachments_dir / "wishlist").rglob("*.webp"))
        assert len(files) == 2
        # Both older than a day: the current one is named, the replaced one
        # was let go just now (touched), so ⌘Z still finds it.
        long_ago = time.time() - 3 * 86400
        row = await db_session.get(WishlistItem, item["id"])
        current = attachments_dir / row.picture_path
        os.utime(current, (long_ago, long_ago))
        assert await sweep_orphaned_attachment_files(db_session) == 0
        assert all(f.exists() for f in files)
        # Past the grace, the unnamed one goes and the named one stays.
        ages_ago = time.time() - 40 * 86400
        for f in files:
            os.utime(f, (ages_ago, ages_ago))
        assert await sweep_orphaned_attachment_files(db_session) == 1
        assert current.exists()


class TestSnapshots:
    @pytest.fixture
    def snapshot_store(self, tmp_path, monkeypatch):
        backups = tmp_path / "backups"
        backups.mkdir()
        monkeypatch.setattr(app_settings, "BACKUPS_DIR", str(backups))
        return backups

    async def _export(self, api_client, budget) -> bytes:
        r = await api_client.get(f"/api/v1/budgets/{budget.id}/snapshot")
        assert r.status_code == 200, r.text
        return r.content

    async def test_the_file_does_not_carry_a_picture(self, api_client, budget):
        item = await _add(api_client, budget)
        await _upload(api_client, budget, item, _png())
        body = await self._export(api_client, budget)
        with zipfile.ZipFile(io.BytesIO(body)) as archive:
            [row] = [
                json.loads(line)
                for line in archive.read("tables/wishlist_items.ndjson").splitlines()
            ]
            assert not any(n.startswith("attachments/") for n in archive.namelist())
        assert row["name"] == "Trekking poles"
        assert row["picture_path"] is None

    async def test_a_restore_in_place_puts_the_pictures_back(
        self, api_client, budget, snapshot_store
    ):
        item = await _add(api_client, budget)
        key = (await _upload(api_client, budget, item, _png())).json()["picture_key"]
        body = await self._export(api_client, budget)
        r = await api_client.post(
            f"/api/v1/budgets/{budget.id}/snapshot/restore",
            files={"file": ("snapshot.igab.zip", body, "application/zip")},
            data={"confirm_name": budget.name},
        )
        assert r.status_code == 200, r.text
        assert (await _item(api_client, budget, item["id"]))["picture_key"] == key
        got = await api_client.get(f"{_url(budget)}/{item['id']}/picture")
        assert got.status_code == 200

    async def test_a_copy_starts_without_them(self, api_client, budget, db_session):
        item = await _add(api_client, budget)
        await _upload(api_client, budget, item, _png())
        body = await self._export(api_client, budget)
        r = await api_client.post(
            "/api/v1/budgets/import-snapshot",
            files={"file": ("snapshot.igab.zip", body, "application/zip")},
        )
        assert r.status_code in (200, 201), r.text
        copy = r.json()["budget_id"]
        rows = await db_session.execute(
            select(WishlistItem.picture_path).where(WishlistItem.budget_id == copy)
        )
        assert list(rows.scalars()) == [None]

    async def test_putting_them_back_touches_only_the_restored_budgets_items(
        self, api_client, budget, db_session
    ):
        """The pictures held aside are matched by id within the budget they
        were read from, never by id alone."""
        from igab.services.budget_snapshot import _reattach_pictures

        other = await create_budget(db_session, api_client.test_user)
        theirs = await _add(api_client, other)
        await _reattach_pictures(db_session, budget.id, {theirs["id"]: "wishlist/stray.webp"})
        row = await db_session.get(WishlistItem, theirs["id"], populate_existing=True)
        assert row is not None and row.picture_path is None
