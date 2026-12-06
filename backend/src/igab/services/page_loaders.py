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
import base64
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
    #: A picture of the page as it was drawn, when one was asked for and the
    #: loader can take one. Only the browser can.
    screenshot: bytes | None = None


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


async def _body(response: httpx.Response, limit: int) -> bytes:
    """No more than `limit` — as sent, and as inflated. A site may compress
    though asked not to; a small reply that unpacks to gigabytes is unpacked
    only as far as the limit."""
    raw = b""
    async for chunk in response.aiter_raw():
        raw += chunk
        if len(raw) >= limit:
            break
    raw = raw[:limit]
    encoding = response.headers.get("content-encoding", "").strip().lower()
    if encoding in ("", "identity"):
        return raw
    if encoding not in ("gzip", "x-gzip", "deflate"):
        raise web.Refused("That page was sent in a form that cannot be read.")
    try:
        # 47: gzip or zlib, whichever the header says.
        return zlib.decompressobj(47).decompress(raw, limit)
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
        async with self._client() as client:
            response, url = await self._get(
                client, url, guard, "text/html,application/xhtml+xml;q=0.9,*/*;q=0.1"
            )
            try:
                _refuse_status(response.status_code)
                kind = response.headers.get("content-type", "").lower()
                if not kind.startswith(_HTML):
                    raise web.Refused("That link is not a web page that can be read.")
                body = await _body(response, web.MAX_BYTES)
                return Loaded(_decoded(body, response), url, self.via)
            finally:
                await response.aclose()

    async def picture(self, url: str, guard: Guard) -> bytes:
        """The bytes of a picture a page named (its product photo), under the
        same guard as a page: every hop checked, nothing past
        `web.MAX_PICTURE_BYTES`, and only something that says it is an
        image. Whether the bytes ARE one is the decoder's to find out."""
        async with self._client() as client:
            response, _ = await self._get(client, url, guard, "image/*;q=0.9,*/*;q=0.1")
            try:
                _refuse_status(response.status_code)
                kind = response.headers.get("content-type", "").lower()
                # SVG is a document that draws, scripts included, not a photo.
                if not kind.startswith("image/") or kind.startswith("image/svg"):
                    raise web.Refused("That link is not a picture that can be kept.")
                body = await _body(response, web.MAX_PICTURE_BYTES + 1)
                if len(body) > web.MAX_PICTURE_BYTES:
                    raise web.Refused("That picture is too large to keep.")
                return body
            finally:
                await response.aclose()

    def _client(self) -> httpx.AsyncClient:
        return httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=False,
            trust_env=False,
            timeout=web.TIMEOUT_S,
        )

    async def _get(
        self, client: httpx.AsyncClient, url: str, guard: Guard, accept: str
    ) -> tuple[httpx.Response, str]:
        """The response at the end of `url`'s redirects, still open, and
        where it ended up. Each hop is a new link that starts again from the
        guard, and is connected to the address that was checked."""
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
                    "Accept": accept,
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
            if response.status_code in _REDIRECTS and response.headers.get("location"):
                await response.aclose()
                url = urljoin(url, response.headers["location"])
                continue
            return response, url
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
#: Seconds each tidying-up call gets once a visit is over, done or not: a
#: browser that stops answering must not hold the chat after its time is up.
_CLEANUP_S = 2
#: Name lookups in flight at once for one page. Each holds a thread of the
#: pool every other lookup and parse in the app shares.
_LOOKUPS_AT_ONCE = 8
#: Different hosts one page may reach. A page asking for more is either
#: broken or spraying names at a slow resolver; the rest are refused.
_MAX_HOSTS = 60
#: Run in every page before its own scripts: no new windows. A window the
#: page opens anyway is closed as soon as the browser reports it.
_NO_POPUPS = "window.open = function () { return null; };"
#: The size a page is drawn at for its picture.
_VIEWPORT = {"width": 1280, "height": 900, "deviceScaleFactor": 1, "mobile": False}


