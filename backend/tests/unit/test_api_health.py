"""`/api/v1/health`: what the app's reachability probe and the AIO healthcheck call.

It lives under `/api/` because that is the only prefix nginx proxies; the root
`/health` falls to the SPA there and answers 200 with the API down.
"""

from httpx import ASGITransport, AsyncClient


async def test_health_answers_without_a_session():
    # Given the real app and no credentials
    from igab.main import app

    async with AsyncClient(transport=ASGITransport(app=app), base_url="http://test") as client:
        # When the probe calls the health route
        resp = await client.get("/api/v1/health")

    # Then it answers ok: a signed-out or expired client can still tell
    # "server down" from "server up"
    assert resp.status_code == 200
    assert resp.json() == {"status": "ok"}
