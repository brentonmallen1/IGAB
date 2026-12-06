"""Fetching a page the person pasted a link to — the wiring for `ai/web.py`.

Everything that decides *whether* a link is read lives there. This holds to
those rules at each step where only it can — every address a host resolves
to is checked before anything is sent (`WebReader.guard`) — and tries the
household's ways of loading a page in turn (`page_loaders`), each of which
puts every address it can see to the same guard.

A page that cannot be read is `web.Refused`, with a sentence the model can
pass on. Nothing here raises anything else: a link that will not load must
never cost the person their answer.
"""

import asyncio
import logging
import socket
import time
from collections.abc import Awaitable, Callable, Sequence
from typing import Any

import httpx

from igab.ai import web
from igab.services.page_loaders import (
    COULD_NOT_LOAD,
    Browser,
    Direct,
    FlareSolverr,
    Loaded,
    Loader,
)
from igab.services.settings_service import SettingsService

log = logging.getLogger(__name__)

Resolver = Callable[[str, int], Awaitable[list[str]]]


async def _resolve(host: str, port: int) -> list[str]:
    """Every address a host name resolves to."""
    loop = asyncio.get_running_loop()
    found = await loop.getaddrinfo(host, port, type=socket.SOCK_STREAM)
    return list(dict.fromkeys(str(info[4][0]) for info in found))


class WebReader:
    """Reads the links one person pasted into one conversation.

    ``said`` is what people said to the assistant in it: the only place a
    readable link can come from. ``loaders`` are the household's optional
    ways of loading a page, tried in order; a direct request is always the
    last. ``resolve`` and ``transport`` are for tests.
    """

    def __init__(
        self,
        said: Sequence[str],
        *,
        loaders: Sequence[Loader] = (),
        resolve: Resolver = _resolve,
        transport: httpx.AsyncBaseTransport | None = None,
    ) -> None:
        self._said = list(said)
        self._direct = Direct(transport=transport)
        self._loaders = [*loaders, self._direct]
        self._resolve = resolve

    async def read(self, url: str) -> dict[str, Any]:
        """What the page at ``url`` says, or `web.Refused`."""
        page, _ = await self.visit(url)
        return page

    async def visit(self, url: str) -> tuple[dict[str, Any], Loaded]:
        """What the page at ``url`` says, and how it was loaded — with its
        picture, when one was taken. Or `web.Refused`."""
        url = url.strip()
        try:
            if not web.asked_for(url, self._said):
                raise web.Refused(
                    "Only a link the person pasted into this conversation can be opened."
                )
            # Checked before any loader is asked: a browser or proxy is on the
            # household's network, and must not be pointed inside it.
            await self.guard(url)
            loaded = await self._load(url)
            # Off the event loop: a large page takes the parser a moment, and
            # every other request would wait on it.
            page = await asyncio.to_thread(web.read_page, loaded.html, loaded.url)
            return page, loaded
        except web.Refused:
            raise
        except Exception:  # noqa: BLE001 — whatever a hostile page or address provokes
            log.info("Could not load a pasted link", exc_info=True)
            raise web.Refused(COULD_NOT_LOAD) from None

    async def picture(self, url: str) -> bytes:
        """The product picture a page this reader read named (`read_page`'s
        `image`), or `web.Refused`. Not a link anyone pasted, so it is not
        held to `asked_for` — but it is fetched by this server's code, never
        on a model's say-so, and only after the guard has checked every
        address it leads to. A plain request: a picture needs no browser."""
        url = url.strip()
        try:
            return await self._direct.picture(url, self.guard)
        except web.Refused:
            raise
        except Exception:  # noqa: BLE001 — see `visit`
            log.info("Could not fetch a page's picture", exc_info=True)
            raise web.Refused("That picture could not be fetched.") from None

    async def _load(self, url: str) -> Loaded:
        """Each helper in turn, within one deadline for the lot. The last
        loader's own time is held back from the helpers, so a page that runs
        them all to their limits still gets its plain request."""
        *helpers, last = self._loaders
        loop = asyncio.get_running_loop()
        helpers_until = loop.time() + web.READ_DEADLINE_S - last.timeout
        for loader in helpers:
            left = helpers_until - loop.time()
            if left <= 0:
                break
            try:
                async with asyncio.timeout(min(loader.timeout, left)):
                    return await loader.load(url, self.guard)
            except Exception:  # noqa: BLE001 — see `read`
                # A help, not a dependency: on to the next way of asking.
                log.info("The %s loader could not load a pasted link", loader.via, exc_info=True)
        async with asyncio.timeout(last.timeout):
            return await last.load(url, self.guard)

    async def guard(self, url: str) -> str:
        """The address to connect to for ``url``, once every address its host
        has is known to be a public one. One private address among several
        refuses the lot: which of them a connection would land on is not
        ours to pick after the fact."""
        target = web.parse_target(url)
        try:
            addresses = await self._resolve(target.host, target.port)
        except OSError:
            raise web.Refused(COULD_NOT_LOAD) from None
        if not addresses or not all(web.public_address(a) for a in addresses):
            raise web.Refused("That address is not on the public internet.")
        return addresses[0]


