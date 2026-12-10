import logging
from datetime import UTC, datetime

from apscheduler.schedulers.asyncio import AsyncIOScheduler

logger = logging.getLogger(__name__)

scheduler = AsyncIOScheduler()


#: The nightly run that posts scheduled transactions, and its one-shot
#: catch-up at startup.
SCHEDULED_TRANSACTIONS_JOB = "process_scheduled_transactions"
SCHEDULED_TRANSACTIONS_STARTUP_JOB = "process_scheduled_transactions_startup"
#: The daily read of wishes' pages whose price is watched on a schedule.
PRICE_WATCH_JOB = "wishlist_price_watch"
#: The daily read of houses whose estimated value is tracked online.
PROPERTY_VALUES_JOB = "property_valuations"
#: The daily read of cars whose estimated value is tracked online.
VEHICLE_VALUES_JOB = "vehicle_valuations"


async def _schema_behind_code(session) -> str | None:
    """The database's migration revision when it is not the code's head;
    None when they agree, or when either side cannot say (a schema built
    from the models has no `alembic_version`; an install without the
    scripts has no history).

    Every schedule posts itself, and the migration that removed the
    remind-only mode is also the one that rolled months of overdue
    schedules forward without posting them. Code started against a
    database that has not run it — `just dev-backend` on a dev copy owed a
    migration — would post that whole backlog on its first run.
    """
    from igab.services.budget_snapshot import current_revision, migration_history

    history = migration_history()
    at = await current_revision(session)
    if not history or not at or at == history[-1]:
        return None
    return at


async def process_due_scheduled_transactions() -> None:
    from sqlalchemy import select

    from igab.db.models import Budget
    from igab.db.session import AsyncSessionLocal
    from igab.repositories.scheduled_transaction_repo import ScheduledTransactionRepository
    from igab.services.scheduled_transaction_service import ScheduledTransactionService
    from igab.services.transaction_service import build_transaction_service
    from igab.utils.clock import today_server_local

    async with AsyncSessionLocal() as session:
        try:
            behind = await _schema_behind_code(session)
            if behind is not None:
                logger.warning(
                    "Scheduled transactions not posted: the database is at migration %s, "
                    "not the code's head. Run the migrations; the next run catches up.",
                    behind,
                )
                return
            # The household's day, not UTC's: the cron below fires in TZ, and
            # a schedule is due on the day the household is living in.
            today = today_server_local()
            result = await session.execute(select(Budget))
            budgets = list(result.scalars().all())

            txn_svc = build_transaction_service(session)
            sched_svc = ScheduledTransactionService(
                ScheduledTransactionRepository(session), txn_svc
            )

            # Per budget, so one budget's bad schedule cannot cost every other
            # budget its nightly run. A schedule can outlive what it points at
            # — archive the envelope it files into and the row it tries to
            # enter is refused — and the rollback that used to follow discarded
            # the work already done for every budget processed before it.
            for budget in budgets:
                try:
                    await sched_svc.process_due(budget.id, today)
                    await session.commit()
                except Exception:
                    await session.rollback()
                    logger.exception("Scheduled transactions failed for budget %s", budget.id)
        except Exception:
            await session.rollback()
            logger.exception("Scheduled transaction run failed")


