"""Application settings, loaded from environment / .env."""
from __future__ import annotations

from functools import lru_cache

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", extra="ignore")

    # Runtime
    env: str = "dev"  # dev | prod
    public_base_url: str = "http://localhost:8000"

    # Persistence
    database_url: str = "sqlite:///./cadence.db"

    # Web session / auth
    session_secret: str = "dev-insecure-session-secret-change-me"
    allowed_emails: str = ""  # comma-separated allowlist
    google_client_id: str = ""
    google_client_secret: str = ""
    # When true, /api/auth/dev-login issues a session without Google (dev/tests only).
    dev_auth_bypass: bool = True

    # Multi-user / Sign in with Apple
    # Email of the migrated single-user owner (Michael). An Apple sign-in whose
    # token email matches claims the owner record and its history.
    owner_email: str = ""
    # Audience of Apple identity tokens: the iOS app's bundle id.
    apple_bundle_id: str = "com.ascii27.cadence"
    apple_jwks_url: str = "https://appleid.apple.com/auth/keys"
    api_token_ttl_days: int = 180
    # Sign-in attempts allowed per IP per minute on /api/auth/apple.
    apple_auth_rate_per_minute: int = 20

    # Eva inbound. No default: unset closes every Eva route (503).
    eva_app_key: str = ""

    # Food log (ASC-62)
    # Photo + label estimates (Anthropic vision). Unset key → estimate returns 503.
    anthropic_api_key: str = ""
    anthropic_model: str = "claude-sonnet-5-5"
    # Estimate calls allowed per user per day (each one costs money).
    food_estimate_daily_limit: int = 30
    # Saved-meal photos, one folder per user. Keep it OUTSIDE ~/cadence on the
    # VM: deploy.sh rsyncs that folder with --delete.
    food_photo_dir: str = "./meal_photos"

    # Eva wallboard meal plan (ASC-89). Cadence reads GET {board_url}/api/cadence/plan
    # with the board's read-only CADENCE_TOKEN. Unset token → the food log shows no plan.
    board_url: str = "https://eva-board.exe.xyz"
    board_cadence_token: str = ""

    @property
    def allowed_email_set(self) -> set[str]:
        return {e.strip().lower() for e in self.allowed_emails.split(",") if e.strip()}


@lru_cache
def get_settings() -> Settings:
    return Settings()
