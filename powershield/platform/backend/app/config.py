"""Configuration. Everything comes from the environment — no secrets in source."""

from __future__ import annotations

from pathlib import Path

from pydantic_settings import BaseSettings, SettingsConfigDict


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_prefix="PS_", extra="ignore")

    # --- identity -----------------------------------------------------------
    service_name: str = "ps-backend"
    environment: str = "lab"

    # --- database -----------------------------------------------------------
    # Supplied by the orchestrator; the password must come from a secret, never
    # from a literal in this file or in compose.
    db_host: str = "ps-postgres"
    db_port: int = 5432
    db_name: str = "powershield"
    db_user: str = "powershield"
    db_password: str = ""
    # Preferred over PS_DB_PASSWORD: points at a Docker secret / mounted file so
    # the credential never appears in an environment variable or in compose.
    db_password_file: str = ""
    db_pool_size: int = 5
    db_max_overflow: int = 5

    # --- behaviour ----------------------------------------------------------
    # Hard cap on one ingest batch, so a misbehaving or hostile producer cannot
    # push an unbounded payload into the correlation path.
    max_events_per_batch: int = 500
    # Deployment profile, recorded on every safety decision for traceability.
    profile: str = "core"

    @property
    def resolved_db_password(self) -> str:
        """File-based secret wins over the environment variable."""
        if self.db_password_file:
            try:
                return Path(self.db_password_file).read_text(encoding="utf-8").strip()
            except OSError:
                # Do not fall back silently to a weaker source: a missing secret
                # should fail loudly at connect time, not connect as nobody.
                raise RuntimeError(
                    f"PS_DB_PASSWORD_FILE is set to {self.db_password_file!r} but it "
                    "could not be read"
                ) from None
        return self.db_password

    @property
    def db_url(self) -> str:
        pw = self.resolved_db_password
        # quote_plus would be needed for exotic characters; the lab generator
        # produces URL-safe passwords, and this is asserted at startup.
        cred = f":{pw}" if pw else ""
        return (
            f"postgresql+asyncpg://{self.db_user}{cred}"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )

    @property
    def db_url_redacted(self) -> str:
        return (
            f"postgresql+asyncpg://{self.db_user}:***"
            f"@{self.db_host}:{self.db_port}/{self.db_name}"
        )


settings = Settings()
