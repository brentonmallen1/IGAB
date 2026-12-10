import logging
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request, status
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy.exc import IntegrityError

from igab.api.v1.router import api_router
from igab.config import DEV_SECRET_KEY, settings
from igab.db import query_stats
from igab.db.session import engine, init_db
from igab.domain.exceptions import IGABError, NotFoundError
from igab.mcp.server import mcp_app
from igab.tasks.ai_worker import ai_worker
from igab.tasks.scheduler import start_scheduler, stop_scheduler

logger = logging.getLogger(__name__)

# Known-insecure sentinel values shipped in config.py defaults and .env.example.
# Booting with any of these means the operator never configured security, so an
# attacker who reads the public source could forge tokens or log in as admin.
_INSECURE_SECRET_KEYS = frozenset(
    {
        DEV_SECRET_KEY,
        # The default before it was lengthened past PyJWT's 32-byte warning;
        # short anyway, and named so an old .env still reads as a default.
        "dev-secret-change-in-production",
        "changeme-generate-with-openssl-rand-hex-32",
    }
)
_INSECURE_ADMIN_PASSWORDS = frozenset({"changeme"})


def _validate_security_config() -> None:
    """Refuse to boot with default/insecure security settings.

    HS256 JWTs are signed with SECRET_KEY, so a public default key lets anyone
    forge a valid token for any user. A default admin password is a published
    credential. Fail fast rather than serve with either.
    """
    key = settings.SECRET_KEY
    if not key or key in _INSECURE_SECRET_KEYS or len(key) < 32:
        raise RuntimeError(
            "SECRET_KEY is unset, still a shipped example value, or shorter than "
            "32 characters. Set a strong random SECRET_KEY "
            "(e.g. `openssl rand -hex 32`) before starting IGAB."
        )
    if not settings.ADMIN_PASSWORD or settings.ADMIN_PASSWORD in _INSECURE_ADMIN_PASSWORDS:
        raise RuntimeError(
            "ADMIN_PASSWORD is unset or still the shipped example value "
            "('changeme'). Set it to any other value (a strong one — this is "
            "the admin login) before starting IGAB."
        )


def _configure_logging() -> None:
    """Give the app's own loggers somewhere to go.

    Uvicorn configures `uvicorn.*` and leaves the root logger alone, so every
    `logger.info` in this codebase was discarded before this existed — which
    is why `docker logs` had nothing to say about a bank sync that imported
    nothing for nine days. `force=True` because uvicorn may have installed a
    handler already.
    """
    level = logging.getLevelNamesMapping().get(settings.LOG_LEVEL.upper(), logging.INFO)
    logging.basicConfig(
        level=level,
        format="%(asctime)s %(levelname)-8s %(name)s: %(message)s",
        force=True,
    )
    # SQLAlchemy at INFO echoes every statement; the app's own level should
    # not drag the whole query log in with it.
    logging.getLogger("sqlalchemy.engine").setLevel(logging.WARNING)
    # httpx logs every request URL at INFO. RealtyAPI's carry the house's
    # address and CarAPI's the key itself (its `token` parameter), neither
    # of which belongs in a log.
    logging.getLogger("httpx").setLevel(logging.WARNING)


#: Built once, at import, so the mount and the lifespan below hold the SAME
#: app — the session manager lives on it, and two instances would mean
#: starting one and serving the other.
_mcp_app = mcp_app()


@asynccontextmanager
async def lifespan(app: FastAPI):
    _configure_logging()
    _validate_security_config()
    await init_db()
    await _bootstrap_admin()
    await _seed_settings()
    start_scheduler()
    await ai_worker.startup_recovery()
    ai_worker.start()
    # A MOUNTED sub-app's lifespan never runs — Starlette only calls the
    # outermost one — and the MCP transport's session manager is started by
    # its lifespan. Without this every request reaches it and fails with
    # "Task group is not initialized", which reads like a bug in the SDK.
    async with _mcp_app.router.lifespan_context(_mcp_app):
        yield
    await ai_worker.stop()
    stop_scheduler()
    await engine.dispose()


async def _seed_settings() -> None:
    from igab.db.session import AsyncSessionLocal
    from igab.repositories.settings_repo import SettingsRepository
    from igab.services.settings_service import SettingsService

    async with AsyncSessionLocal() as session:
        try:
            svc = SettingsService(SettingsRepository(session))
            await svc.seed_from_env()
            await session.commit()
        except Exception:
            await session.rollback()


async def _bootstrap_admin() -> None:
    """Create the admin user, or re-sync its password to ADMIN_PASSWORD.

    The env var is the ONLY credential source — there is no in-app
    change-password flow — so boot must treat it as the truth. This used to
    create-if-missing and then ignore the env forever, which meant editing
    ADMIN_PASSWORD silently locked the admin out: the new value was never
    hashed into the row, and login kept checking against the old hash.
    Only the ADMIN_EMAIL user is touched; other users are unaffected."""
    from igab.db.session import AsyncSessionLocal
    from igab.repositories.user_repo import UserRepository
    from igab.services.auth_service import AuthService

    async with AsyncSessionLocal() as session:
        auth = AuthService(UserRepository(session))
        try:
            outcome = await auth.sync_admin(settings.ADMIN_EMAIL, settings.ADMIN_PASSWORD)
            await session.commit()
            if outcome == "updated":
                logger.info("admin password re-synced from ADMIN_PASSWORD")
        except Exception:
            logger.exception("admin bootstrap failed")
            await session.rollback()