async def process_auto_simplefin_sync() -> None:
    """Hourly job: sync every connection scheduled for the current hour.

    `sync_hours` is the whole schedule — a list of UTC hours. Whether the user
    authored it as "every 4 hours" or picked two times by hand, the question
    here is the same one, which is why there is only one field to ask it of.
    """
    from sqlalchemy import select

    from igab.db.models import SimpleFINConnection
    from igab.db.session import AsyncSessionLocal
    from igab.repositories.account_repo import AccountRepository
    from igab.repositories.simplefin_repo import SimpleFINRepository
    from igab.repositories.transaction_repo import TransactionRepository
    from igab.services.simplefin_service import SimpleFINService
    from igab.services.transaction_matching_service import build_transaction_matching_service
    from igab.services.transaction_service import build_transaction_service

    current_hour = datetime.now(UTC).hour

    async with AsyncSessionLocal() as session:
        try:
            result = await session.execute(
                select(SimpleFINConnection)
                .where(SimpleFINConnection.sync_enabled == True)  # noqa: E712
                .order_by(SimpleFINConnection.created_at, SimpleFINConnection.id)
            )
            # Plain values, read once: a failed run rolls the session back,
            # which expires every row it loaded, and the next connection's
            # schedule would then be a lazy load this session cannot make.
            due = [
                (conn.id, conn.budget_id)
                for conn in result.scalars().all()
                if current_hour in (conn.sync_hours or [])
            ]

            for connection_id, budget_id in due:
                txn_svc = build_transaction_service(session)
                svc = SimpleFINService(
                    session,
                    SimpleFINRepository(session),
                    AccountRepository(session),
                    TransactionRepository(session),
                    txn_svc,
                    build_transaction_matching_service(session, txn_svc),
                )

                # Once per connection, into its own budget, committed as it
                # goes — the same shape as the scheduled-transactions job
                # above, and for the same reason: one bad run must not roll
                # back every other connection's imports for the hour, and a
                # failure must say whose it was. A connection used to be run
                # once for EVERY budget its owner belonged to, each run a
                # request against the one daily quota.
                try:
                    result = await svc.sync(connection_id)
                    await session.commit()
                except Exception:
                    await session.rollback()
                    logger.exception(
                        "Automatic SimpleFIN sync failed for connection %s budget %s",
                        connection_id,
                        budget_id,
                    )
                    continue
                if result.get("error"):
                    logger.warning(
                        "simplefin: scheduled sync connection=%s budget=%s: %s",
                        connection_id,
                        budget_id,
                        result["error"],
                    )
        except Exception:
            logger.exception("Automatic SimpleFIN sync failed")
            await session.rollback()


async def _sweep_ai_staging() -> None:
    from igab.tasks.ai_worker import sweep_orphaned_staging

    await sweep_orphaned_staging()


async def _cleanup_ai_jobs() -> None:
    from igab.tasks.ai_worker import cleanup_old_jobs

    await cleanup_old_jobs()


async def _cleanup_sync_logs() -> None:
    """Nightly retention pass over the bank-sync log.

    Only log rows. The transactions a sync imported are the user's records and
    are never in scope here.
    """
    from igab.db.session import AsyncSessionLocal
    from igab.repositories.settings_repo import SettingsRepository
    from igab.repositories.sync_run_repo import SyncRunRepository
    from igab.services.settings_service import SettingsService

    async with AsyncSessionLocal() as session:
        try:
            raw = await SettingsService(SettingsRepository(session)).get("sync_log_retention_days")
            try:
                days = int(raw or "30")
            except ValueError:
                days = 30
            if days <= 0:
                return
            removed = await SyncRunRepository(session).purge_older_than(days)
            await session.commit()
        except Exception:
            await session.rollback()
            logger.exception("sync log retention cleanup failed")
            return
    if removed:
        logger.info("simplefin: retention cleanup removed %d old sync run(s)", removed)


async def _run_scheduled_snapshots() -> None:
    from igab.tasks.snapshot_job import run_scheduled_snapshots

    await run_scheduled_snapshots()


async def run_price_watch() -> None:
    """Daily: read the pages of wishes whose price is checked on a schedule
    (`tasks/price_watch.py`). A failure is logged, never raised: the next
    day's run picks up whatever is still due."""
    from igab.tasks.price_watch import run_scheduled_price_watch

    try:
        await run_scheduled_price_watch()
    except Exception:
        logger.exception("Wishlist price watch failed")


async def run_property_valuations() -> None:
    """Daily: read the houses whose value is tracked online and due
    (`tasks/property_valuations.py`). Logged, never raised: whatever is
    still due is read tomorrow."""
    from igab.tasks.property_valuations import run_scheduled_property_valuations

    try:
        await run_scheduled_property_valuations()
    except Exception:
        logger.exception("Property valuations failed")


