"""Liveness and readiness.

`/healthz` answers without touching the database, so the container is reported
live even while Postgres is still starting. `/readyz` actually checks the
database, because that is what "ready to accept events" means.
"""

from __future__ import annotations

from fastapi import APIRouter, Depends, Response, status
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncSession

from .. import __version__
from ..config import settings
from ..db import get_session
from ..safety import POLICY_VERSION

router = APIRouter(tags=["health"])


@router.get("/healthz")
async def healthz() -> dict:
    return {
        "status": "ok",
        "service": settings.service_name,
        "version": __version__,
        "profile": settings.profile,
        "safety_policy_version": POLICY_VERSION,
    }


@router.get("/readyz")
async def readyz(response: Response, session: AsyncSession = Depends(get_session)) -> dict:
    try:
        await session.execute(text("SELECT 1"))
    except Exception as exc:
        response.status_code = status.HTTP_503_SERVICE_UNAVAILABLE
        return {"status": "degraded", "database": "unreachable", "error": repr(exc)}
    return {"status": "ok", "database": "ok"}
