"""Loading a page in a headless browser over the DevTools Protocol: a fresh
tab for each page, every request it makes put to the guard, and nothing
handed on that the guard would not allow."""

import asyncio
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
    ) -> None:
        self.html = html
        self.final = final
        self.embeds = embeds
        self.status = status
        self.loads = loads
        self.refuse = refuse
        self.connected: list[str] = []
        self.calls: list[dict] = []
        self.continued: list[str] = []
        self.failed: list[str] = []
        self._out: asyncio.Queue[str | None] = asyncio.Queue()
        self._paused: dict[str, str] = {}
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
        if message["method"] in self.refuse:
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

    def _event(self, method: str, params: dict) -> None:
        self._out.put_nowait(json.dumps({"method": method, "params": params, "sessionId": "s1"}))

    def _pause(self, link: str) -> None:
        number = f"r{len(self._paused)}"
        self._paused[number] = link
        self._event("Fetch.requestPaused", {"requestId": number, "request": {"url": link}})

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
        if method in ("Fetch.continueRequest", "Fetch.failRequest"):
            link = self._paused[params["requestId"]]
            (self.continued if method == "Fetch.continueRequest" else self.failed).append(link)
            if params["requestId"] == "r0":
                self._navigated(ok=method == "Fetch.continueRequest")
            return {}
        if method == "Runtime.evaluate":
            if params["expression"] == "location.href":
                return {"result": {"value": self.final or self._paused["r0"]}}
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
            {"type": "Document", "frameId": "main", "response": {"status": self.status}},
        )
        for link in self.embeds:
            self._pause(link)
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


class TestFindingTheBrowser:
    async def test_a_socket_address_is_used_as_it_is(self):
        assert await Browser("wss://browser.lan/?token=abc").socket() == (
            "wss://browser.lan/?token=abc"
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

    async def test_a_link_into_the_network_never_reaches_the_browser(self):
        browser = FakeBrowser()
        inside = "http://192.168.1.1/admin"
        reader = WebReader(
            [inside], loaders=[Browser(SOCKET, connect=browser.connect)], resolve=Names().resolve
        )
        with pytest.raises(web.Refused, match="public internet"):
            await reader.read(inside)
        assert browser.connected == []
