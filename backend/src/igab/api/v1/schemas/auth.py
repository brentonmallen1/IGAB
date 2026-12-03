import uuid

from pydantic import EmailStr, Field

from igab.api.v1.schemas.base import ApiModel


class LoginRequest(ApiModel):
    email: EmailStr
    password: str


class TokenResponse(ApiModel):
    access_token: str
    refresh_token: str
    token_type: str = "bearer"


class RefreshRequest(ApiModel):
    refresh_token: str


class UserResponse(ApiModel):
    id: uuid.UUID
    email: str
    display_name: str | None
    is_admin: bool
    #: How direct the assistant is with them about a purchase: the tone in
    #: force, never null — an unset one is served as the default, so the
    #: settings page has no default of its own.
    coach_tone: str
    #: Every tone there is, in order from kindest to most direct.
    coach_tones: list[str]
    #: How the assistant sounds to them: their own pick, else the
    #: household's (`ai/voice.py`). Every voice there is, in order.
    assistant_voice: str
    assistant_voices: list[str]
    #: Whether assistant_voice is their own pick or the household's.
    assistant_voice_is_own: bool


class MeUpdateRequest(ApiModel):
    """What a person may change about their own account."""

    #: What they are called, here and by the assistant. Blank clears it.
    display_name: str | None = Field(default=None, max_length=100)
    coach_tone: str | None = None
    #: A voice, or "" to go back to the household's.
    assistant_voice: str | None = None


class ChangePasswordRequest(ApiModel):
    current_password: str
    new_password: str = Field(min_length=8)


class UserCreateRequest(ApiModel):
    email: EmailStr
    password: str = Field(min_length=8)
    display_name: str | None = None
    #: Budgets the new person can use from their first sign-in. Each must be
    #: one the admin adding them owns; any other refuses the whole request.
    budget_ids: list[uuid.UUID] = Field(default_factory=list, max_length=100)


class UserUpdateRequest(ApiModel):
    display_name: str | None = None
    is_active: bool | None = None
    #: Admin password reset — sets a new password without knowing the old one.
    password: str | None = Field(default=None, min_length=8)
    #: Grant or remove administrator rights.
    is_admin: bool | None = None


class UserListItem(ApiModel):
    id: uuid.UUID
    email: str
    display_name: str | None
    is_admin: bool
    is_active: bool
    #: Matches ADMIN_EMAIL — this account's credential is env-managed, so the
    #: UI hides reset/deactivate instead of offering dead ends.
    is_env_admin: bool = False
    #: Whether the person asking may grant or remove this account's admin
    #: rights. The server refuses otherwise (see `users.admin_rights_locked`),
    #: so it is served rather than worked out again in the panel. Required: a
    #: path that forgot it would offer a button that can only fail.
    can_change_admin: bool

    model_config = {"from_attributes": True}
