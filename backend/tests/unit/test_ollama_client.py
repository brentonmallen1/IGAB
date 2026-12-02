import asyncio
import json

import httpx
import pytest
import respx

from igab.integrations.ollama.client import OllamaClient

HOST = "http://ollama.test:11434"


@pytest.fixture
def client() -> OllamaClient:
    return OllamaClient(HOST, "gemma4")


class TestGeneratePayload:
    @respx.mock
    async def test_minimal_payload_omits_optional_fields(self, client):
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, json={"response": "ok"})
        )
        result = await client.generate("hello")
        assert result == "ok"
        payload = json.loads(route.calls[0].request.content)
        assert payload == {"model": "gemma4", "prompt": "hello", "stream": True}
        for absent in ("system", "images", "format", "think", "options"):
            assert absent not in payload

    @respx.mock
    async def test_full_payload_shape(self, client):
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, json={"response": "{}"})
        )
        await client.generate(
            "prompt",
            "system prompt",
            images=["aGVsbG8="],
            format="json",
            think=True,
            options={"temperature": 0, "num_ctx": 8192},
        )
        payload = json.loads(route.calls[0].request.content)
        assert payload["system"] == "system prompt"
        assert payload["images"] == ["aGVsbG8="]
        assert payload["format"] == "json"
        assert payload["think"] is True
        assert payload["options"] == {"temperature": 0, "num_ctx": 8192}

    @respx.mock
    async def test_think_false_is_sent_but_none_is_omitted(self, client):
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, json={"response": "ok"})
        )
        await client.generate("p", think=False)
        assert json.loads(route.calls[0].request.content)["think"] is False
        await client.generate("p", think=None)
        assert "think" not in json.loads(route.calls[1].request.content)

    @respx.mock
    async def test_http_error_raises(self, client):
        respx.post(f"{HOST}/api/generate").mock(return_value=httpx.Response(500))
        with pytest.raises(httpx.HTTPStatusError):
            await client.generate("p")


class TestShow:
    @respx.mock
    async def test_capabilities_parsed(self, client):
        respx.post(f"{HOST}/api/show").mock(
            return_value=httpx.Response(
                200, json={"capabilities": ["completion", "vision", "thinking"]}
            )
        )
        assert await client.capabilities() == ["completion", "vision", "thinking"]

    @respx.mock
    async def test_missing_capabilities_returns_none(self, client):
        respx.post(f"{HOST}/api/show").mock(
            return_value=httpx.Response(200, json={"modelfile": "..."})
        )
        assert await client.capabilities() is None

    @respx.mock
    async def test_server_error_returns_none(self, client):
        respx.post(f"{HOST}/api/show").mock(return_value=httpx.Response(500))
        assert await client.capabilities() is None

    @respx.mock
    async def test_show_targets_requested_model(self, client):
        route = respx.post(f"{HOST}/api/show").mock(
            return_value=httpx.Response(200, json={"capabilities": []})
        )
        await client.show("other-model")
        assert json.loads(route.calls[0].request.content)["model"] == "other-model"


class TestOllamaErrors:
    @respx.mock
    async def test_the_reason_ollama_gave_is_kept(self, client):
        """The job used to say "Server error '500 Internal Server Error'" and
        nothing more."""
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                500, json={"error": "model runner has unexpectedly stopped"}
            )
        )
        with pytest.raises(httpx.HTTPStatusError, match="unexpectedly stopped") as exc:
            await client.generate("p")
        assert exc.value.response.status_code == 500

    @respx.mock
    async def test_a_repeat_limit_before_the_stream_is_a_stop_not_a_fault(self, client):
        """gemma4:12b at temperature 0 looped until Ollama aborted it. The
        same call loops the same way, so it must not read as a server fault
        the worker retries."""
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                500, json={"error": "prediction aborted, token repeat limit reached"}
            )
        )
        assert await client.generate("p") == ""
        assert client.last_meta == {"done_reason": "repeat_limit"}

    @respx.mock
    async def test_a_body_without_a_reason_still_raises(self, client):
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(502, text="bad gateway")
        )
        with pytest.raises(httpx.HTTPStatusError):
            await client.generate("p")

    @respx.mock
    async def test_chat_keeps_the_reason_too(self, client):
        respx.post(f"{HOST}/api/chat").mock(
            return_value=httpx.Response(400, json={"error": "model does not support tools"})
        )
        with pytest.raises(httpx.HTTPStatusError, match="does not support tools"):
            async for _ in client.chat_stream([{"role": "user", "content": "hi"}]):
                pass


def ndjson(*chunks: dict) -> bytes:
    return b"".join(json.dumps(chunk).encode() + b"\n" for chunk in chunks)


class SlowStream(httpx.AsyncByteStream):
    """Sends one chunk, then nothing for longer than the test's deadline."""

    def __init__(self, first: bytes) -> None:
        self.first = first

    async def __aiter__(self):
        yield self.first
        await asyncio.sleep(5)
        yield ndjson({"response": "never", "done": True})