class _CdpError(Exception):
    pass


class _Cdp:
    """One DevTools connection: commands answered by id, events queued."""

    def __init__(self, socket: Any) -> None:
        self._socket = socket
        self._ids = itertools.count(1)
        self._waiting: dict[int, asyncio.Future[dict]] = {}
        self._closed = False
        self.events: asyncio.Queue[dict] = asyncio.Queue()

    async def listen(self) -> None:
        try:
            async for raw in self._socket:
                self._take(raw)
        finally:
            self._closed = True
            for waiting in self._waiting.values():
                if not waiting.done():
                    waiting.set_exception(ConnectionError("The browser closed the connection."))

    def _take(self, raw: Any) -> None:
        """One message, whatever shape it arrives in: a malformed one is
        dropped, never allowed to end the listening."""
        try:
            message = json.loads(raw)
        except ValueError:
            return
        if not isinstance(message, dict):
            return
        if "id" not in message:
            self.events.put_nowait(message)
            return
        waiting = self._waiting.pop(message["id"], None)
        if waiting is None or waiting.done():
            return
        error = message.get("error")
        if error is not None:
            said = error.get("message", "") if isinstance(error, dict) else error
            waiting.set_exception(_CdpError(str(said)))
            return
        result = message.get("result")
        waiting.set_result(result if isinstance(result, dict) else {})

    async def call(
        self, method: str, params: dict[str, Any] | None = None, session: str | None = None
    ) -> dict:
        if self._closed:
            raise ConnectionError("The browser closed the connection.")
        number = next(self._ids)
        answer: asyncio.Future[dict] = asyncio.get_running_loop().create_future()
        self._waiting[number] = answer
        message: dict[str, Any] = {"id": number, "method": method, "params": params or {}}
        if session:
            message["sessionId"] = session
        try:
            await self._socket.send(json.dumps(message))
            return await answer
        finally:
            self._waiting.pop(number, None)

    async def tidy(self, method: str, params: dict[str, Any]) -> None:
        """A call made on the way out: briefly, and never raising."""
        with contextlib.suppress(Exception):
            async with asyncio.timeout(_CLEANUP_S):
                await self.call(method, params)


Connect = Callable[..., Any]


class Browser:
    """A headless browser the household runs, driven over the DevTools
    Protocol: Obscura, Chrome, anything that speaks it.

    Each page gets a fresh browser context — no cookies or storage carried
    between pages — and every request the page, its frames and its workers
    make is paused and put to the guard before it is let through, so a page
    cannot send the browser to an address on the household's network. A
    frame or worker whose requests cannot be paused is left frozen, never let
    run. What no browser pauses is a script's WebSocket or WebRTC connection,
    and the browser looks a name up again for itself after the guard did —
    so an answer that came from a private address throws the page away, and
    the settings page asks for the browser to be run where it cannot reach
    the household's other services. Obscura refuses private addresses itself.
    """

    via = "browser"
    timeout: float = web.BROWSER_TIMEOUT_S

    def __init__(
        self,
        address: str,
        *,
        token: str | None = None,
        screenshot: bool = False,
        connect: Connect = ws_connect,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._address = address
        # Obscura will not serve without one; Chrome ignores it. Only ever a
        # header: a token in an address ends up in logs.
        self._headers = {"Authorization": f"Bearer {token}"} if token else {}
        self._screenshot = screenshot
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
                urlunsplit((parts.scheme, parts.netloc, "/json/version", "", ""))
            )
            response.raise_for_status()
            found = urlsplit(str(response.json()["webSocketDebuggerUrl"]))
        scheme = "wss" if parts.scheme.lower() == "https" else "ws"
        return urlunsplit((scheme, parts.netloc, found.path, found.query, ""))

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
                        visit = _Visit(cdp, attached["sessionId"], guard, target, context)
                        return await visit.run(url, screenshot=self._screenshot)
                    finally:
                        await cdp.tidy("Target.closeTarget", {"targetId": target})
                finally:
                    await cdp.tidy("Target.disposeBrowserContext", {"browserContextId": context})
            finally:
                listening.cancel()
                with contextlib.suppress(asyncio.CancelledError, Exception):
                    await listening


