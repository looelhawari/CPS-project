"""Async database engine and session management."""

from __future__ import annotations

import logging
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager

from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession, async_sessionmaker, create_async_engine

from .config import settings

log = logging.getLogger(__name__)

engine = create_async_engine(
    settings.db_url,
    pool_size=settings.db_pool_size,
    max_overflow=settings.db_max_overflow,
    pool_pre_ping=True,
    echo=False,
)

SessionLocal = async_sessionmaker(engine, expire_on_commit=False, class_=AsyncSession)


async def get_session() -> AsyncIterator[AsyncSession]:
    """FastAPI dependency: one session per request, rolled back on error."""
    async with SessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


@asynccontextmanager
async def session_scope() -> AsyncIterator[AsyncSession]:
    """For background tasks that are not inside a request."""
    async with SessionLocal() as session:
        try:
            yield session
        except Exception:
            await session.rollback()
            raise


# Additive, idempotent column backfills.
#
# `create_all` creates missing TABLES; it never alters an existing one. When a
# column is added to a model, a lab database that already holds evidence would
# silently keep the old shape and fail at query time. This list closes that gap
# for additive changes only.
#
# It is NOT a migration system: it cannot drop, rename or retype a column, and
# it records no version. A real deployment needs Alembic. That is a recorded
# limitation, not a hidden one -- see docs/powershield/PHASE3_4_SLICE.md.
ADDITIVE_COLUMNS: tuple[str, ...] = (
    "ALTER TABLE incidents ADD COLUMN IF NOT EXISTS "
    "worst_detection_severity INTEGER NOT NULL DEFAULT 0",
    # Seed the new column for incidents that predate it, from the detections
    # already on record, so an old incident's title is not immediately
    # overwritten by the next detection of any severity. Touches only rows
    # still at the 0 default, so re-running it is a no-op.
    "UPDATE incidents i SET worst_detection_severity = COALESCE("
    "(SELECT MAX(d.severity) FROM detections d WHERE d.incident_id = i.id), "
    "i.severity) WHERE i.worst_detection_severity = 0",
)


async def init_models() -> None:
    """Create tables if absent, then apply additive column backfills.

    Adequate for a single-node research lab. A real deployment would use Alembic;
    that is deliberately deferred and recorded as a limitation, not hidden.
    """
    from .models import Base

    async with engine.begin() as conn:
        await conn.run_sync(Base.metadata.create_all)
        for ddl in ADDITIVE_COLUMNS:
            await conn.execute(text(ddl))
    log.info("schema ensured at %s (%d additive column checks)",
             settings.db_url_redacted, len(ADDITIVE_COLUMNS))
