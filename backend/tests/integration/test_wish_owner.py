"""Whose wish it is: whoever added it, unless they say otherwise, and the
household's when nobody in particular — in the API, in undo, and in what the
chat is told."""

from datetime import date

import pytest

from .factories import add_budget_member, create_budget, create_user
from .test_ai_actions_api import _action, _say
from .test_ai_actions_api import chat as chat  # noqa: F401  (the fixture)
from .test_ai_wishlist_tools import ADD, _run, _wishes
from .test_budget_membership import as_user

TODAY = date(2026, 9, 15)


@pytest.fixture
async def home(api_client, db_session):
    """A budget Jane Doe (the signed-in user) shares with Sam Rivera."""
    jane = api_client.test_user
    jane.display_name = "Jane Doe"
    sam = await create_user(db_session)
    sam.display_name = "Sam Rivera"
    budget = await create_budget(db_session, jane)
    await add_budget_member(db_session, budget, sam)
    await db_session.flush()
    budget.jane, budget.sam = jane, sam
    return budget


def _url(budget) -> str:
    return f"/api/v1/{budget.id}/wishlist"


async def _add(api_client, budget, **body):
    body.setdefault("name", "Kayak")
    body.setdefault("price", "600")
    body.setdefault("client_today", TODAY.isoformat())
    return await api_client.post(_url(budget), json=body)


class TestWhoseItIs:
    async def test_it_is_the_households_unless_someone_says_whose(self, api_client, home):
        """An item is one person's only when it is theirs; otherwise the
        household's. It used to default to whoever added it."""
        r = await _add(api_client, home)
        assert r.status_code == 201, r.text
        assert r.json()["owner_user_id"] is None

    async def test_whoever_adds_it_still_the_households(self, api_client, home):
        with as_user(home.sam):
            r = await _add(api_client, home)
        assert r.json()["owner_user_id"] is None

    async def test_or_the_adders_own_when_they_say_so(self, api_client, home):
        r = await _add(api_client, home, owner_user_id=str(home.jane.id))
        assert r.json()["owner_user_id"] == str(home.jane.id)

    async def test_or_someone_else_in_the_household(self, api_client, home):
        r = await _add(api_client, home, owner_user_id=str(home.sam.id))
        assert r.json()["owner_user_id"] == str(home.sam.id)

    async def test_or_the_household(self, api_client, home):
        r = await _add(api_client, home, owner_user_id=None)
        assert r.json()["owner_user_id"] is None

    async def test_never_someone_outside_it(self, api_client, db_session, home):
        stranger = await create_user(db_session)
        r = await _add(api_client, home, owner_user_id=str(stranger.id))
        assert r.status_code == 409
        assert "someone who uses this budget" in r.json()["detail"]

    async def test_it_is_served_in_the_list(self, api_client, home):
        await _add(api_client, home, owner_user_id=str(home.sam.id))
        (item,) = (await api_client.get(_url(home))).json()["items"]
        assert item["owner_user_id"] == str(home.sam.id)


class TestChangingIt:
    async def test_handed_to_someone_else_and_to_the_household(self, api_client, home):
        wish = (await _add(api_client, home)).json()
        r = await api_client.patch(
            f"{_url(home)}/{wish['id']}", json={"owner_user_id": str(home.sam.id)}
        )
        assert r.json()["owner_user_id"] == str(home.sam.id)
        r = await api_client.patch(f"{_url(home)}/{wish['id']}", json={"owner_user_id": None})
        assert r.json()["owner_user_id"] is None

    async def test_an_edit_that_does_not_mention_it_leaves_it(self, api_client, home):
        wish = (await _add(api_client, home, owner_user_id=str(home.sam.id))).json()
        r = await api_client.patch(f"{_url(home)}/{wish['id']}", json={"name": "Two kayaks"})
        assert r.json()["owner_user_id"] == str(home.sam.id)

    async def test_not_to_someone_outside_the_household(self, api_client, db_session, home):
        stranger = await create_user(db_session)
        wish = (await _add(api_client, home)).json()
        r = await api_client.patch(
            f"{_url(home)}/{wish['id']}", json={"owner_user_id": str(stranger.id)}
        )
        assert r.status_code == 409

    async def test_a_wish_kept_by_someone_who_left_still_takes_other_edits(
        self, api_client, db_session, home
    ):
        wish = (await _add(api_client, home, owner_user_id=str(home.sam.id))).json()
        r = await api_client.delete(f"/api/v1/{home.id}/members/{home.sam.id}")
        assert r.status_code == 204, r.text
        r = await api_client.patch(
            f"{_url(home)}/{wish['id']}",
            json={"name": "Two kayaks", "owner_user_id": str(home.sam.id)},
        )
        assert r.status_code == 200, r.text
        assert r.json()["name"] == "Two kayaks"

    async def test_a_priority_does_not_travel_with_the_item(self, api_client, home):
        """A priority is its owner's. Handed to Sam, who may already have
        one, the item arrives as one of Sam's ordinary items."""
        mine = (await _add(api_client, home, name="Kayak")).json()
        sams = (await _add(api_client, home, name="Grinder", owner_user_id=str(home.sam.id))).json()
        for item in (mine, sams):
            r = await api_client.post(
                f"{_url(home)}/{item['id']}/priority",
                json={"on": True, "client_today": TODAY.isoformat()},
            )
            assert r.status_code == 200, r.text
        r = await api_client.patch(
            f"{_url(home)}/{mine['id']}", json={"owner_user_id": str(home.sam.id)}
        )
        assert r.status_code == 200, r.text
        assert r.json()["is_priority"] is False
        items = {
            i["id"]: i["is_priority"] for i in (await api_client.get(_url(home))).json()["items"]
        }
        assert items == {mine["id"]: False, sams["id"]: True}

    async def test_undo_gives_it_back(self, api_client, home):
        wish = (await _add(api_client, home, owner_user_id=str(home.jane.id))).json()
        await api_client.patch(f"{_url(home)}/{wish['id']}", json={"owner_user_id": None})
        r = await api_client.post(f"/api/v1/{home.id}/changes/undo")
        assert r.status_code == 200, r.text
        (item,) = (await api_client.get(_url(home))).json()["items"]
        assert item["owner_user_id"] == str(home.jane.id)


class TestWhatTheChatIsTold:
    async def test_each_wish_says_whose_it_is(self, api_client, db_session, home):
        await _add(api_client, home, name="Kayak", owner_user_id=str(home.jane.id))
        await _add(api_client, home, name="Grinder", owner_user_id=str(home.sam.id))
        await _add(api_client, home, name="Sofa", owner_user_id=None)
        told = await _run(db_session, home, "list_wishes", {})
        whose = {w["name"]: w["owner"] for w in told["wishes"]}
        assert whose == {"Kayak": "Jane Doe", "Grinder": "Sam Rivera", "Sofa": "household"}
        assert "household = everyone's" in told["note"]

    async def test_a_wish_added_from_the_chat_is_the_households(self, chat, db_session):
        await chat.allow()
        action = _action(await chat.ask("add it", ADD, _say("Proposed.")))
        await chat.decide(action["id"], "confirm")
        (wish,) = await _wishes(db_session)
        assert wish.owner_user_id is None
