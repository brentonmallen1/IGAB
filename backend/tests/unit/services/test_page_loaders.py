"""Loading a page in a headless browser over the DevTools Protocol: a fresh
tab for each page, every request it makes put to the guard, and nothing
handed on that the guard would not allow."""

import asyncio
import base64
import contextlib
import json

import httpx
import pytest

from igab.ai import web
from igab.services import page_loaders
from igab.services.page_loaders import Browser
from igab.services.web_reader import WebReader

DESK = "https://shop.example.com/desk"
PUBLIC = "93.184.216.34"
PAGE = "<html><head><title>Oak desk</title></head><body><p>Solid oak.</p></body></html>"
SOCKET = "ws://obscura.lan:9222"


@pytest.fixture(autouse=True)
def quick(monkeypatch):
    monkeypatch.setattr(web, "BROWSER_SETTLE_S", 0)
    monkeypatch.setattr(page_loaders, "_LOAD_WAIT_S", 0.2)


class FakeBrowser:
    """Plays a browser's side of the protocol, as Chrome does it: the page's
    own request is paused first, and the navigation answers once it is let
    through; then the page asks for what it embeds."""

    def __init__(
        self,
        *,
        html: str = PAGE,
        final: str | None = None,
        embeds: tuple[str, ...] = (),
        status: int = 200,
        loads: bool = True,
        refuse: frozenset[str] = frozenset(),
        children: dict[str, tuple[str, ...]] | None = None,
        child_refuse: frozenset[str] = frozenset(),
        remote_ip: str = PUBLIC,
        popup: bool = False,
        silent: frozenset[str] = frozenset(),
        picture: bytes = b"\xff\xd8jpeg",
    ) -> None:
        self.html = html
        self.final = final
        self.embeds = embeds
        self.status = status
        self.loads = loads
        self.refuse = refuse
        #: Frames the page starts, by session, and what each asks for.
        self.children = children or {}
        self.child_refuse = child_refuse
        self.remote_ip = remote_ip
        self.popup = popup
        #: Methods the browser never answers.
        self.silent = silent
        self.picture = picture
        self.resumed: list[str] = []
        self.closed: list[str] = []
        self.connected: list[str] = []
        self.calls: list[dict] = []
        self.continued: list[str] = []
        self.failed: list[str] = []
        self._out: asyncio.Queue[str | None] = asyncio.Queue()
        self._paused: dict[str, tuple[str, str]] = {}
        self._navigation: int | None = None

    @contextlib.asynccontextmanager
    async def connect(self, address: str, **options):
        assert options["proxy"] is None, "the browser is never reached through a proxy"
        self.connected.append(address)
        self.headers = options["additional_headers"]
        try:
            yield self
        finally:
            self._out.put_nowait(None)

    # The socket.
    async def send(self, raw: str) -> None:
        message = json.loads(raw)
        self.calls.append(message)
        if message["method"] in self.silent:
            return
        child = message.get("sessionId") not in (None, "s1")
        if message["method"] in self.refuse or (child and message["method"] in self.child_refuse):
            self._answer(message["id"], error="not supported")
            return
        result = self._handle(message)
        if result is not None:
            self._answer(message["id"], result)

    def __aiter__(self):
        return self

    async def __anext__(self) -> str:
        item = await self._out.get()
        if item is None:
            raise StopAsyncIteration
        return item

    def _answer(self, number: int, result: dict | None = None, *, error: str | None = None):
        body = {"id": number, "error": {"message": error}} if error else {"id": number}
        if not error:
            body["result"] = result or {}
        self._out.put_nowait(json.dumps(body))

    def _event(self, method: str, params: dict, session: str | None = "s1") -> None:
        body: dict = {"method": method, "params": params}
        if session:
            body["sessionId"] = session
        self._out.put_nowait(json.dumps(body))

    def _pause(self, link: str, session: str = "s1") -> None:
        number = f"r{len(self._paused)}"
        self._paused[number] = (link, session)
        self._event("Fetch.requestPaused", {"requestId": number, "request": {"url": link}}, session)

    def _handle(self, message: dict) -> dict | None:  # noqa: C901 — one branch per method
        method, params = message["method"], message.get("params", {})
        if method == "Target.createBrowserContext":
            return {"browserContextId": "ctx"}
        if method == "Target.createTarget":
            assert params["browserContextId"] == "ctx", "each page gets a fresh context"
            return {"targetId": "t1"}
        if method == "Target.attachToTarget":
            return {"sessionId": "s1"}
        if method == "Page.getFrameTree":
            return {"frameTree": {"frame": {"id": "main"}}}
        if method == "Page.navigate":
            self._navigation = message["id"]
            self._pause(params["url"])
            return None
        if method == "Page.captureScreenshot":
            return {"data": base64.b64encode(self.picture).decode()}
        if method == "Runtime.runIfWaitingForDebugger":
            self.resumed.append(message["sessionId"])
            for link in self.children.get(message["sessionId"], ()):
                self._pause(link, message["sessionId"])
            return {}
        if method == "Target.closeTarget":
            self.closed.append(params["targetId"])
            return {}
        if method in ("Fetch.continueRequest", "Fetch.failRequest"):
            link, session = self._paused[params["requestId"]]
            assert session == message.get("sessionId"), "answered in the session that paused it"
            (self.continued if method == "Fetch.continueRequest" else self.failed).append(link)
            if params["requestId"] == "r0":
                self._navigated(ok=method == "Fetch.continueRequest")
            return {}
        if method == "Runtime.evaluate":
            if params["expression"] == "location.href":
                return {"result": {"value": self.final or self._paused["r0"][0]}}
            return {"result": {"value": self.html}}
        return {}

    def _navigated(self, *, ok: bool) -> None:
        assert self._navigation is not None
        if not ok:
            self._answer(self._navigation, {"errorText": "net::ERR_BLOCKED_BY_CLIENT"})
            return
        self._answer(self._navigation, {"frameId": "main"})
        self._event(
            "Network.responseReceived",
            {
                "type": "Document",
                "frameId": "main",
                "response": {"status": self.status, "remoteIPAddress": self.remote_ip},
            },
        )
        for link in self.embeds:
            self._pause(link)
        for child in self.children:
            self._event(
                "Target.attachedToTarget",
                {"sessionId": child, "waitingForDebugger": True, "targetInfo": {"type": "iframe"}},
            )
        if self.popup:
            self._event(
                "Target.targetCreated",
                {
                    "targetInfo": {
                        "targetId": "t2",
                        "type": "page",
                        "openerId": "t1",
                        "browserContextId": "ctx",
                    }
                },
                session=None,
            )
        if self.loads:
            self._event("Page.loadEventFired", {})

    def methods(self) -> list[str]:
        return [c["method"] for c in self.calls]


