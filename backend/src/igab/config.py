from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict

#: The development SECRET_KEY: a placeholder the boot guard refuses
#: (`main._validate_security_config`), at least 32 bytes so PyJWT signs
#: with it in development and tests without an InsecureKeyLengthWarning on
#: every token.
DEV_SECRET_KEY = "dev-secret-change-in-production-not-a-real-key"


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # Logging. Without a configured root logger the app's own logger.info
    # calls go nowhere: uvicorn configures its own loggers and leaves the
    # root at WARNING, which is why `docker logs` showed nothing at all
    # while a bank account quietly imported nothing for nine days.
    LOG_LEVEL: str = "INFO"
    #: Log each request's statement count and database time
    #: (`igab.db.query_stats`). Off by default: it is a diagnostic, and a
    #: line per request is noise on a server nobody is profiling.
    LOG_QUERY_STATS: bool = False

    # Database
    DATABASE_URL: str = "postgresql+asyncpg://igab:changeme@localhost:5432/igab"
    DB_POOL_SIZE: int = 5
    DB_MAX_OVERFLOW: int = 10

    # Security
    SECRET_KEY: str = DEV_SECRET_KEY
    JWT_ALGORITHM: str = "HS256"
    ACCESS_TOKEN_EXPIRE_MINUTES: int = 30
    # Non-rotating refresh token: expiry is a hard logout. 90 days keeps the
    # installed PWA signed in; rotate SECRET_KEY to revoke all sessions.
    REFRESH_TOKEN_EXPIRE_DAYS: int = 90

    # Admin bootstrap
    ADMIN_EMAIL: str = "admin@example.com"
    ADMIN_PASSWORD: str = "changeme"

    # CORS
    CORS_ORIGINS: list[str] = ["http://localhost:5173", "http://localhost:8080"]

    # SimpleFIN
    SIMPLEFIN_ENCRYPTION_KEY: str = ""

    # Ollama AI (seeds app_settings on first boot, overridable in UI)
    OLLAMA_HOST: str = "http://localhost:11434"
    OLLAMA_MODEL: str = "llama3.2"

    # RealtyAPI (property values). The installation's key, used by any
    # budget that has not stored its own (`services/property_valuations.py`).
    REALTY_API_KEY: str = ""

    # CarAPI (car values). The installation's key, used by any budget that
    # has not stored its own (`services/vehicle_valuations.py`).
    CAR_API_KEY: str = ""

    # Attachments storage
    ATTACHMENTS_DIR: str = "/data/attachments"

    # Where the API sees the backups volume (host side is BACKUP_DIR in compose)
    BACKUPS_DIR: str = "/backups"

    # SMTP (env-only, no UI override)
    SMTP_HOST: str = ""
    SMTP_PORT: int = 587
    SMTP_USER: str = ""
    SMTP_PASS: str = ""
    SMTP_TLS: bool = True
    SMTP_FROM: str = "noreply@igab.local"


@lru_cache
def get_settings() -> Settings:
    return Settings()


settings = get_settings()
