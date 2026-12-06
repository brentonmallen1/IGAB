import os
from typing import TypedDict

from igab.ai import actions as action_rules
from igab.ai import coach as coach_rules
from igab.ai import keep_alive as keep_alive_rules
from igab.ai import memory as memory_rules
from igab.ai import voice as voice_rules
from igab.ai import web as web_rules
from igab.repositories.settings_repo import SettingsRepository
from igab.services.ai_prompts import DEFAULT_PROMPTS, PROMPT_PLACEHOLDERS

#: Settings that are written and used but never served back: any member can
#: read the settings list, and a bearer token for a service on the household's
#: network is not something every member's browser needs to hold.
WRITE_ONLY = frozenset({web_rules.SETTING_BROWSER_TOKEN})


class ServedValue(TypedDict, total=False):
    value: str | None
    is_set: bool


def served_value(key: str, value: str | None) -> ServedValue:
    """A setting's value as it may be served: a write-only one as whether it
    is set, never what it is. The one place that decides it, for the
    listing and for what a write or a reset answers."""
    if key in WRITE_ONLY:
        return {"value": "", "is_set": bool(value)}
    return {"value": value}


DEFAULTS: dict[str, str] = {
    # Master switch for AI features — false until the user explicitly enables
    "ai_enabled": "false",
    "ollama_host": "http://localhost:11434",
    "ollama_model": "llama3.2",
    # Optional model used for vision tasks (receipt extraction). Empty means
    # "use ollama_model".
    "ollama_vision_model": "",
    # 'auto' = enable thinking only when the model advertises the capability;
    # 'on'/'off' force it.
    "ai_thinking": "auto",
    # JSON objects merged into every Ollama request's options. Vision options
    # are merged on top for vision tasks only.
    "ollama_options": "{}",
    "ollama_vision_options": "{}",
    # How long Ollama keeps a model loaded after a request — see
    # igab.ai.keep_alive. Longer than Ollama's own five minutes, so a question
    # asked after a pause does not wait for the model to load again.
    keep_alive_rules.SETTING: keep_alive_rules.DEFAULT,
    # Request timeout for vision calls — big models on modest hardware are slow.
    "ai_vision_timeout_s": "300",
    # Backup agent settings — polled from the DB by scripts/db-backup.sh each
    # cycle, so UI changes apply without a container restart. Env vars
    # (BACKUP_INTERVAL_HOURS etc.) remain the defaults/fallback.
    "backup_interval_hours": "24",
    "backup_keep_days": "30",
    "backup_keep_min": "7",
    "backup_age_recipient": "",
    # Opt-in check against GitHub releases for self-hosted installs; off by
    # default — the app never phones home unless this is switched on.
    "update_check_enabled": "false",
    # How long finished (done/error) AI activity log entries are kept before
    # the nightly cleanup removes them. 0 = keep forever. Transactions and
    # their attachments are never touched — only the log rows and any
    # job-owned staging files.
    "ai_activity_retention_days": "30",
    # Repoint an account whose bank id the bridge reissued, when exactly one
    # unclaimed account carries that account's own name. Only an exact name
    # match is ever acted on; anything less certain is offered to the user
    # with the suggestion prefilled. Safe only because a re-identified account
    # adopts its existing rows rather than duplicating them.
    "simplefin_auto_relink": "true",
    # How long the bank-sync log is kept before the nightly cleanup removes
    # it. 0 = keep forever. Only log rows: transactions a sync imported are
    # the user's records and are never touched.
    "sync_log_retention_days": "30",
    # Optional model for the chat panel. Empty means "use ollama_model". The
    # chat model needs the `tools` capability the way the vision model needs
    # `vision`, so it gets its own override for the same reason.
    "ollama_chat_model": "",
    # Chat with a tool loop is several round trips, not one completion.
    "ai_chat_timeout_s": "120",
    # The context window (num_ctx) the assistant asks Ollama for. "auto"
    # sizes it from what the model reports, capped — see
    # igab.ai.context_window. A number is used as written. Ollama's own
    # default is small enough to drop the system prompt on a big budget.
    "ai_chat_num_ctx": "auto",
    # Whether the assistant may propose changes to the budget at all, and how
    # each kind is decided — see igab.ai.actions. Off, and asking, by default:
    # nothing here should ever be the reason money moved that nobody meant to.
    **action_rules.setting_defaults(),
    # Whether an assistant connected over MCP may add to the wishlist. Off:
    # a key reads until someone decides it may write.
    action_rules.SETTING_MCP_ADD_WISH: "false",
    # Whether the assistant keeps what the household tells it between
    # conversations — see igab.ai.memory. On: everything kept is shown on the
    # answer that kept it, and listed under AI Activity, with Forget on both.
    memory_rules.SETTING_ENABLED: "true",
    # Whether a question about buying something is met with the figures and
    # a question back, rather than an answer — see igab.ai.coach. On. A bare
    # pasted link starting it is a separate switch, off.
    coach_rules.SETTING_ENABLED: "true",
    voice_rules.SETTING_DEFAULT: voice_rules.DEFAULT_VOICE,
    coach_rules.SETTING_ON_LINKS: "false",
    # Whether the assistant may open a link the person pasted — see
    # igab.ai.web. Off: it is the one thing the chat does that leaves the
    # house. The FlareSolverr proxy is a further, separate opt-in.
    web_rules.SETTING_ENABLED: "false",
    web_rules.SETTING_PROXY_ENABLED: "false",
    web_rules.SETTING_PROXY_HOST: "",
    web_rules.SETTING_PROXY_PORT: web_rules.DEFAULT_PROXY_PORT,
    web_rules.SETTING_BROWSER_ENABLED: "false",
    web_rules.SETTING_BROWSER_ADDRESS: "",
    web_rules.SETTING_BROWSER_TOKEN: "",
    web_rules.SETTING_SCREENSHOTS: "false",
    **DEFAULT_PROMPTS,
}