class Names:
    def __init__(self, extra: dict[str, list[str]] | None = None) -> None:
        self.names = {"shop.example.com": [PUBLIC]} | (extra or {})

    async def resolve(self, host: str, port: int) -> list[str]:
        if host not in self.names:
            raise OSError("no such host")
        return self.names[host]


def guard(names: Names | None = None):
    return WebReader([DESK], resolve=(names or Names()).resolve).guard


class TestLoadingInTheBrowser:
    async def test_the_page_comes_back_as_the_browser_drew_it(self):
        browser = FakeBrowser()
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.html == PAGE and loaded.url == DESK and loaded.via == "browser"
        assert browser.connected == [SOCKET]

    async def test_a_token_goes_with_the_connection(self):
        browser = FakeBrowser()
        await Browser(SOCKET, token="t" * 40, connect=browser.connect).load(DESK, guard())
        assert browser.headers == {"Authorization": "Bearer " + "t" * 40}

    async def test_no_token_no_header(self):
        browser = FakeBrowser()
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert browser.headers == {}

    async def test_each_page_gets_a_fresh_tab_that_is_closed_after(self):
        browser = FakeBrowser()
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        methods = browser.methods()
        assert methods.index("Target.createBrowserContext") < methods.index("Target.createTarget")
        assert "Target.closeTarget" in methods and "Target.disposeBrowserContext" in methods

    async def test_every_request_is_paused_before_the_page_is_asked_for(self):
        browser = FakeBrowser()
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        methods = browser.methods()
        assert methods.index("Fetch.enable") < methods.index("Page.navigate")
        (enable,) = [c for c in browser.calls if c["method"] == "Fetch.enable"]
        assert enable["params"]["patterns"] == [{"urlPattern": "*"}]

    async def test_what_the_page_asks_for_inside_the_network_is_refused(self):
        browser = FakeBrowser(
            embeds=(
                "https://cdn.example.com/style.css",
                "http://192.168.1.1/admin",
                "https://router.example.com/x",
                "file:///etc/passwd",
            )
        )
        names = Names({"cdn.example.com": ["93.184.216.40"], "router.example.com": ["10.0.0.1"]})
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard(names))
        assert browser.continued == [DESK, "https://cdn.example.com/style.css"]
        assert sorted(browser.failed) == sorted(
            ["http://192.168.1.1/admin", "https://router.example.com/x", "file:///etc/passwd"]
        )

    async def test_a_page_that_ends_up_inside_the_network_is_not_handed_on(self):
        browser = FakeBrowser(final="http://192.168.1.1/admin")
        with pytest.raises(web.Refused, match="public internet"):
            await Browser(SOCKET, connect=browser.connect).load(DESK, guard())

    async def test_a_page_the_site_turned_away(self):
        browser = FakeBrowser(status=403)
        with pytest.raises(web.Refused, match="403"):
            await Browser(SOCKET, connect=browser.connect).load(DESK, guard())

    async def test_a_page_that_never_says_it_has_loaded_is_read_anyway(self):
        browser = FakeBrowser(loads=False)
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.html == PAGE

    async def test_a_browser_without_the_extras_still_reads_a_page(self):
        """Obscura has no frame tree or lifecycle switch by these names in
        some builds; neither is needed to read a page."""
        browser = FakeBrowser(
            refuse=frozenset(
                {"Page.getFrameTree", "Network.enable", "Page.setLifecycleEventsEnabled"}
            )
        )
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.html == PAGE

    async def test_a_browser_that_cannot_pause_requests_is_not_used(self):
        browser = FakeBrowser(refuse=frozenset({"Fetch.enable"}))
        with pytest.raises(page_loaders._CdpError):
            await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert "Page.navigate" not in browser.methods()

    async def test_a_long_page_is_cut_to_the_limit(self, monkeypatch):
        monkeypatch.setattr(web, "MAX_BYTES", 50)
        browser = FakeBrowser(html="<title>x</title>" + "y" * 500)
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert len(loaded.html) == 50


