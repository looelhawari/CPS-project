"""PowerShield OT platform backend — application entry point.

Zone F. This service receives events, correlates them into incidents, and gates
response actions through the Safety Guard. It has no route into the OT zones and
no ability to command the electrical simulation; see `safety.py`.
"""

from __future__ import annotations

import logging
from contextlib import asynccontextmanager

from fastapi import FastAPI

from . import __version__
from .config import settings
from .db import engine, init_models
from .routers import actions, assets, events, health, incidents

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s %(levelname)s %(name)s %(message)s",
)
log = logging.getLogger("powershield")


@asynccontextmanager
async def lifespan(app: FastAPI):
    log.info(
        "starting %s v%s (profile=%s) db=%s",
        settings.service_name,
        __version__,
        settings.profile,
        settings.db_url_redacted,
    )
    await init_models()
    yield
    await engine.dispose()
    log.info("stopped")


app = FastAPI(
    title="PowerShield OT — Platform API",
    version=__version__,
    description=(
        "Security monitoring and response plane for an IEC 61850-based substation "
        "simulation. Observes and protects; never operates the electrical process."
    ),
    lifespan=lifespan,
    docs_url="/docs",
    openapi_url="/openapi.json",
)

app.include_router(health.router)
app.include_router(events.router)
app.include_router(assets.router)
app.include_router(incidents.router)
app.include_router(actions.router)


@app.get("/")
async def root() -> dict:
    return {
        "service": settings.service_name,
        "version": __version__,
        "docs": "/docs",
        "principle": (
            "PowerShield observes and protects. It never operates the electrical "
            "process: response acts only on the cyber/identity plane."
        ),
    }
