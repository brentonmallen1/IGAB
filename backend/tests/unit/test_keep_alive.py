"""How long Ollama keeps a model loaded: the choices, what is sent, and that
every client the app builds carries it."""

import json
from pathlib import Path
from unittest.mock import AsyncMock, MagicMock

import httpx
import pytest
import respx
from fastapi import HTTPException

from igab.ai import keep_alive
from igab.ai.gateway import AIGateway
from igab.api.v1.settings import _validate_setting
from igab.integrations.ollama.client import OllamaClient
from igab.services.ai_service import AIService
from igab.services.settings_service import DEFAULTS

HOST = "http://ollama.test:11434"


def test_choices_match_the_shared_list():
    """The frontend labels the same list (components/settings/keepAlive.ts),
    checked against the same file by its own suite."""
    shared = json.loads(
        (Path(__file__).resolve().parents[3] / "shared" / "ai_keep_alive.json").read_text()
    )
    assert list(keep_alive.CHOICES) == shared["choices"]
    assert keep_alive.SETTING == shared["setting"]
    assert keep_alive.DEFAULT == shared["default"]


def test_the_default_is_a_choice_and_the_stored_default():
    assert keep_alive.DEFAULT in keep_alive.CHOICES
    assert DEFAULTS[keep_alive.SETTING] == keep_alive.DEFAULT


@pytest.mark.parametrize(
    ("stored", "sent"),
    [
        ("5m", "5m"),
        ("30m", "30m"),
        ("1h", "1h"),
        # Ollama reads a string as a Go duration; "-1" has no unit.
        ("-1", -1),
        # Nothing sent: the server's own OLLAMA_KEEP_ALIVE decides.
        ("ollama", None),
        (None, "30m"),
        ("", "30m"),
        ("2 days", "30m"),
    ],
)
def test_request_value(stored, sent):
    assert keep_alive.request_value(stored) == sent


class TestValidation:
    @pytest.mark.parametrize("value", keep_alive.CHOICES)
    def test_each_choice_is_accepted(self, value):
        _validate_setting(keep_alive.SETTING, value)

    @pytest.mark.parametrize("value", ["", "10m", "forever", "0", "-1m", "30M"])
    def test_anything_else_is_refused(self, value):
        with pytest.raises(HTTPException) as err:
            _validate_setting(keep_alive.SETTING, value)
        assert err.value.status_code == 422


class TestSent:
    @respx.mock
    async def test_generate_sends_it(self):
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, json={"response": "ok"})
        )
        await OllamaClient(HOST, "gemma4", keep_alive="1h").generate("hi")
        assert json.loads(route.calls[0].request.content)["keep_alive"] == "1h"

    @respx.mock
    async def test_chat_sends_it(self):
        route = respx.post(f"{HOST}/api/chat").mock(
            return_value=httpx.Response(
                200, content=json.dumps({"done": True, "message": {"content": "ok"}}) + "\n"
            )
        )
        client = OllamaClient(HOST, "gemma4", keep_alive=-1)
        async for _ in client.chat_stream([{"role": "user", "content": "hi"}]):
            pass
        assert json.loads(route.calls[0].request.content)["keep_alive"] == -1

    @respx.mock
    async def test_a_client_without_it_leaves_ollama_its_own(self):
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, json={"response": "ok"})
        )
        await OllamaClient(HOST, "gemma4").generate("hi")
        assert "keep_alive" not in json.loads(route.calls[0].request.content)


def _settings(values: dict[str, str]) -> MagicMock:
    merged = {**DEFAULTS, **values}
    settings = MagicMock()
    settings.get = AsyncMock(side_effect=lambda key: merged.get(key))
    return settings


class TestEveryClientCarriesIt:
    """Every client the app builds comes through `AIGateway.client`, so the
    chat, the main model and the receipt model all keep the model loaded."""

    async def test_gateway_default_and_chosen_model(self):
        gateway = AIGateway(_settings({keep_alive.SETTING: "1h"}))
        assert (await gateway.client()).keep_alive == "1h"
        assert (await gateway.client(model="other")).keep_alive == "1h"

    async def test_service_main_and_vision_clients(self):
        svc = AIService(
            session=MagicMock(),
            settings=_settings({keep_alive.SETTING: "-1", "ollama_vision_model": "moondream"}),
        )
        main = await svc._client()
        vision = await svc._vision_client()
        assert main.keep_alive == -1
        assert vision.keep_alive == -1
        assert vision.model == "moondream"

    async def test_unset_means_the_default(self):
        gateway = AIGateway(_settings({}))
        assert (await gateway.client()).keep_alive == keep_alive.DEFAULT