class _Visit:
    """One page in one tab: let through what the guard allows, from the page
    and from every frame and worker it starts; wait for the page; read it."""

    def __init__(self, cdp: _Cdp, session: str, guard: Guard, target: str, context: str) -> None:
        self._cdp = cdp
        self._page = session
        #: The page's session and every frame's and worker's under it.
        self._sessions = {session}
        self._guard = guard
        self._target = target
        self._context = context
        #: Hosts the guard turned away: asked once. Hosts it allowed are
        #: asked again on every request, since the browser looks a name up
        #: for itself and a name may answer differently the second time.
        self._refused: set[tuple[str, str, int]] = set()
        self._hosts: set[tuple[str, str, int]] = set()
        self._lookups = asyncio.Semaphore(_LOOKUPS_AT_ONCE)
        self._loaded = asyncio.Event()
        self._status: int | None = None
        #: Set when an answer came from an address on the household's
        #: network: the page is not handed on, however it was reached.
        self._reached_inside = False
        #: The tab's main frame, where the browser says which it is.
        self._frame: str | None = None
        self._tasks: set[asyncio.Task] = set()

    async def _call(
        self, method: str, params: dict[str, Any] | None = None, session: str | None = None
    ) -> dict:
        return await self._cdp.call(method, params, session or self._page)

    def _spawn(self, work: Awaitable[None]) -> None:
        task = asyncio.ensure_future(work)
        self._tasks.add(task)
        task.add_done_callback(self._tasks.discard)

    async def _watch_requests(self, session: str) -> None:
        """Pause every request this session makes, and hear about its frames
        and workers before they start. A browser without auto-attach runs
        frames in the page's own session, which this already pauses."""
        with contextlib.suppress(_CdpError):
            await self._call("Network.enable", session=session)
        await self._call("Fetch.enable", {"patterns": [{"urlPattern": "*"}]}, session)
        with contextlib.suppress(_CdpError):
            await self._call(
                "Target.setAutoAttach",
                {"autoAttach": True, "waitForDebuggerOnStart": True, "flatten": True},
                session,
            )

    async def run(self, url: str, *, screenshot: bool = False) -> Loaded:
        await self._call("Page.enable")
        if screenshot:
            # A desktop-sized page, so a picture shows what a person would.
            with contextlib.suppress(_CdpError):
                await self._call("Emulation.setDeviceMetricsOverride", _VIEWPORT)
        with contextlib.suppress(_CdpError):
            tree = await self._call("Page.getFrameTree")
            self._frame = ((tree.get("frameTree") or {}).get("frame") or {}).get("id")
        # None of these is needed to read a page; each makes it read better
        # or closes a door where the browser has it.
        with contextlib.suppress(_CdpError):
            await self._call("Page.setLifecycleEventsEnabled", {"enabled": True})
        with contextlib.suppress(_CdpError):
            await self._call("Page.addScriptToEvaluateOnNewDocument", {"source": _NO_POPUPS})
        with contextlib.suppress(_CdpError):
            await self._cdp.call("Target.setDiscoverTargets", {"discover": True})
        await self._watch_requests(self._page)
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
            html = await self._evaluate(
                f"document.documentElement.outerHTML.slice(0, {web.MAX_BYTES})"
            )
            if self._reached_inside:
                raise web.Refused("That page reached for an address on your own network.")
            picture = await self._picture() if screenshot else None
            # Cut in the page, so no more than this crosses the socket; cut
            # again here for a browser that ignored the slice.
            return Loaded(html[: web.MAX_BYTES], final, Browser.via, picture)
        finally:
            watching.cancel()
            for task in list(self._tasks):
                task.cancel()

    async def _picture(self) -> bytes | None:
        """The page as drawn: a JPEG where the browser makes one, else a PNG.
        A picture that cannot be taken, or is too large to keep, is simply
        not kept — the reading is the price, not the picture."""
        for shot in ({"format": "jpeg", "quality": 70}, {"format": "png"}):
            try:
                answer = await self._call("Page.captureScreenshot", shot)
                picture = base64.b64decode(str(answer.get("data") or ""), validate=True)
            except (_CdpError, ValueError):
                continue
            if picture and len(picture) <= web.MAX_SCREENSHOT_BYTES:
                return picture
            return None
        return None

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
            params = event.get("params")
            if not isinstance(params, dict):
                continue
            session = event.get("sessionId")
            if session is None:
                self._on_browser(event.get("method"), params)
            elif session in self._sessions:
                self._on_session(session, event.get("method"), params)

    def _on_browser(self, method: Any, params: dict) -> None:
        """A window the page opened: closed before it can do anything."""
        if method != "Target.targetCreated":
            return
        info = params.get("targetInfo") or {}
        ours = info.get("browserContextId") == self._context or info.get("openerId") == (
            self._target
        )
        if ours and info.get("targetId") != self._target and info.get("type") == "page":
            self._spawn(self._cdp.tidy("Target.closeTarget", {"targetId": info["targetId"]}))

    def _on_session(self, session: str, method: Any, params: dict) -> None:
        if method == "Fetch.requestPaused":
            # Each on its own: a slow name lookup must not hold up the rest.
            self._spawn(self._decide(session, params))
        elif method == "Target.attachedToTarget":
            self._spawn(self._adopt(params))
        elif method == "Network.responseReceived":
            response = params.get("response") or {}
            address = str(response.get("remoteIPAddress") or "").strip("[]")
            if address and not web.public_address(address):
                self._reached_inside = True
            if session == self._page and params.get("type") == "Document":
                # The page's own answer, the last one if it was sent on.
                # An embedded frame's answer is not the page's.
                status = response.get("status")
                if isinstance(status, int) and self._frame in (None, params.get("frameId")):
                    self._status = status
        elif session == self._page and (
            method == "Page.loadEventFired"
            or (method == "Page.lifecycleEvent" and params.get("name") == "load")
        ):
            self._loaded.set()

    async def _adopt(self, params: dict) -> None:
        """A frame or worker the page started, held at its first line until
        its requests are paused too. One whose requests cannot be paused is
        never let go: it stays frozen, and the page reads without it."""
        child = params.get("sessionId")
        if not isinstance(child, str):
            return
        self._sessions.add(child)
        try:
            await self._watch_requests(child)
        except Exception:  # noqa: BLE001 — see the docstring
            log.info("Left a frame or worker frozen: its requests cannot be paused")
            return
        with contextlib.suppress(Exception):
            await self._call("Runtime.runIfWaitingForDebugger", session=child)

    async def _decide(self, session: str, params: dict) -> None:
        request_id = params.get("requestId")
        link = str((params.get("request") or {}).get("url", ""))
        try:
            if await self._may_reach(link):
                await self._call("Fetch.continueRequest", {"requestId": request_id}, session)
            else:
                await self._call(
                    "Fetch.failRequest",
                    {"requestId": request_id, "errorReason": "BlockedByClient"},
                    session,
                )
        except Exception:  # noqa: BLE001 — a closed tab, mostly
            log.debug("Could not answer a paused request", exc_info=True)

    async def _may_reach(self, link: str) -> bool:
        try:
            target = web.parse_target(link)
        except web.Refused:
            return False
        key = (target.scheme, target.host, target.port)
        if key in self._refused:
            return False
        if key not in self._hosts and len(self._hosts) >= _MAX_HOSTS:
            return False
        self._hosts.add(key)
        try:
            async with self._lookups:
                await self._guard(link)
        except web.Refused:
            self._refused.add(key)
            return False
        return True