class TestWhatThePageStarts:
    async def test_a_frames_requests_are_paused_and_checked_too(self, monkeypatch):
        # Long enough after the load for the frame's requests to be answered.
        monkeypatch.setattr(web, "BROWSER_SETTLE_S", 0.05)
        browser = FakeBrowser(
            children={"frame1": ("https://cdn.example.com/x.js", "http://192.168.1.1/admin")}
        )
        names = Names({"cdn.example.com": ["93.184.216.40"]})
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard(names))
        frame = [c["method"] for c in browser.calls if c.get("sessionId") == "frame1"]
        # Paused before it is let run.
        assert frame.index("Fetch.enable") < frame.index("Runtime.runIfWaitingForDebugger")
        assert "https://cdn.example.com/x.js" in browser.continued
        assert "http://192.168.1.1/admin" in browser.failed

    async def test_a_frame_whose_requests_cannot_be_paused_is_never_let_run(self, monkeypatch):
        monkeypatch.setattr(web, "BROWSER_SETTLE_S", 0.05)
        browser = FakeBrowser(
            children={"frame1": ("http://192.168.1.1/admin",)},
            child_refuse=frozenset({"Fetch.enable"}),
        )
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.html == PAGE
        assert browser.resumed == []
        assert "http://192.168.1.1/admin" not in browser.continued

    async def test_a_window_the_page_opens_is_closed(self):
        browser = FakeBrowser(popup=True)
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert "t2" in browser.closed
        (script,) = [
            c for c in browser.calls if c["method"] == "Page.addScriptToEvaluateOnNewDocument"
        ]
        assert "window.open" in script["params"]["source"]

    async def test_an_answer_from_inside_the_network_throws_the_page_away(self):
        """The browser looks a name up again for itself; a name that answered
        the guard with a public address and the browser with a private one
        is caught by where the answer came from."""
        browser = FakeBrowser(remote_ip="192.168.1.1")
        with pytest.raises(web.Refused, match="your own network"):
            await Browser(SOCKET, connect=browser.connect).load(DESK, guard())

    async def test_a_host_allowed_once_is_asked_about_again(self):
        asked: list[str] = []
        check = guard()

        async def counting(link: str) -> str:
            asked.append(link)
            return await check(link)

        browser = FakeBrowser(embeds=("https://shop.example.com/a.css",) * 3)
        await Browser(SOCKET, connect=browser.connect).load(DESK, counting)
        assert asked.count("https://shop.example.com/a.css") == 3

    async def test_a_page_reaching_for_too_many_hosts(self, monkeypatch):
        monkeypatch.setattr(page_loaders, "_MAX_HOSTS", 2)
        names = Names({f"h{i}.example.com": ["93.184.216.40"] for i in range(3)})
        browser = FakeBrowser(embeds=tuple(f"https://h{i}.example.com/x" for i in range(3)))
        await Browser(SOCKET, connect=browser.connect).load(DESK, guard(names))
        # The page's own host and one more; the rest are refused unasked.
        assert browser.continued == [DESK, "https://h0.example.com/x"]
        assert sorted(browser.failed) == ["https://h1.example.com/x", "https://h2.example.com/x"]


