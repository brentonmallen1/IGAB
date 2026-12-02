"""Fetching a page the person pasted a link to — the wiring for `ai/web.py`.

Everything that decides *whether* a link is read lives there. This does the
resolving and the request, and holds to those rules at each step where only
it can: every address a host resolves to is checked before anything is sent,
the connection goes to the address that was checked and not to whatever the
name resolves to a moment later, and a redirect is a new link that starts
again from the top.

A page that cannot be read is `web.Refused`, with a sentence the model can
pass on. Nothing here raises anything else: a link that will not load must
never cost the person their answer.
"""

import asyncio
import ipaddress
import logging
import socket
import zlib
from collections.abc import Awaitable, Callable, Sequence
from typing import Any
from urllib.parse import urljoin, urlsplit, urlunsplit

import httpx

from igab.ai import web
from igab.services.settings_service import SettingsService

log = logging.getLogger(__name__)

Resolver = Callable[[str, int], Awaitable[list[str]]]

_HTML = ("text/html", "application/xhtml+xml")
_REDIRECTS = frozenset({301, 302, 303, 307, 308})
_COULD_NOT_LOAD = "That page could not be loaded."


async def _resolve(host: str, port: int) -> list[str]:
    """Every address a host name resolves to."""
    loop = asyncio.get_running_loop()
    found = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return list(dict.fromkeys(str(info[4][0]) for info in found))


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
        raise web.Refused(_COULD_NOT_LOAD) from None


def _decoded(body: bytes, response: httpx.Response) -> str:
    try:
        return body.decode(response.charset_encoding or "utf-8", errors="replace")
    except LookupError:
        return body.decode("utf-8", errors="replace")


class WebReader:
    """Reads the links one person pasted into one conversation.

    ``said`` is what people said to the assistant in it: the only place a
    readable link can come from. ``proxy`` is the household's FlareSolverr endpoint when they
    have switched one on. ``resolve`` and ``transport`` are for tests.
    """

    def __init__(
        self,
        said: Sequence[str],
        *,
        proxy: str | None = None,
        resolve: Resolver = _resolve,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._said = list(said)
        self._proxy = proxy
        self._resolve = resolve
        self._transport = transport

    async def read(self, url: str) -> dict[str, Any]:
        """What the page at ``url`` says, or `web.Refused`."""
        url = url.strip()
        try:
            if not web.asked_for(url, self._said):
                raise web.Refused(
                    "Only a link the person pasted into this conversation can be opened."
                )
            # Checked before the proxy is asked as well: it is a browser on
            # the household's network, and must not be pointed inside it.
            await self._public(web.parse_target(url))
            html, final = await self._fetch(url)
            # Off the event loop: a large page takes the parser a moment, and
            # every other request would wait on it.
            return await asyncio.to_thread(web.read_page, html, final)
        except web.Refused:
            raise
        except Exception:  # noqa: BLE001 — whatever a hostile page or address provokes
            log.info("Could not load a pasted link", exc_info=True)
            raise web.Refused(_COULD_NOT_LOAD) from None

    async def _fetch(self, url: str) -> tuple[str, str]:
        if self._proxy:
            try:
                async with asyncio.timeout(web.PROXY_TIMEOUT_S):
                    return await self._through_proxy(url)
            except Exception:  # noqa: BLE001 — see `read`
                # The proxy is a help, not a dependency: fall back to asking
                # the site directly.
                log.info("FlareSolverr could not load a pasted link", exc_info=True)
        async with asyncio.timeout(web.TIMEOUT_S):
            return await self._directly(url)

    async def _public(self, target: web.Target) -> str:
        """The address to connect to, once every address the host has is
        known to be a public one. One private address among several refuses
        the lot: which of them a connection would land on is not ours to pick
        after the fact."""
        try:
            addresses = await self._resolve(target.host, target.port)
        except OSError:
            raise web.Refused(_COULD_NOT_LOAD) from None
        if not addresses or not all(web.public_address(a) for a in addresses):
            raise web.Refused("That address is not on the public internet.")
        return addresses[0]

    async def _directly(self, url: str) -> tuple[str, str]:
        async with httpx.AsyncClient(
            transport=self._transport,
            follow_redirects=False,
            trust_env=False,
            timeout=web.TIMEOUT_S,
        ) as client:
            for _ in range(web.MAX_REDIRECTS + 1):
                target = web.parse_target(url)
                address = await self._public(target)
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
                    if response.status_code >= 400:
                        raise web.Refused(
                            f"The site answered {response.status_code} and did not show the page."
                        )
                    kind = response.headers.get("content-type", "").lower()
                    if not kind.startswith(_HTML):
                        raise web.Refused("That link is not a web page that can be read.")
                    return _decoded(await _body(response), response), url
                finally:
                    await response.aclose()
        raise web.Refused("That link redirected too many times.")

    async def _through_proxy(self, url: str) -> tuple[str, str]:
        assert self._proxy is not None
        async with httpx.AsyncClient(
            transport=self._transport, trust_env=False, timeout=web.PROXY_TIMEOUT_S
        ) as client:
            response = await client.post(
                self._proxy,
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
            raise web.Refused(_COULD_NOT_LOAD)
        html = solution.get("response")
        status = solution.get("status")
        if not isinstance(html, str) or (isinstance(status, int) and status >= 400):
            raise web.Refused(_COULD_NOT_LOAD)
        final = solution.get("url") if isinstance(solution.get("url"), str) else url
        # Where its browser ended up, if it was sent on: a page from inside
        # the network is not handed to the model, however it was reached.
        # That is all that can be promised of it — the proxy is a browser of
        # its own and follows a page's redirects itself, which the settings
        # page says before anyone switches it on.
        await self._public(web.parse_target(final))
        return html[: web.MAX_BYTES], final


async def _on(settings: SettingsService, key: str) -> bool:
    return (await settings.get(key) or "false").lower() == "true"


async def reader_for(settings: SettingsService, said: Sequence[str]) -> WebReader | None:
    """The reader for this turn, or None when there is nothing it may read:
    link reading is off, or the person has pasted no link in the part of the
    conversation still in play. With None the tool does not exist for the
    turn and the prompt says nothing about links."""
    if not await _on(settings, web.SETTING_ENABLED) or not web.links_in(said):
        return None
    proxy = None
    if await _on(settings, web.SETTING_PROXY_ENABLED):
        proxy = web.proxy_address(
            await settings.get(web.SETTING_PROXY_HOST) or "",
            await settings.get(web.SETTING_PROXY_PORT) or "",
        )
    return WebReader(said, proxy=proxy)