async def run_vehicle_valuations() -> None:
    """Daily: read the cars whose value is tracked online and due
    (`tasks/vehicle_valuations.py`). Logged, never raised."""
    from igab.tasks.vehicle_valuations import run_scheduled_vehicle_valuations

    try:
        await run_scheduled_vehicle_valuations()
    except Exception:
        logger.exception("Vehicle valuations failed")


async def _sweep_attachments() -> None:
    from igab.tasks.attachment_sweep import sweep_attachments

    await sweep_attachments()


def start_scheduler() -> None:
    # Every schedule posts on its date, so a night the server was down is a
    # night of bills owed. coalesce: a backlog of missed firings is one run
    # (the run itself posts every missed occurrence, each on its own date).
    # misfire_grace_time: a firing up to an hour late — the event loop busy,
    # the host asleep — still runs instead of being dropped.
    scheduler.add_job(
        process_due_scheduled_transactions,
        trigger="cron",
        hour=0,
        minute=5,
        id=SCHEDULED_TRANSACTIONS_JOB,
        replace_existing=True,
        coalesce=True,
        misfire_grace_time=3600,
    )
    # The jobstore is in memory, so a restart forgets what the cron missed
    # while the server was down. One run at startup catches up; with no
    # trigger, APScheduler runs it once, now.
    scheduler.add_job(
        process_due_scheduled_transactions,
        id=SCHEDULED_TRANSACTIONS_STARTUP_JOB,
        replace_existing=True,
    )
    scheduler.add_job(
        process_auto_simplefin_sync,
        trigger="cron",
        minute=0,
        id="auto_simplefin_sync",
        replace_existing=True,
    )
    scheduler.add_job(
        _sweep_ai_staging,
        trigger="cron",
        hour=3,
        minute=15,
        id="sweep_ai_staging",
        replace_existing=True,
    )
    scheduler.add_job(
        _sweep_attachments,
        trigger="cron",
        hour=3,
        minute=30,
        id="sweep_attachments",
        replace_existing=True,
    )
    scheduler.add_job(
        _cleanup_ai_jobs,
        trigger="cron",
        hour=3,
        minute=45,
        id="cleanup_ai_jobs",
        replace_existing=True,
    )
    # Hourly, but the job itself decides whether enough time has passed —
    # the interval is a setting, so it cannot be a cron expression fixed at
    # startup without a restart to change it.
    scheduler.add_job(
        _run_scheduled_snapshots,
        trigger="cron",
        minute=20,
        id="scheduled_budget_snapshots",
        replace_existing=True,
    )
    # Mid-morning in the household's zone, not at midnight beside the bills:
    # nothing here is owed on a date, a shop's site is likelier to be up and
    # unhurried, and a day the server missed is simply read the next day.
    scheduler.add_job(
        run_price_watch,
        trigger="cron",
        hour=9,
        minute=40,
        id=PRICE_WATCH_JOB,
        replace_existing=True,
        coalesce=True,
        misfire_grace_time=3600,
    )
    # Early morning in the household's zone, away from the bills at
    # midnight and the price watch: a value is owed on no date, and a house
    # the server missed is simply read the next day.
    scheduler.add_job(
        run_property_valuations,
        trigger="cron",
        hour=6,
        minute=30,
        id=PROPERTY_VALUES_JOB,
        replace_existing=True,
        coalesce=True,
        misfire_grace_time=3600,
    )
    # Beside the houses, for the same reasons.
    scheduler.add_job(
        run_vehicle_valuations,
        trigger="cron",
        hour=6,
        minute=40,
        id=VEHICLE_VALUES_JOB,
        replace_existing=True,
        coalesce=True,
        misfire_grace_time=3600,
    )
    scheduler.add_job(
        _cleanup_sync_logs,
        trigger="cron",
        hour=3,
        minute=50,
        id="cleanup_sync_logs",
        replace_existing=True,
    )
    scheduler.start()


def stop_scheduler() -> None:
    if scheduler.running:
        scheduler.shutdown()