class TestAPictureOfThePage:
    async def test_none_unless_asked(self):
        browser = FakeBrowser()
        loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.screenshot is None
        assert "Page.captureScreenshot" not in browser.methods()

    async def test_taken_at_a_desktop_size_after_the_page_is_read(self):
        browser = FakeBrowser()
        loaded = await Browser(SOCKET, screenshot=True, connect=browser.connect).load(DESK, guard())
        assert loaded.screenshot == b"\xff\xd8jpeg"
        (size,) = [c for c in browser.calls if c["method"] == "Emulation.setDeviceMetricsOverride"]
        assert size["params"]["width"] == 1280
        (shot,) = [c for c in browser.calls if c["method"] == "Page.captureScreenshot"]
        assert shot["params"]["format"] == "jpeg"

    async def test_a_png_where_the_browser_makes_no_jpeg(self):
        class PngOnly(FakeBrowser):
            def _handle(self, message):
                if message["method"] == "Page.captureScreenshot":
                    if message["params"]["format"] == "jpeg":
                        self._answer(message["id"], error="unsupported")
                        return None
                return super()._handle(message)

        browser = PngOnly(picture=b"\x89PNGdata")
        loaded = await Browser(SOCKET, screenshot=True, connect=browser.connect).load(DESK, guard())
        assert loaded.screenshot == b"\x89PNGdata"

    async def test_one_too_large_to_keep_is_not_kept(self, monkeypatch):
        monkeypatch.setattr(web, "MAX_SCREENSHOT_BYTES", 4)
        browser = FakeBrowser(picture=b"0123456789")
        loaded = await Browser(SOCKET, screenshot=True, connect=browser.connect).load(DESK, guard())
        assert loaded.screenshot is None and loaded.html == PAGE

    async def test_one_that_cannot_be_taken_costs_only_the_picture(self):
        browser = FakeBrowser(refuse=frozenset({"Page.captureScreenshot"}))
        loaded = await Browser(SOCKET, screenshot=True, connect=browser.connect).load(DESK, guard())
        assert loaded.screenshot is None and loaded.html == PAGE


