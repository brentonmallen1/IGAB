"""Fetching a pasted link: what is sent where, and what is never sent at all."""

import json

import httpx
import pytest

from igab.ai import web
from igab.services.page_loaders import FlareSolverr
from igab.services.web_reader import WebReader

DESK = "https://shop.example.com/desk"
PUBLIC = "93.184.216.34"
PAGE = "<html><head><title>Oak desk</title></head><body><p>Solid oak.</p></body></html>"
PROXY = "http://flaresolverr.lan:8191/v1"


def reply(body: bytes, **headers: str) -> httpx.Response:
    """A reply still to be read, as a real one is: the reader takes the body
    off the wire itself, so one already read would tell it nothing."""
    return httpx.Response(
        200,
        stream=httpx.ByteStream(body),
        headers={"content-type": "text/html; charset=utf-8", **headers},
    )


def html(body: str = PAGE) -> httpx.Response:
    return reply(body.encode())


class Net:
    """A pretend network: which name has which addresses, and what answers."""

    def __init__(self, handler, names: dict[str, list[str]] | None = None):
        self.names = {"shop.example.com": [PUBLIC]} | (names or {})
        self.requests: list[httpx.Request] = []
        self.resolved: list[str] = []
        self._handler = handler

    async def resolve(self, host: str, port: int) -> list[str]:
        self.resolved.append(host)
        if host not in self.names:
            raise OSError("no such host")
        return self.names[host]

    def _handle(self, request: httpx.Request) -> httpx.Response:
        self.requests.append(request)
        return self._handler(request)

    def reader(self, said=(f"what about {DESK}",), proxy=None) -> WebReader:
        transport = httpx.MockTransport(self._handle)
        return WebReader(
            list(said),
            loaders=[FlareSolverr(proxy, transport=transport)] if proxy else [],
            resolve=self.resolve,
            transport=transport,
        )


