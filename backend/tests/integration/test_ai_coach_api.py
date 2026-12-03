"""The coach: when it starts, how it is told to behave, and whose tone it
takes. With a scripted model, so what is asserted is what the server decides:
which conversations get the coaching paragraph, and what is in it."""

from .factories import create_user
from .test_ai_actions_api import _say
from .test_ai_actions_api import chat as chat  # noqa: F401  (the fixture)
from .test_budget_membership import as_user

ASK = "Should I buy this $350 standing desk?"
COACHED = "is weighing a purchase"


def _system(chat, turn: int = -1) -> str:
    return chat.sent[turn][0]["content"]


class TestWhenItStarts:
    async def test_a_question_about_buying_starts_it(self, chat):
        await chat.ask(ASK, _say("Let's look."))
        assert COACHED in _system(chat)
        assert "Never say they should or should not buy it" in _system(chat)

    async def test_any_other_question_does_not(self, chat):
        await chat.ask("Why is Groceries overspent?", _say("Because."))
        assert COACHED not in _system(chat)

    async def test_it_stays_on_for_the_replies_that_follow(self, chat):
        await chat.ask(ASK, _say("What is prompting this now?"))
        await chat.ask("it's on sale until Friday", _say("Would you want it at full price?"))
        assert COACHED in _system(chat)

    async def test_a_new_chat_starts_without_it(self, chat):
        await chat.ask(ASK, _say("Let's look."))
        chat.cid = None
        await chat.ask("What is Ready to Assign?", _say("$150."))
        assert COACHED not in _system(chat)

    async def test_switched_off_it_never_starts(self, chat, api_client):
        r = await api_client.put("/api/v1/settings/ai_coach_enabled", json={"value": "false"})
        assert r.status_code == 200
        await chat.ask(ASK, _say("Yes."))
        assert COACHED not in _system(chat)

    async def test_a_bare_link_starts_it_only_when_the_household_says_so(self, chat, api_client):
        await chat.ask("https://example.com/standing-desk", _say("A desk."))
        assert COACHED not in _system(chat)
        await api_client.put("/api/v1/settings/ai_coach_on_links", json={"value": "true"})
        chat.cid = None
        await chat.ask("https://example.com/standing-desk", _say("A desk."))
        assert COACHED in _system(chat)

    async def test_a_model_that_cannot_look_anything_up_is_not_asked_to(self, chat, monkeypatch):
        """Its first instruction is to fetch the figures. Without tools there
        are none to fetch, and a coach with no facts is just opinion."""
        from igab.integrations.ollama.client import OllamaClient
        from igab.services import ai_service as ai_service_module

        async def no_tools(self, model=None):
            return ["completion"]

        monkeypatch.setattr(OllamaClient, "capabilities", no_tools)
        ai_service_module.invalidate_capabilities()
        await chat.ask(ASK, _say("I can't look that up."))
        assert COACHED not in _system(chat)

    async def test_the_settings_are_on_or_off(self, api_client):
        for key in ("ai_coach_enabled", "ai_coach_on_links"):
            r = await api_client.put(f"/api/v1/settings/{key}", json={"value": "sometimes"})
            assert r.status_code == 422


class TestWhatItIsToldItMayOffer:
    async def test_the_wishlist_only_where_adding_a_wish_is_allowed(self, chat):
        await chat.ask(ASK, _say("Let's look."))
        assert "propose_add_wish" not in _system(chat)  # actions are off as shipped
        await chat.allow()
        chat.cid = None
        await chat.ask(ASK, _say("Let's look."))
        assert "offer to put it on their wishlist" in _system(chat)
        await chat.allow(add_wish="never")
        chat.cid = None
        await chat.ask(ASK, _say("Let's look."))
        assert "offer to put it on their wishlist" not in _system(chat)

    async def test_keeping_the_decision_only_where_there_is_a_memory(self, chat, api_client):
        await chat.ask(ASK, _say("Let's look."))
        assert "keep what they decided with the remember tool" in _system(chat)
        await api_client.put("/api/v1/settings/ai_memory_enabled", json={"value": "false"})
        chat.cid = None
        await chat.ask(ASK, _say("Let's look."))
        assert "keep what they decided" not in _system(chat)


