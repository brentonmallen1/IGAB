from typing import Annotated

from fastapi import APIRouter, Depends, HTTPException, status

from igab.ai import coach, voice
from igab.api.route import CommitRoute
from igab.api.v1.schemas.auth import (
    ChangePasswordRequest,
    LoginRequest,
    MeUpdateRequest,
    RefreshRequest,
    TokenResponse,
    UserResponse,
)
from igab.db.models import User
from igab.dependencies import CurrentUser, SessionDep, get_auth_service, get_settings_service
from igab.domain.exceptions import AuthenticationError
from igab.services.auth_service import AuthService
from igab.services.settings_service import SettingsService

router = APIRouter(route_class=CommitRoute)


@router.post("/login", response_model=TokenResponse)
async def login(
    body: LoginRequest,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
) -> TokenResponse:
    try:
        access_token, refresh_token = await auth_service.login(body.email, body.password)
        return TokenResponse(access_token=access_token, refresh_token=refresh_token)
    except AuthenticationError as e:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(e)) from e


@router.post("/refresh", response_model=TokenResponse)
async def refresh(
    body: RefreshRequest,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
) -> TokenResponse:
    try:
        access_token = await auth_service.refresh(body.refresh_token)
        return TokenResponse(access_token=access_token, refresh_token=body.refresh_token)
    except AuthenticationError as e:
        raise HTTPException(status_code=status.HTTP_401_UNAUTHORIZED, detail=str(e)) from e


def _me(user: User, household_voice: str | None) -> UserResponse:
    return UserResponse(
        id=user.id,
        email=user.email,
        display_name=user.display_name,
        is_admin=user.is_admin,
        coach_tone=user.coach_tone if user.coach_tone in coach.TONES else coach.DEFAULT_TONE,
        coach_tones=list(coach.TONES),
        assistant_voice=voice.voice_or_default(user.assistant_voice, household_voice),
        assistant_voices=list(voice.VOICES),
        assistant_voice_is_own=user.assistant_voice in voice.VOICES,
    )


SettingsDep = Annotated[SettingsService, Depends(get_settings_service)]


@router.get("/me", response_model=UserResponse)
async def me(current_user: CurrentUser, settings: SettingsDep) -> UserResponse:
    return _me(current_user, await settings.get(voice.SETTING_DEFAULT))


@router.patch("/me", response_model=UserResponse)
async def update_me(
    body: MeUpdateRequest, current_user: CurrentUser, session: SessionDep, settings: SettingsDep
) -> UserResponse:
    """Change what is one's own to change: the name one goes by, and how
    direct the assistant is about a purchase.

    Open to everyone for their own account. The admin-only user endpoints
    stay the way to change someone else's, or anything about access.
    """
    # The request's own copy of the row: `current_user` may have been loaded
    # by another session, and a change to it would not be written.
    user = await session.get(User, current_user.id)
    if user is None:
        raise HTTPException(status_code=status.HTTP_404_NOT_FOUND, detail="User not found")
    if "display_name" in body.model_fields_set:
        user.display_name = (body.display_name or "").strip() or None
    if body.coach_tone is not None:
        if body.coach_tone not in coach.TONES:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"coach_tone must be one of: {', '.join(coach.TONES)}",
            )
        user.coach_tone = body.coach_tone
    if body.assistant_voice is not None:
        if body.assistant_voice and body.assistant_voice not in voice.VOICES:
            raise HTTPException(
                status_code=status.HTTP_422_UNPROCESSABLE_CONTENT,
                detail=f"assistant_voice must be one of: {', '.join(voice.VOICES)}",
            )
        user.assistant_voice = body.assistant_voice or None
    await session.flush()
    return _me(user, await settings.get(voice.SETTING_DEFAULT))


@router.post("/change-password", status_code=status.HTTP_204_NO_CONTENT)
async def change_password(
    body: ChangePasswordRequest,
    current_user: CurrentUser,
    auth_service: Annotated[AuthService, Depends(get_auth_service)],
) -> None:
    """Self-service password change.

    The env-managed admin is refused: ADMIN_PASSWORD re-syncs the hash at
    every boot, so an in-app change would be silently reverted — better an
    honest 403 than a password that stops working at the next restart.
    """
    from igab.config import settings as app_settings

    if current_user.email == app_settings.ADMIN_EMAIL:
        raise HTTPException(
            status_code=status.HTTP_403_FORBIDDEN,
            detail="The admin credential is managed by the ADMIN_PASSWORD"
            " environment variable — change it there and restart.",
        )
    try:
        await auth_service.change_password(current_user, body.current_password, body.new_password)
    except AuthenticationError as e:
        raise HTTPException(status_code=status.HTTP_400_BAD_REQUEST, detail=str(e)) from e