class TestStreaming:
    @respx.mock
    async def test_chunks_are_joined_and_the_final_line_gives_the_meta(self, client):
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                200,
                content=ndjson(
                    {"response": "", "thinking": "Looking. "},
                    {"response": "", "thinking": "Done."},
                    {"response": '{"total": '},
                    {"response": "1}"},
                    {"response": "", "done": True, "done_reason": "stop", "eval_count": 9},
                ),
            )
        )
        assert await client.generate("p") == '{"total": 1}'
        assert client.last_meta == {
            "thinking": "Looking. Done.",
            "done_reason": "stop",
            "eval_count": 9,
        }

    @respx.mock
    async def test_a_stop_check_ends_the_stream_with_its_reason(self, client):
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                200,
                content=ndjson(
                    {"response": '{"a": {"x": 1}'},
                    {"response": ', "b": {"x": 1}'},
                    {"response": ', "c": 3}', "done": True, "done_reason": "stop"},
                ),
            )
        )
        seen: list[str] = []

        def stop_on_second(answer: str) -> str | None:
            seen.append(answer)
            return "repetition" if len(seen) == 2 else None

        assert (
            await client.generate("p", stop_when=stop_on_second) == '{"a": {"x": 1}, "b": {"x": 1}'
        )
        assert client.last_meta == {"done_reason": "repetition"}

    @respx.mock
    async def test_the_deadline_keeps_what_arrived(self, client):
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, stream=SlowStream(ndjson({"response": '{"total": 4'})))
        )
        assert await client.generate("p", timeout=0.2) == '{"total": 4'
        assert client.last_meta == {"done_reason": "deadline"}

    @respx.mock
    async def test_an_error_line_raises_as_the_500_it_would_have_been(self, client):
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                200, content=ndjson({"response": "{"}, {"error": "model runner crashed"})
            )
        )
        with pytest.raises(httpx.HTTPStatusError, match="model runner crashed") as raised:
            await client.generate("p")
        assert raised.value.response.status_code == 500

    @respx.mock
    async def test_a_repeat_limit_mid_stream_keeps_what_arrived(self, client):
        """A cropped long receipt looped inside one description; the right
        total had already streamed when Ollama aborted."""
        respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(
                200,
                content=ndjson(
                    {"response": '{"total": 39.53, "line_items": [{"description": "1000_'},
                    {"error": "prediction aborted, token repeat limit reached"},
                ),
            )
        )
        answer = await client.generate("p")
        assert answer.startswith('{"total": 39.53')
        assert client.last_meta == {"done_reason": "repeat_limit"}


class TestTimeouts:
    @respx.mock
    async def test_the_stall_timeout_is_never_cut_to_the_deadline(self, client):
        """Below it the deadline always fires first, so the two never race."""
        route = respx.post(f"{HOST}/api/generate").mock(
            return_value=httpx.Response(200, content=ndjson({"response": "{}", "done": True}))
        )
        await client.generate("p", timeout=30)
        assert route.calls[0].request.extensions["timeout"]["read"] == 120.0


class TestChatStream:
    """/api/chat, streamed: pieces as they arrive, then the whole message."""

    @respx.mock
    async def test_pieces_arrive_in_order_then_the_whole_message(self, client):
        route = respx.post(f"{HOST}/api/chat").mock(
            return_value=httpx.Response(
                200,
                content=ndjson(
                    {"message": {"thinking": "Check November. "}},
                    {"message": {"thinking": "Then the shops."}},
                    {"message": {"content": "Groceries is "}},
                    {"message": {"content": "over."}},
                    {"done": True, "done_reason": "stop", "prompt_eval_count": 40, "eval_count": 9},
                ),
            )
        )
        got = [p async for p in client.chat_stream([{"role": "user", "content": "hi"}])]
        assert json.loads(route.calls[0].request.content)["stream"] is True
        assert got[:-1] == [
            ("thinking", "Check November. "),
            ("thinking", "Then the shops."),
            ("content", "Groceries is "),
            ("content", "over."),
        ]
        assert got[-1] == ("message", {"role": "assistant", "content": "Groceries is over."})
        assert client.last_meta == {
            "done_reason": "stop",
            "prompt_eval_count": 40,
            "eval_count": 9,
            "thinking": "Check November. Then the shops.",
        }

    @respx.mock
    async def test_tool_calls_ride_on_the_whole_message(self, client):
        call = {"function": {"name": "get_budget_month", "arguments": {"month": "2026-11"}}}
        respx.post(f"{HOST}/api/chat").mock(
            return_value=httpx.Response(
                200,
                content=ndjson({"message": {"content": "", "tool_calls": [call]}}, {"done": True}),
            )
        )
        got = [p async for p in client.chat_stream([], tools=[{"type": "function"}])]
        assert got == [("message", {"role": "assistant", "content": "", "tool_calls": [call]})]

    @respx.mock
    async def test_a_failure_after_the_200_raises(self, client):
        respx.post(f"{HOST}/api/chat").mock(
            return_value=httpx.Response(
                200, content=ndjson({"message": {"content": "Gro"}}, {"error": "out of memory"})
            )
        )
        with pytest.raises(httpx.HTTPStatusError, match="out of memory"):
            async for _ in client.chat_stream([]):
                pass
