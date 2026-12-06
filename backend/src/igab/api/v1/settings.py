import json
import re
from collections.abc import Callable
from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from igab.ai import actions as action_rules
from igab.ai import coach as coach_rules
from igab.ai import keep_alive as keep_alive_rules
from igab.ai import memory as memory_rules
from igab.ai import voice as voice_rules
from igab.ai import web as web_rules
from igab.ai.context_window import CONTEXT_FLOOR
from igab.api.route import CommitRoute
from igab.api.v1.schemas.settings import SettingResponse, SettingUpdate
from igab.dependencies import AdminUser, CurrentUser, get_settings_service
from igab.services.ai_prompts import DEFAULT_PROMPTS
from igab.services.ai_service import invalidate_capabilities
from igab.services.settings_service import SettingsService, served_value

router = APIRouter(route_class=CommitRoute)

EDITABLE_KEYS = {
    "ai_enabled",
    "ollama_host",
    "ollama_model",
    "ollama_vision_model",
    "ai_thinking",
    "ollama_options",
    "ollama_vision_options",
    "ai_vision_timeout_s",
    "ollama_chat_model",
    "ai_chat_timeout_s",
    "ai_chat_num_ctx",
    keep_alive_rules.SETTING,
    action_rules.SETTING_ENABLED,
    *map(action_rules.setting_key, action_rules.KINDS),
    action_rules.SETTING_MCP_ADD_WISH,
    memory_rules.SETTING_ENABLED,
    coach_rules.SETTING_ENABLED,
    coach_rules.SETTING_ON_LINKS,
    voice_rules.SETTING_DEFAULT,
    web_rules.SETTING_ENABLED,
    web_rules.SETTING_PROXY_ENABLED,
    web_rules.SETTING_PROXY_HOST,
    web_rules.SETTING_PROXY_PORT,
    web_rules.SETTING_BROWSER_ENABLED,
    web_rules.SETTING_BROWSER_ADDRESS,
    web_rules.SETTING_BROWSER_TOKEN,
    web_rules.SETTING_SCREENSHOTS,
    "ai_activity_retention_days",
    "sync_log_retention_days",
    "simplefin_auto_relink",
    "backup_interval_hours",
    "backup_keep_days",
    "backup_keep_min",
    "backup_age_recipient",
    "snapshot_interval_hours",
    "snapshot_keep_count",
    "update_check_enabled",
    *DEFAULT_PROMPTS.keys(),
}

# The backup agent clamps to these same bounds — a settings UI must not be
# able to configure backups into not happening.
_BACKUP_INT_BOUNDS = {
    "backup_interval_hours": (1, 168),
    "backup_keep_days": (1, 365),
    "backup_keep_min": (1, 100),
    # 0 is the off switch for automatic budget snapshots, so this one starts
    # at zero where the whole-install backup above starts at one: that agent
    # is always meant to be running, and a per-budget snapshot schedule is a
    # convenience someone may not want at all.
    "snapshot_interval_hours": (0, 168),
    # Never 0 — retention of nothing would be a mass delete dressed as a
    # setting. Turning the schedule off is what "off" means, and
    # domain/snapshot_retention.py refuses a non-positive count as well.
    "snapshot_keep_count": (1, 100),
}


# Settings that change which model the vision capability probe describes. A
# stale probe outlives the fix that made it wrong, so drop it on any write.
_CAPABILITY_KEYS = {"ollama_host", "ollama_model", "ollama_vision_model", "ollama_chat_model"}


def _validate_num_ctx(value: str) -> None:
    """'auto', or a whole number of tokens the floor and a sane ceiling bound."""
    if value.strip().lower() == "auto":
        return
    if value.isdigit() and CONTEXT_FLOOR <= int(value) <= 1_048_576:
        return
    raise HTTPException(
        status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
        detail=(
            "ai_chat_num_ctx must be 'auto' or a whole number of tokens "
            f"between {CONTEXT_FLOOR} and 1048576"
        ),
    )


_ON_OFF = ("true", "false")

#: Settings whose value is one of a fixed few. A table rather than a branch
#: each: the check is the same for all of them, and the list of what a
#: setting may be is then one line to read.
_CHOICES: dict[str, tuple[str, ...]] = {
    "ai_thinking": ("auto", "on", "off"),
    keep_alive_rules.SETTING: keep_alive_rules.CHOICES,
    "update_check_enabled": _ON_OFF,
    "ai_enabled": _ON_OFF,
    action_rules.SETTING_ENABLED: _ON_OFF,
    action_rules.SETTING_MCP_ADD_WISH: _ON_OFF,
    memory_rules.SETTING_ENABLED: _ON_OFF,
    coach_rules.SETTING_ENABLED: _ON_OFF,
    coach_rules.SETTING_ON_LINKS: _ON_OFF,
    voice_rules.SETTING_DEFAULT: voice_rules.VOICES,
    web_rules.SETTING_ENABLED: _ON_OFF,
    web_rules.SETTING_PROXY_ENABLED: _ON_OFF,
    web_rules.SETTING_BROWSER_ENABLED: _ON_OFF,
    web_rules.SETTING_SCREENSHOTS: _ON_OFF,
    **{action_rules.setting_key(kind): action_rules.MODES for kind in action_rules.KINDS},
}