app = FastAPI(
    title="IGAB API",
    description="I've Got A Budget — self-hosted envelope budgeting",
    version="1.0.0",
    lifespan=lifespan,
)


# Registered before CORSMiddleware so CORS wraps these 503s too.
@app.middleware("http")
async def maintenance_guard(request: Request, call_next):
    from igab.services import backup_service

    if (
        backup_service.maintenance_active()
        and request.url.path.startswith("/api")
        and request.url.path != "/api/v1/backups/status"
    ):
        return JSONResponse(
            status_code=status.HTTP_503_SERVICE_UNAVAILABLE,
            content={"detail": "Restoring from backup — the app will restart shortly"},
        )
    return await call_next(request)


if settings.LOG_QUERY_STATS:
    query_stats.install(engine.sync_engine)

    @app.middleware("http")
    async def log_query_stats(request: Request, call_next):
        """One line per request — statements, database time, wall time — and
        the same figures as a `Server-Timing` header for the browser."""
        started = time.perf_counter()
        with query_stats.measuring() as stats:
            response = await call_next(request)
        total = time.perf_counter() - started
        logger.info(
            "%s %s -> %d: %d statements, %.1f ms in the database, %.1f ms total",
            request.method,
            request.url.path,
            response.status_code,
            stats.statements,
            stats.db_seconds * 1000,
            total * 1000,
        )
        response.headers["Server-Timing"] = query_stats.server_timing(stats, total)
        return response


app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.CORS_ORIGINS,
    allow_credentials=True,
    allow_methods=["*"],
    allow_headers=["*"],
    # The frontend runs on another origin in development, where a script can
    # read a cross-origin response header only if it is exposed.
    expose_headers=["Server-Timing"] if settings.LOG_QUERY_STATS else [],
)


@app.exception_handler(NotFoundError)
async def not_found_handler(request: Request, exc: NotFoundError) -> JSONResponse:
    return JSONResponse(status_code=status.HTTP_404_NOT_FOUND, content={"detail": str(exc)})


@app.exception_handler(IGABError)
async def igab_error_handler(request: Request, exc: IGABError) -> JSONResponse:
    return JSONResponse(status_code=status.HTTP_400_BAD_REQUEST, content={"detail": str(exc)})


#: Friendly text per unique constraint, so "I named two things the same" —
#: an ordinary mistake — reads as a 409 the UI can show instead of a 500.
#: Keyed by the constraint's own name, which means a router cannot forget to
#: handle its own table: adding the constraint is what registers the message.
#: Doing this per-route is what let budget_filters ship without the handling
#: its sibling budget_views got in the same change, and let a duplicate
#: PLACEMENT surface as 'a view named "" already exists'.
_UNIQUE_CONSTRAINT_DETAIL: dict[str, str] = {
    "uq_budget_user_name": "You already have a budget with that name",
    "uq_account_budget_name_live": "An account with that name already exists in this budget",
    "uq_account_type_budget_key": "An account type with that key already exists",
    "uq_payee_budget_name_live": "A payee with that name already exists in this budget",
    "uq_category_group_budget_name_live": "A category group with that name already exists",
    "uq_category_group_name_live": "A category with that name already exists in this group",
    "uq_budget_filter_budget_name_live": "A filter with that name already exists in this budget",
    "uq_filter_category": "That category is already in this filter",
    "uq_budget_view_budget_name_live": "A view with that name already exists in this budget",
    "uq_budget_view_group_name": "This view already has a group with that name",
    "uq_budget_view_placement": "That category is placed more than once in this view",
    "uq_tag_budget_name_live": "A tag with that name already exists in this budget",
}


def _violated_constraint(exc: IntegrityError) -> str | None:
    """The constraint name asyncpg reports, if this is a constraint violation."""
    return getattr(getattr(exc.orig, "__cause__", None), "constraint_name", None)


@app.exception_handler(IntegrityError)
async def integrity_error_handler(request: Request, exc: IntegrityError) -> JSONResponse:
    detail = _UNIQUE_CONSTRAINT_DETAIL.get(_violated_constraint(exc) or "")
    if detail is None:
        # Not a name collision we have copy for — a real fault, so let the
        # catch-all own it rather than dressing it up as the user's mistake.
        return await unhandled_exception_handler(request, exc)
    return JSONResponse(status_code=status.HTTP_409_CONFLICT, content={"detail": detail})


@app.exception_handler(Exception)
async def unhandled_exception_handler(request: Request, exc: Exception) -> JSONResponse:
    # Catch-all so unhandled DB/runtime errors return a proper 500 WITH CORS headers.
    # Without this, ServerErrorMiddleware sends the 500 outside the CORS wrapper.
    return JSONResponse(
        status_code=status.HTTP_500_INTERNAL_SERVER_ERROR,
        content={"detail": "Internal server error"},
    )


app.include_router(api_router, prefix="/api/v1")

# The MCP endpoint is its own ASGI app, mounted rather than routed: it speaks
# a protocol, not REST, and it authenticates with an API key instead of the
# session JWT every route above takes. Under /api/v1 so the existing nginx
# `location /api/` proxies it with no config change and no second port.
app.mount("/api/v1/mcp", _mcp_app)


@app.get("/health")
async def health() -> dict:
    return {"status": "ok"}