class SettingsService:
    def __init__(self, repo: SettingsRepository) -> None:
        self.repo = repo

    async def get(self, key: str) -> str | None:
        db_val = await self.repo.get(key)
        if db_val is not None and db_val.value is not None:
            return db_val.value
        env_val = os.getenv(key.upper())
        if env_val:
            return env_val
        return DEFAULTS.get(key)

    async def get_all(self) -> dict[str, str | None]:
        rows = await self.repo.get_all()
        db_map = {r.key: r.value for r in rows}
        result: dict[str, str | None] = {}
        for key, default in DEFAULTS.items():
            env_val = os.getenv(key.upper())
            db_val = db_map.get(key)
            # Mirror get(): an explicit DB row wins even when empty — "" is how
            # "vision override off" is stored, and it must beat an env var.
            result[key] = db_val if db_val is not None else (env_val or default)
        return result

    async def get_all_detailed(self) -> list[dict]:
        """All settings with override state, for the settings UI. A
        write-only setting is listed as set or not, never with its value."""
        rows = await self.repo.get_all()
        db_map = {r.key: r.value for r in rows}
        result = []
        for key, default in DEFAULTS.items():
            env_val = os.getenv(key.upper())
            db_val = db_map.get(key)
            # Same resolution as get(): an explicit-but-empty DB row wins
            # over env. With `or` the UI would show an env
            # OLLAMA_VISION_MODEL the worker correctly ignores.
            value = db_val if db_val is not None else (env_val or default)
            item = {
                "key": key,
                "value": value,
                "is_overridden": db_val is not None,
                "default_value": default,
                "placeholders": PROMPT_PLACEHOLDERS.get(key),
            }
            result.append(item | served_value(key, value))
        return result

    async def set(self, key: str, value: str) -> None:
        await self.repo.set(key, value)

    async def unset(self, key: str) -> None:
        """Remove the stored override so the key reverts to env/default."""
        await self.repo.delete(key)

    async def seed_from_env(self) -> None:
        """Seed Ollama defaults from env vars if not already set in DB."""
        from igab.config import settings

        for key, env_val in [
            ("ollama_host", settings.OLLAMA_HOST),
            ("ollama_model", settings.OLLAMA_MODEL),
        ]:
            existing = await self.repo.get(key)
            if existing is None and env_val:
                await self.repo.set(key, env_val)
