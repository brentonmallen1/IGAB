"""How the assistant sounds: each person's voice, the household's for
anyone who has not picked, in every answer and never someone else's."""

from .factories import add_budget_member, create_user
from .test_ai_actions_api import _say
from .test_ai_actions_api import chat as chat  # noqa: F401  (the fixture)
from .test_budget_membership import as_user


def _system(chat, turn: int = -1) -> str:
    return chat.sent[turn][0]["content"]


class TestOnesOwnVoice:
    async def test_the_household_s_until_one_is_picked(self, api_client):
        me = (await api_client.get("/api/v1/auth/me")).json()
        assert (me["assistant_voice"], me["assistant_voice_is_own"]) == ("warm", False)
        assert me["assistant_voices"] == ["steady", "warm", "playful", "dry", "cheer", "plain"]

    async def test_picking_one_and_going_back(self, api_client):
        r = await api_client.patch("/api/v1/auth/me", json={"assistant_voice": "dry"})
        assert (r.json()["assistant_voice"], r.json()["assistant_voice_is_own"]) == ("dry", True)
        r = await api_client.patch("/api/v1/auth/me", json={"assistant_voice": ""})
        assert (r.json()["assistant_voice"], r.json()["assistant_voice_is_own"]) == ("warm", False)

    async def test_one_nobody_defined_is_refused(self, api_client):
        r = await api_client.patch("/api/v1/auth/me", json={"assistant_voice": "savage"})
        assert r.status_code == 422

    async def test_the_household_default_follows_the_setting(self, api_client):
        r = await api_client.put("/api/v1/settings/ai_assistant_voice", json={"value": "plain"})
        assert r.status_code == 200, r.text
        assert (await api_client.get("/api/v1/auth/me")).json()["assistant_voice"] == "plain"
        bad = await api_client.put("/api/v1/settings/ai_assistant_voice", json={"value": "loud"})
        assert bad.status_code == 422


class TestEveryAnswer:
    async def test_the_voice_is_in_every_chat_not_only_coaching(self, chat):
        await chat.ask("why is Groceries over?", _say("It is."))
        assert "Your voice in this chat: Warm and encouraging" in _system(chat)

    async def test_the_household_s_reaches_the_chat(self, chat, api_client):
        await api_client.put("/api/v1/settings/ai_assistant_voice", json={"value": "plain"})
        await chat.ask("hi", _say("Hello."))
        assert "As few words as possible" in _system(chat)

    async def test_it_is_said_last_so_the_coach_cannot_talk_over_it(self, chat, api_client):
        await api_client.patch("/api/v1/auth/me", json={"assistant_voice": "plain"})
        await chat.ask("should I buy a $249 pair of headphones?", _say("Let's look."))
        system = _system(chat)
        assert "is weighing a purchase" in system
        assert system.index("Your voice in this chat") > system.index("is weighing a purchase")

    async def test_each_person_hears_their_own(self, chat, api_client, db_session):
        await api_client.patch("/api/v1/auth/me", json={"assistant_voice": "dry"})
        await chat.ask("hi", _say("Hello."))
        assert "Deadpan and a bit sarcastic" in _system(chat)

        partner = await create_user(db_session)
        await add_budget_member(db_session, chat.budget, partner)
        chat.cid = None
        with as_user(partner):
            await chat.ask("hi", _say("Hello."))
        assert "Warm and encouraging" in _system(chat)
        assert "Deadpan" not in _system(chat)
