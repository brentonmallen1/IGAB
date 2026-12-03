"""The ways a page can be loaded: directly, through FlareSolverr, or in a
headless browser over the Chrome DevTools Protocol.

Each is one interchangeable piece with the same shape: given a link and a
`Guard`, load the page or raise. `web_reader.WebReader` decides which are
tried, in what order, and what is done with the page; the rules about which
links may be opened at all live in `ai/web.py`. A loader's only part in those
rules is to call the guard on every address it is about to reach that it can
see — every hop of a direct fetch, every request the browser makes, and where
FlareSolverr's own browser ended up.
"""

import asyncio
import contextlib
import ipaddress
import itertools
import json
import logging
import zlib
from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from typing import Any, Protocol
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx
from websockets.asyncio.client import connect as ws_connect

from igab.ai import web

log = logging.getLogger(__name__)

#: Checks a link may be reached and returns the address to connect to;
#: raises `web.Refused` otherwise.
Guard = Callable[[str], Awaitable[str]]

COULD_NOT_LOAD = "That page could not be loaded."

_HTML = ("text/html", "application/xhtml+xml")
_REDIRECTS = frozenset({301, 302, 303, 307, 308})


@dataclass(frozen=True)
class Loaded:
    html: str
    #: Where the page ended up, after any redirects.
    url: str
    #: Which loader brought it: "browser", "flaresolverr" or "direct".
    via: str


class Loader(Protocol):
    via: str
    timeout: float

    async def load(self, url: str, guard: Guard) -> Loaded: ...


# ── Directly ─────────────────────────────────────────────────────────────


def _at(address: str) -> str:
    """An address as a URL's host: IPv6 in brackets."""
    return (
        f"[{address}]"
        if isinstance(ipaddress.ip_address(address), ipaddress.IPv6Address)
        else address
    )


async def _body(response: httpx.Response) -> bytes:
    """No more than the limit of a page — as sent, and as inflated. A site
    may compress though asked not to; a small reply that unpacks to
    gigabytes is unpacked only as far as the limit."""
    raw = b""
    async for chunk in response.aiter_raw():
        raw += chunk
        if len(raw) >= web.MAX_BYTES:
            break
    raw = raw[: web.MAX_BYTES]
    encoding = response.headers.get("content-encoding", "").strip().lower()
    if encoding in ("", "identity"):
        return raw
    if encoding not in ("gzip", "x-gzip", "deflate"):
        raise web.Refused("That page was sent in a form that cannot be read.")
    try:
        # 47: gzip or zlib, whichever the header says.
        return zlib.decompressobj(47).decompress(raw, web.MAX_BYTES)
    except zlib.error:
        raise web.Refused(COULD_NOT_LOAD) from None


def _decoded(body: bytes, response: httpx.Response) -> str:
    try:
        return body.decode(response.charset_encoding or "utf-8", errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


class Direct:
    """A plain request from this server, connected to the address that was
    checked and not to whatever the name resolves to a moment later. Each
    redirect is a new link that starts again from the guard."""

    via = "direct"
    timeout: float = web.TIMEOUT_S

    def __init__(self, *, transport: httpx.AsyncBaseTransport | None = None) -> None:
        self._transport = transport

    async def load(self, url: str, guard: Guard) -> Loaded:
        async with httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=False,
            trust_env=False,
            timeout=web.TIMEOUT_S,
        ) as client:
            for _ in range(web.MAX_REDIRECTS + 1):
                target = web.parse_target(url)
                address = await guard(url)
                parts = urlsplit(url)
                pinned = urlunsplit(
                    (
                        target.scheme,
                        f"{_at(address)}:{target.port}",
                        parts.path or "/",
                        parts.query,
                        "",
                    )
                )
                request = client.build_request(
                    "GET",
                    pinned,
                    headers={
                        "Host": target.authority,
                        "User-Agent": web.USER_AGENT,
                        "Accept": "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1",
                        "Accept-Language": "en",
                        # Asked for as it is, so the size limit is a limit on
                        # what is held and not on what it inflates to.
                        "Accept-Encoding": "identity",
                    },
                    # The certificate is checked against the name that was
                    # asked for, though the connection is to its address.
                    extensions={"sni_hostname": target.host},
                )
                response = await client.send(request, stream=True)
                try:
                    if response.status_code in _REDIRECTS and response.headers.get("location"):
                        url = urljoin(url, response.headers["location"])
                        continue
                    _refuse_status(response.status_code)
                    kind = response.headers.get("content-type", "").lower()
                    if not kind.startswith(_HTML):
                        raise web.Refused("That link is not a web page that can be read.")
                    return Loaded(_decoded(await _body(response), response), url, self.via)
                finally:
                    await response.aclose()
        raise web.Refused("That link redirected too many times.")