class TestABrowserThatMisbehaves:
    async def test_one_that_stops_answering_does_not_hold_the_chat_after(self, monkeypatch):
        monkeypatch.setattr(page_loaders, "_CLEANUP_S", 0.05)
        browser = FakeBrowser(silent=frozenset({"Target.closeTarget"}))
        async with asyncio.timeout(2):
            loaded = await Browser(SOCKET, connect=browser.connect).load(DESK, guard())
        assert loaded.html == PAGE

    async def test_messages_in_no_known_shape_are_dropped(self):
        class Socket:
            def __init__(self) -> None:
                self.lines = [
                    "not json",
                    "[1, 2]",
                    json.dumps({"id": 1, "error": "plain words"}),
                    json.dumps({"id": 2, "result": {"ok": True}}),
                ]

            async def send(self, raw: str) -> None:
                pass

            def __aiter__(self):
                return self

            async def __anext__(self) -> str:
                if not self.lines:
                    await asyncio.sleep(3600)
                return self.lines.pop(0)

        cdp = page_loaders._Cdp(Socket())
        first = asyncio.ensure_future(cdp.call("A"))
        second = asyncio.ensure_future(cdp.call("B"))
        listening = asyncio.create_task(cdp.listen())
        with pytest.raises(page_loaders._CdpError, match="plain words"):
            await first
        assert await second == {"ok": True}
        listening.cancel()

    async def test_a_closed_connection_fails_at_once(self):
        class Gone:
            async def send(self, raw: str) -> None:
                pass

            def __aiter__(self):
                return self

            async def __anext__(self) -> str:
                raise StopAsyncIteration

        cdp = page_loaders._Cdp(Gone())
        await cdp.listen()
        with pytest.raises(ConnectionError):
            await cdp.call("Page.enable")


class TestFindingTheBrowser:
    async def test_a_socket_address_is_used_as_it_is(self):
        assert await Browser("wss://browser.lan/devtools/browser").socket() == (
            "wss://browser.lan/devtools/browser"
        )

    async def test_chrome_is_asked_for_its_socket_and_reached_by_the_name_given(self):
        def answer(request: httpx.Request) -> httpx.Response:
            assert str(request.url) == "http://chrome.lan:9222/json/version"
            return httpx.Response(
                200,
                json={"webSocketDebuggerUrl": "ws://127.0.0.1:9222/devtools/browser/abc"},
            )

        browser = Browser("http://chrome.lan:9222", transport=httpx.MockTransport(answer))
        assert await browser.socket() == "ws://chrome.lan:9222/devtools/browser/abc"


class TestTriedFirst:
    def reader(self, browser: FakeBrowser, direct) -> WebReader:
        return WebReader(
            [f"look at {DESK}"],
            loaders=[Browser(SOCKET, connect=browser.connect)],
            resolve=Names().resolve,
            transport=httpx.MockTransport(direct),
        )

    async def test_the_browser_is_asked_before_the_site(self):
        asked: list[httpx.Request] = []
        page = await self.reader(FakeBrowser(), asked.append).read(DESK)
        assert page["title"] == "Oak desk" and asked == []

    async def test_a_browser_that_is_down_falls_back_to_asking_directly(self):
        class Down(FakeBrowser):
            @contextlib.asynccontextmanager
            async def connect(self, address, **options):
                raise OSError("connection refused")
                yield self

        def direct(request: httpx.Request) -> httpx.Response:
            body = b"<title>Directly</title><body>x</body>"
            return httpx.Response(
                200, stream=httpx.ByteStream(body), headers={"content-type": "text/html"}
            )

        page = await self.reader(Down(), direct).read(DESK)
        assert page["title"] == "Directly"

    async def test_helpers_that_hang_leave_the_plain_request_its_time(self, monkeypatch):
        class Hangs:
            via = "hangs"
            timeout = 30.0

            async def load(self, url, guard):
                await asyncio.sleep(3600)

        def direct(request: httpx.Request) -> httpx.Response:
            body = b"<title>Directly</title><body>x</body>"
            return httpx.Response(
                200, stream=httpx.ByteStream(body), headers={"content-type": "text/html"}
            )

        # A deadline that leaves the helpers a fifth of a second between them.
        monkeypatch.setattr(web, "READ_DEADLINE_S", web.TIMEOUT_S + 0.2)
        reader = WebReader(
            [f"look at {DESK}"],
            loaders=[Hangs(), Hangs()],
            resolve=Names().resolve,
            transport=httpx.MockTransport(direct),
        )
        async with asyncio.timeout(2):
            page = await reader.read(DESK)
        assert page["title"] == "Directly"

    async def test_a_link_into_the_network_never_reaches_the_browser(self):
        browser = FakeBrowser()
        inside = "http://192.168.1.1/admin"
        reader = WebReader(
            [inside], loaders=[Browser(SOCKET, connect=browser.connect)], resolve=Names().resolve
        )
        with pytest.raises(web.Refused, match="public internet"):
            await reader.read(inside)
        assert browser.connected == []