async def _on(settings: SettingsService, key: str) -> bool:
    return (await settings.get(key) or "false").lower() == "true"


async def reader_for(settings: SettingsService, said: Sequence[str]) -> WebReader | None:
    """The reader for this turn, or None when there is nothing it may read:
    link reading is off, or the person has pasted no link in the part of the
    conversation still in play. With None the tool does not exist for the
    turn and the prompt says nothing about links."""
    if not await _on(settings, web.SETTING_ENABLED) or not web.links_in(said):
        return None
    return WebReader(said, loaders=await loaders_for(settings))


async def reads_links(settings: SettingsService) -> bool:
    """Whether link reading is switched on for the household."""
    return await _on(settings, web.SETTING_ENABLED)


async def reader_of_saved(settings: SettingsService, url: str) -> WebReader | None:
    """A reader for one link the household saved itself — a wish's — or None
    while link reading is off. Saved by a person, it is theirs as much as a
    pasted one; where it may lead is checked all the same."""
    if not await _on(settings, web.SETTING_ENABLED):
        return None
    return WebReader([url], loaders=await loaders_for(settings))


#: The optional loaders, in the order they are tried, with their switches.
_OPTIONAL = (
    (Browser.via, web.SETTING_BROWSER_ENABLED),
    (FlareSolverr.via, web.SETTING_PROXY_ENABLED),
)
OPTIONAL_LOADERS = frozenset(via for via, _ in _OPTIONAL)


async def loaders_for(settings: SettingsService) -> list[Loader]:
    """The household's optional loaders, in the order they are tried: the
    browser, then FlareSolverr. One switched on with no usable address is
    left out rather than tried and failed every time."""
    found = [
        await _configured(settings, via) for via, switch in _OPTIONAL if await _on(settings, switch)
    ]
    return [loader for loader in found if loader is not None]


async def _configured(settings: SettingsService, via: str) -> Loader | None:
    """The loader the settings describe, switched on or not."""
    if via == Browser.via:
        address = web.browser_address(await settings.get(web.SETTING_BROWSER_ADDRESS) or "")
        token = await settings.get(web.SETTING_BROWSER_TOKEN) or None
        if not address:
            return None
        pictures = await _on(settings, web.SETTING_SCREENSHOTS)
        return Browser(address, token=token, screenshot=pictures)
    if via == FlareSolverr.via:
        endpoint = web.proxy_address(
            await settings.get(web.SETTING_PROXY_HOST) or "",
            await settings.get(web.SETTING_PROXY_PORT) or "",
        )
        return FlareSolverr(endpoint) if endpoint else None
    return None


async def check_loader(settings: SettingsService, via: str) -> dict[str, Any]:
    """Load a known page through one loader alone, for the settings page's
    Test button: whether it answered, how long it took, and the title it
    found. Never falls back, or a dead browser would pass as a live one."""
    loader = await _configured(settings, via)
    if loader is None:
        return {"ok": False, "via": via, "message": "No address is set."}
    # Given to a reader for its guard: the check holds to the same rules.
    reader = WebReader([web.CHECK_URL], loaders=[loader])
    started = time.monotonic()
    try:
        async with asyncio.timeout(loader.timeout):
            loaded = await loader.load(web.CHECK_URL, reader.guard)
        page = await asyncio.to_thread(web.read_page, loaded.html, loaded.url)
    except Exception as e:  # noqa: BLE001 — reported, not raised
        log.info("The %s loader failed its check", via, exc_info=True)
        message = (
            str(e) if isinstance(e, web.Refused) else f"It did not answer ({type(e).__name__})."
        )
        return {"ok": False, "via": via, "message": message}
    return {
        "ok": True,
        "via": via,
        "seconds": round(time.monotonic() - started, 1),
        "title": page.get("title"),
    }