def _refuse_status(status: int | None) -> None:
    if status is not None and status >= 400:
        raise web.Refused(f"The site answered {status} and did not show the page.")


# ── FlareSolverr ─────────────────────────────────────────────────────────


class FlareSolverr:
    """A FlareSolverr the household already runs.

    It is a browser of its own and follows a page's redirects itself, so the
    guard sees only where it was sent and where it ended up — which the
    settings page says before anyone switches it on.
    """

    via = "flaresolverr"
    timeout: float = web.PROXY_TIMEOUT_S

    def __init__(self, endpoint: str, *, transport: httpx.AsyncBaseTransport | None = None):
        self._endpoint = endpoint
        self._transport = transport

    async def load(self, url: str, guard: Guard) -> Loaded:
        async with httpx.AsyncClient(
            transport=self._transport, trust_env=False, timeout=web.PROXY_TIMEOUT_S
        ) as client:
            response = await client.post(
                self._endpoint,
                json={
                    "cmd": "request.get",
                    "url": url,
                    "maxTimeout": (web.PROXY_TIMEOUT_S - 5) * 1000,
                },
            )
            response.raise_for_status()
            answer = response.json()
        solution = answer.get("solution") if isinstance(answer, dict) else None
        if not isinstance(solution, dict) or answer.get("status") != "ok":
            raise web.Refused(COULD_NOT_LOAD)
        html = solution.get("response")
        status = solution.get("status")
        if not isinstance(html, str):
            raise web.Refused(COULD_NOT_LOAD)
        _refuse_status(status if isinstance(status, int) else None)
        final = solution.get("url") if isinstance(solution.get("url"), str) else url
        # A page from inside the network is not handed on, however it was
        # reached.
        await guard(final)
        return Loaded(html[: web.MAX_BYTES], final, self.via)


# ── A headless browser, over the DevTools Protocol ───────────────────────

#: The largest message taken from the browser: a page's HTML, as JSON.
_MAX_MESSAGE = 16 * 1024 * 1024
#: Seconds to wait for the page to say it has loaded before reading what is
#: there anyway: a page whose last tracker never answers is still a page.
_LOAD_WAIT_S = web.BROWSER_TIMEOUT_S - 10


class _CdpError(Exception):
    pass