class TestReadingALink:
    async def test_the_page_comes_back_reduced(self):
        net = Net(lambda r: html())
        page = await net.reader().read(DESK)
        assert page["title"] == "Oak desk" and "Solid oak." in page["text"]
        assert page["url"] == DESK

    async def test_it_connects_to_the_address_it_checked_under_the_name_asked_for(self):
        net = Net(lambda r: html())
        await net.reader().read(DESK)
        (request,) = net.requests
        assert request.url.host == PUBLIC
        assert request.headers["host"] == "shop.example.com"
        assert request.extensions["sni_hostname"] == "shop.example.com"

    async def test_it_says_nothing_about_who_is_asking(self):
        net = Net(lambda r: html())
        await net.reader().read(DESK)
        (request,) = net.requests
        assert request.headers["user-agent"] == web.USER_AGENT
        assert "cookie" not in request.headers and "authorization" not in request.headers
        assert "referer" not in request.headers

    async def test_a_link_the_person_did_not_paste_is_never_fetched(self):
        net = Net(lambda r: html())
        with pytest.raises(web.Refused, match="pasted"):
            await net.reader().read("https://shop.example.com/other")
        assert net.requests == [] and net.resolved == []

    async def test_a_name_that_resolves_inside_the_network_is_never_fetched(self):
        inside = "https://router.example.com/admin"
        net = Net(lambda r: html(), {"router.example.com": ["192.168.1.1"]})
        with pytest.raises(web.Refused, match="public internet"):
            await net.reader(said=[inside]).read(inside)
        assert net.requests == []

    async def test_one_private_address_among_several_refuses_the_lot(self):
        net = Net(lambda r: html(), {"shop.example.com": [PUBLIC, "10.0.0.5"]})
        with pytest.raises(web.Refused):
            await net.reader().read(DESK)
        assert net.requests == []

    async def test_a_name_that_does_not_resolve(self):
        gone = "https://gone.example.com/"
        net = Net(lambda r: html())
        with pytest.raises(web.Refused, match="could not be loaded"):
            await net.reader(said=[gone]).read(gone)

    async def test_a_redirect_is_followed_and_checked_again(self):
        def handler(request: httpx.Request) -> httpx.Response:
            if request.headers["host"] == "shop.example.com":
                return httpx.Response(302, headers={"location": "https://www.example.com/desk"})
            return html()

        net = Net(handler, {"www.example.com": ["93.184.216.35"]})
        page = await net.reader().read(DESK)
        assert page["url"] == "https://www.example.com/desk"
        assert [r.url.host for r in net.requests] == [PUBLIC, "93.184.216.35"]

    @pytest.mark.parametrize(
        "location",
        [
            "http://169.254.169.254/latest/meta-data/",
            "http://127.0.0.1:8000/api/v1/settings",
            "https://router.example.com/admin",
            "file:///etc/passwd",
        ],
    )
    async def test_a_redirect_into_the_network_is_not_followed(self, location):
        net = Net(
            lambda r: httpx.Response(302, headers={"location": location}),
            {"router.example.com": ["192.168.1.1"]},
        )
        with pytest.raises(web.Refused):
            await net.reader().read(DESK)
        assert len(net.requests) == 1

    async def test_redirects_that_never_end(self):
        net = Net(lambda r: httpx.Response(302, headers={"location": DESK}))
        with pytest.raises(web.Refused, match="too many times"):
            await net.reader().read(DESK)
        assert len(net.requests) == web.MAX_REDIRECTS + 1

    async def test_something_that_is_not_a_page(self):
        net = Net(
            lambda r: httpx.Response(
                200, content=b"%PDF", headers={"content-type": "application/pdf"}
            )
        )
        with pytest.raises(web.Refused, match="not a web page"):
            await net.reader().read(DESK)

    async def test_a_site_that_turns_it_away(self):
        net = Net(lambda r: httpx.Response(403, headers={"content-type": "text/html"}))
        with pytest.raises(web.Refused, match="403"):
            await net.reader().read(DESK)

    async def test_no_more_than_the_limit_is_read(self, monkeypatch):
        monkeypatch.setattr(web, "MAX_BYTES", 200)
        big = "<title>Big</title><body>" + "x" * 5000
        net = Net(lambda r: html(big))
        page = await net.reader().read(DESK)
        assert len(page["text"]) < 200

    async def test_a_reply_that_unpacks_to_far_more_is_unpacked_only_to_the_limit(
        self, monkeypatch
    ):
        import gzip

        monkeypatch.setattr(web, "MAX_BYTES", 5_000)
        bomb = gzip.compress(b"<title>Big</title><body>" + b"x" * 5_000_000)
        assert len(bomb) < 5_000
        net = Net(lambda r: reply(bomb, **{"content-encoding": "gzip"}))
        read = await net.reader().read(DESK)
        assert read["title"] == "Big" and len(read["text"]) <= web.TEXT_SHOWN + 1

    async def test_it_asks_for_the_page_uncompressed(self):
        net = Net(lambda r: html())
        await net.reader().read(DESK)
        assert net.requests[0].headers["accept-encoding"] == "identity"

    async def test_a_page_packed_some_other_way_is_not_read(self):
        net = Net(lambda r: reply(b"\x00", **{"content-encoding": "br"}))
        with pytest.raises(web.Refused, match="cannot be read"):
            await net.reader().read(DESK)

    @pytest.mark.parametrize(
        "broken",
        ["http://[::1", "http://[oops", "https://shop.example.com/a\x01b", "http://exa mple.com"],
    )
    async def test_a_link_too_broken_to_parse_is_refused_not_raised(self, broken):
        net = Net(lambda r: html())
        with pytest.raises(web.Refused):
            await net.reader(said=[f"see {broken}"]).read(broken)
        assert net.requests == []

    async def test_a_broken_link_elsewhere_in_the_chat_does_not_stop_a_good_one(self):
        net = Net(lambda r: html())
        page = await net.reader(said=["http://[oops", f"and {DESK}"]).read(DESK)
        assert page["title"] == "Oak desk"

    async def test_a_name_resolving_through_nat64_to_the_router_is_never_fetched(self):
        net = Net(lambda r: html(), {"shop.example.com": ["64:ff9b::c0a8:101"]})
        with pytest.raises(web.Refused, match="public internet"):
            await net.reader().read(DESK)
        assert net.requests == []

    async def test_a_connection_that_fails(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("refused")

        net = Net(handler)
        with pytest.raises(web.Refused, match="could not be loaded"):
            await net.reader().read(DESK)


def solved(body: str = PAGE, url: str = DESK, status: int = 200) -> httpx.Response:
    return httpx.Response(
        200, json={"status": "ok", "solution": {"url": url, "status": status, "response": body}}
    )


class TestThroughTheProxy:
    async def test_the_proxy_is_asked_first(self):
        net = Net(lambda r: solved())
        page = await net.reader(proxy=PROXY).read(DESK)
        (request,) = net.requests
        assert str(request.url) == PROXY
        assert json.loads(request.content)["url"] == DESK
        assert json.loads(request.content)["cmd"] == "request.get"
        assert page["title"] == "Oak desk"

    async def test_a_proxy_that_is_down_falls_back_to_asking_directly(self):
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "flaresolverr.lan":
                raise httpx.ConnectError("refused")
            return html()

        net = Net(handler)
        page = await net.reader(proxy=PROXY).read(DESK)
        assert page["title"] == "Oak desk"
        assert [r.url.host for r in net.requests] == ["flaresolverr.lan", PUBLIC]

    async def test_a_proxy_that_could_not_solve_it_falls_back_too(self):
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "flaresolverr.lan":
                return httpx.Response(500, json={"status": "error", "message": "timeout"})
            return html()

        net = Net(handler)
        assert (await net.reader(proxy=PROXY).read(DESK))["title"] == "Oak desk"

    async def test_the_proxy_is_never_pointed_inside_the_network(self):
        inside = "https://router.example.com/admin"
        net = Net(lambda r: solved(), {"router.example.com": ["192.168.1.1"]})
        with pytest.raises(web.Refused, match="public internet"):
            await net.reader(said=[inside], proxy=PROXY).read(inside)
        assert net.requests == []

    async def test_a_page_its_browser_was_sent_inside_for_is_not_handed_on(self):
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "flaresolverr.lan":
                return solved("<title>Router admin</title>", url="http://192.168.1.1/admin")
            return html()

        net = Net(handler)
        page = await net.reader(proxy=PROXY).read(DESK)
        # The direct fetch, not what the proxy brought back.
        assert page["title"] == "Oak desk"

    async def test_a_proxy_answer_in_no_known_shape_falls_back_too(self):
        def handler(request: httpx.Request) -> httpx.Response:
            if request.url.host == "flaresolverr.lan":
                return httpx.Response(
                    200, json={"status": "ok", "solution": {"status": [1], "response": 7}}
                )
            return html()

        net = Net(handler)
        assert (await net.reader(proxy=PROXY).read(DESK))["title"] == "Oak desk"

    async def test_with_both_down_the_page_is_simply_not_read(self):
        def handler(request: httpx.Request) -> httpx.Response:
            raise httpx.ConnectError("refused")

        net = Net(handler)
        with pytest.raises(web.Refused, match="could not be loaded"):
            await net.reader(proxy=PROXY).read(DESK)