class TestWhoseToneItTakes:
    async def test_gentle_until_someone_says_otherwise(self, chat):
        await chat.ask(ASK, _say("Let's look."))
        assert "ask one open question and wait for the answer" in _system(chat)

    async def test_each_person_sets_their_own(self, chat, api_client, db_session):
        r = await api_client.patch("/api/v1/auth/me", json={"coach_tone": "blunt"})
        assert r.status_code == 200 and r.json()["coach_tone"] == "blunt"
        await chat.ask(ASK, _say("Fun Money is empty."))
        assert "Ask at most one question" in _system(chat)

        # Someone else on the same budget is still spoken to gently.
        from .factories import add_budget_member

        partner = await create_user(db_session)
        await add_budget_member(db_session, chat.budget, partner)
        chat.cid = None
        with as_user(partner):
            await chat.ask(ASK, _say("Let's look."))
        assert "ask one open question and wait for the answer" in _system(chat)
        assert "Ask at most one question" not in _system(chat)

    async def test_it_is_told_who_it_is_talking_to(self, chat, api_client):
        await api_client.patch("/api/v1/auth/me", json={"display_name": "Jane Doe"})
        await chat.ask(ASK, _say("Let's look."))
        assert "Jane Doe is weighing a purchase." in _system(chat)


class TestWhatTheHouseholdEdited:
    async def test_their_opening_and_questions_reach_the_chat(self, chat, api_client):
        await api_client.put(
            "/api/v1/settings/ai_prompt_coach",
            json={"value": "{name} is mulling something over. Keep it short."},
        )
        await api_client.put(
            "/api/v1/settings/ai_prompt_coach_questions",
            json={"value": "# Ours\nwhether the cat would like it"},
        )
        await api_client.patch("/api/v1/auth/me", json={"display_name": "Jane Doe"})
        await chat.ask(ASK, _say("Let's look."))
        system = _system(chat)
        assert "Jane Doe is mulling something over. Keep it short." in system
        assert "whether the cat would like it" in system
        # The rules are said whatever they wrote.
        assert "Never say they should or should not buy it" in system

    async def test_resetting_brings_back_the_shipped_text(self, chat, api_client):
        await api_client.put("/api/v1/settings/ai_prompt_coach", json={"value": "Short."})
        await api_client.delete("/api/v1/settings/ai_prompt_coach")
        await chat.ask(ASK, _say("Let's look."))
        assert "thoughtful friend with the budget open" in _system(chat)


class TestOnesOwnAccount:
    async def test_it_says_the_tone_in_force_and_every_tone_there_is(self, api_client):
        me = (await api_client.get("/api/v1/auth/me")).json()
        assert me["coach_tone"] == "gentle"
        assert me["coach_tones"] == ["gentle", "balanced", "blunt"]

    async def test_a_tone_nobody_defined_is_refused(self, api_client):
        r = await api_client.patch("/api/v1/auth/me", json={"coach_tone": "savage"})
        assert r.status_code == 422
        assert (await api_client.get("/api/v1/auth/me")).json()["coach_tone"] == "gentle"

    async def test_anyone_can_set_the_name_they_go_by(self, api_client, db_session):
        """Not only an admin: the name is what the assistant calls a person."""
        plain = await create_user(db_session)
        with as_user(plain):
            r = await api_client.patch("/api/v1/auth/me", json={"display_name": "  Sam Rivera "})
            assert r.status_code == 200 and r.json()["display_name"] == "Sam Rivera"
        await db_session.refresh(plain)
        assert plain.display_name == "Sam Rivera"

    async def test_a_blank_name_clears_it_and_an_absent_one_leaves_it(self, api_client):
        await api_client.patch("/api/v1/auth/me", json={"display_name": "Jane Doe"})
        r = await api_client.patch("/api/v1/auth/me", json={"coach_tone": "balanced"})
        assert r.json()["display_name"] == "Jane Doe"
        r = await api_client.patch("/api/v1/auth/me", json={"display_name": "   "})
        assert r.json()["display_name"] is None

    async def test_it_changes_nobody_else(self, api_client, db_session):
        other = await create_user(db_session)
        await api_client.patch(
            "/api/v1/auth/me", json={"display_name": "Jane", "coach_tone": "blunt"}
        )
        await db_session.refresh(other)
        assert (other.display_name, other.coach_tone) == (None, None)

    async def test_it_cannot_grant_itself_anything(self, api_client, db_session):
        plain = await create_user(db_session)
        with as_user(plain):
            r = await api_client.patch("/api/v1/auth/me", json={"is_admin": True, "email": "x@y.z"})
            assert r.status_code == 200
        await db_session.refresh(plain)
        assert plain.is_admin is False and plain.email != "x@y.z"