#: Settings with a shape of their own: the test for it, and what to say when
#: a value fails it.
_FORMATS: dict[str, tuple[Callable[[str], bool], str]] = {
    web_rules.SETTING_PROXY_HOST: (
        lambda value: not value or web_rules.valid_proxy_host(value),
        "a host name or address alone, with no http:// or port",
    ),
    web_rules.SETTING_BROWSER_ADDRESS: (
        lambda value: not value or web_rules.browser_address(value) is not None,
        "a DevTools address such as ws://obscura.lan:9222 or http://chrome.lan:9222",
    ),
    web_rules.SETTING_BROWSER_TOKEN: (
        lambda value: len(value) <= 512 and not any(c.isspace() for c in value),
        "the token alone, with no spaces",
    ),
    web_rules.SETTING_PROXY_PORT: (
        web_rules.valid_proxy_port,
        "a port number between 1 and 65535",
    ),
}


def _validate_setting(key: str, value: str) -> None:
    if key in ("ollama_options", "ollama_vision_options"):
        try:
            parsed = json.loads(value or "{}")
        except json.JSONDecodeError:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{key} must be valid JSON",
            )
        if not isinstance(parsed, dict):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{key} must be a JSON object",
            )
    elif key in ("ai_vision_timeout_s", "ai_chat_timeout_s"):
        if not value.isdigit() or int(value) <= 0:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{key} must be a positive integer",
            )
    elif key == "ai_chat_num_ctx":
        _validate_num_ctx(value)
    elif key in _BACKUP_INT_BOUNDS:
        lo, hi = _BACKUP_INT_BOUNDS[key]
        if not value.isdigit() or not lo <= int(value) <= hi:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{key} must be an integer between {lo} and {hi}",
            )
    elif key in _CHOICES:
        if value not in _CHOICES[key]:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail=f"{key} must be one of: {', '.join(_CHOICES[key])}",
            )
    elif key in _FORMATS:
        fits, wanted = _FORMATS[key]
        if not fits(value):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY, detail=f"{key} must be {wanted}"
            )
    elif key == "backup_age_recipient":
        if value and not re.fullmatch(r"age1[0-9a-z]+", value):
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_ENTITY,
                detail="backup_age_recipient must be an age public key (age1...) or empty",
            )


@router.get("/settings", response_model=list[SettingResponse])
async def get_settings(
    current_user: CurrentUser,
    svc: Annotated[SettingsService, Depends(get_settings_service)],
) -> list[SettingResponse]:
    detailed = await svc.get_all_detailed()
    return [SettingResponse(**item) for item in detailed]


# Writes are admin-gated: app_settings is a household-global singleton
# (AI config, backup schedule) — a member mis-tap must not reconfigure the
# server. Reads stay open: every client needs the values.
# Settings writes are deliberately absent from the change log (see
# change_log.py's exclusion list): app settings are household-global with no
# budget to file under, and change_log.budget_id is NOT NULL by design.
@router.put("/settings/{key}", response_model=SettingResponse)
async def update_setting(
    key: str,
    body: SettingUpdate,
    current_user: AdminUser,
    svc: Annotated[SettingsService, Depends(get_settings_service)],
) -> SettingResponse:
    if key not in EDITABLE_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Setting '{key}' is not editable via API",
        )
    _validate_setting(key, body.value)
    await svc.set(key, body.value)
    if key in _CAPABILITY_KEYS:
        invalidate_capabilities()
    return SettingResponse(key=key, is_overridden=True, **served_value(key, body.value))


@router.delete("/settings/{key}", response_model=SettingResponse)
async def reset_setting(
    key: str,
    current_user: AdminUser,
    svc: Annotated[SettingsService, Depends(get_settings_service)],
) -> SettingResponse:
    """Remove the stored override; the setting reverts to its env/default value."""
    if key not in EDITABLE_KEYS:
        raise HTTPException(
            status_code=status.HTTP_400_BAD_REQUEST,
            detail=f"Setting '{key}' is not editable via API",
        )
    await svc.unset(key)
    if key in _CAPABILITY_KEYS:
        invalidate_capabilities()
    effective = await svc.get(key)
    return SettingResponse(key=key, is_overridden=False, **served_value(key, effective))