class _Cdp:
    """One DevTools connection: commands answered by id, events queued."""

    def __init__(self, socket: Any) -> None:
        self._socket = socket
        self._ids = itertools.count(1)
        self._waiting: dict[int, asyncio.Future[dict]] = {}
        self.events: asyncio.Queue[dict] = asyncio.Queue()

    async def listen(self) -> None:
        try:
            async for raw in self._socket:
                message = json.loads(raw)
                if "id" not in message:
                    self.events.put_nowait(message)
                    continue
                waiting = self._waiting.pop(message["id"], None)
                if waiting is None or waiting.done():
                    continue
                if "error" in message:
                    waiting.set_exception(_CdpError(str(message["error"].get("message", ""))))
                else:
                    waiting.set_result(message.get("result") or {})
        finally:
            for waiting in self._waiting.values():
                if not waiting.done():
                    waiting.set_exception(ConnectionError("The browser closed the connection."))

    async def call(
        self, method: str, params: dict[str, Any] | None = None, session: str | None = None
    ) -> dict:
        number = next(self._ids)
        answer: asyncio.Future[dict] = asyncio.get_running_loop().create_future()
        self._waiting[number] = answer
        message: dict[str, Any] = {"id": number, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        await self._socket.send(json.dumps(message))
        return await answer


Connect = Callable[..., Any]


class Browser:
    """A headless browser the household runs, driven over the DevTools
    Protocol: Obscura, Chrome, browserless, anything that speaks it.

    Each page gets a fresh browser context — no cookies or storage carried
    between pages — and every request the page makes is paused and put to
    the guard before it is let through, so a page cannot send the browser to
    an address on the household's network. How far that reaches is the
    browser's. Chrome and Obscura both pause the page and every file it asks
    for, and Obscura also refuses private addresses itself unless told
    otherwise. What no browser pauses is a script's WebSocket or WebRTC
    connection — which is why the settings page asks for the browser to be
    run where it cannot reach the household's other services.
    """

    via = "browser"
    timeout: float = web.BROWSER_TIMEOUT_S

    def __init__(
        self,
        address: str,
        *,
        token: str | None = None,
        connect: Connect = ws_connect,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._address = address
        # Obscura will not serve without one; Chrome ignores it.
        self._headers = {"Authorization": f"Bearer {token}"} if token else {}
        self._connect = connect
        self._transport = transport

    async def socket(self) -> str:
        """The browser's DevTools socket. An http(s) address is asked for it,
        as Chrome serves it; the answer names the browser's own idea of its
        host, often 127.0.0.1 inside a container, so only its path is kept."""
        parts = urlsplit(self._address)
        if parts.scheme.lower() in ("ws", "wss"):
            return self._address
        async with httpx.AsyncClient(
            transport=self._transport,
            trust_env=False,
            timeout=web.TIMEOUT_S,
            headers=self._headers,
        ) as client:
            response = await client.get(
                urlunsplit((parts.scheme, parts.netloc, "/json/version", parts.query, ""))
            )
            response.raise_for_status()
            found = urlsplit(str(response.json()["webSocketDebuggerUrl"]))
        scheme = "wss" if parts.scheme.lower() == "https" else "ws"
        return urlunsplit((scheme, parts.netloc, found.path, found.query or parts.query, ""))

    async def load(self, url: str, guard: Guard) -> Loaded:
        async with self._connect(
            await self.socket(),
            additional_headers=self._headers,
            max_size=_MAX_MESSAGE,
            proxy=None,
            open_timeout=web.TIMEOUT_S,
        ) as socket:
            cdp = _Cdp(socket)
            listening = asyncio.create_task(cdp.listen())
            try:
                made = await cdp.call("Target.createBrowserContext")
                context = made["browserContextId"]
                try:
                    opened = await cdp.call(
                        "Target.createTarget", {"url": "about:blank", "browserContextId": context}
                    )
                    target = opened["targetId"]
                    try:
                        attached = await cdp.call(
                            "Target.attachToTarget", {"targetId": target, "flatten": True}
                        )
                        return await _Visit(cdp, attached["sessionId"], guard).run(url)
                    finally:
                        with contextlib.suppress(Exception):
                            await cdp.call("Target.closeTarget", {"targetId": target})
                finally:
                    with contextlib.suppress(Exception):
                        await cdp.call(
                            "Target.disposeBrowserContext", {"browserContextId": context}
                        )
            finally:
                listening.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await listening


class _Visit:
    """One page in one tab: let through what the guard allows, wait for the
    page, read it."""

    def __init__(self, cdp: _Cdp, session: str, guard: Guard) -> None:
        self._cdp = cdp
        self._session = session
        self._guard = guard
        self._allowed: dict[tuple[str, str, int], bool] = {}
        self._loaded = asyncio.Event()
        self._status: int | None = None
        #: The tab's main frame, where the browser says which it is.
        self._frame: str | None = None
        self._deciding: set[asyncio.Task] = set()

    async def _call(self, method: str, params: dict[str, Any] | None = None) -> dict:
        return await self._cdp.call(method, params, self._session)

    async def run(self, url: str) -> Loaded:
        await self._call("Page.enable")
        with contextlib.suppress(_CdpError):
            tree = await self._call("Page.getFrameTree")
            self._frame = ((tree.get("frameTree") or {}).get("frame") or {}).get("id")
        # Neither is needed to read a page; both make it read better where the
        # browser has them, so a browser without them is not refused.
        for optional in ("Network.enable", "Page.setLifecycleEventsEnabled"):
            with contextlib.suppress(_CdpError):
                await self._call(optional, {"enabled": True} if "Lifecycle" in optional else None)
        await self._call("Fetch.enable", {"patterns": [{"urlPattern": "*"}]})
        watching = asyncio.create_task(self._watch())
        try:
            navigated = await self._call("Page.navigate", {"url": url})
            if navigated.get("errorText"):
                raise web.Refused(COULD_NOT_LOAD)
            with contextlib.suppress(TimeoutError):
                async with asyncio.timeout(_LOAD_WAIT_S):
                    await self._loaded.wait()
            # Scripts that fill in a price after the page has loaded.
            await asyncio.sleep(web.BROWSER_SETTLE_S)
            _refuse_status(self._status)
            final = await self._evaluate("location.href")
            await self._guard(final)
            html = await self._evaluate("document.documentElement.outerHTML")
            return Loaded(html[: web.MAX_BYTES], final, Browser.via)
        finally:
            watching.cancel()
            for task in self._deciding:
                task.cancel()

    async def _evaluate(self, expression: str) -> str:
        answer = await self._call(
            "Runtime.evaluate", {"expression": expression, "returnByValue": True}
        )
        value = (answer.get("result") or {}).get("value")
        if not isinstance(value, str):
            raise web.Refused(COULD_NOT_LOAD)
        return value

    async def _watch(self) -> None:
        while True:
            event = await self._cdp.events.get()
            if event.get("sessionId") not in (None, self._session):
                continue
            method, params = event.get("method"), event.get("params") or {}
            if method == "Fetch.requestPaused":
                # Each on its own: a slow name lookup must not hold up the rest.
                task = asyncio.create_task(self._decide(params))
                self._deciding.add(task)
                task.add_done_callback(self._deciding.discard)
            elif method == "Page.loadEventFired" or (
                method == "Page.lifecycleEvent" and params.get("name") == "load"
            ):
                self._loaded.set()
            elif method == "Network.responseReceived" and params.get("type") == "Document":
                # The page's own answer, the last one if it was sent on.
                # An embedded frame's answer is not the page's.
                status = (params.get("response") or {}).get("status")
                if isinstance(status, int) and self._frame in (None, params.get("frameId")):
                    self._status = status

    async def _decide(self, params: dict) -> None:
        request_id = params.get("requestId")
        link = str((params.get("request") or {}).get("url", ""))
        try:
            allowed = await self._may_reach(link)
            if allowed:
                await self._call("Fetch.continueRequest", {"requestId": request_id})
            else:
                await self._call(
                    "Fetch.failRequest", {"requestId": request_id, "errorReason": "BlockedByClient"}
                )
        except Exception:  # noqa: BLE001 — a closed tab, mostly
            log.debug("Could not answer a paused request", exc_info=True)

    async def _may_reach(self, link: str) -> bool:
        try:
            target = web.parse_target(link)
        except web.Refused:
            return False
        key = (target.scheme, target.host, target.port)
        if key not in self._allowed:
            try:
                await self._guard(link)
                self._allowed[key] = True
            except web.Refused:
                self._allowed[key] = False
        return self._allowed[key]
