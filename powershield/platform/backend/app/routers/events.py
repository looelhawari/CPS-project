"""Event ingest and query.

Ingest is deliberately dumb: validate, timestamp, store. It does **not**
auto-create assets. Letting an event invent an inventory entry would mean any
producer — including a compromised one — could define the asset metadata that
the Safety Guard later keys off. Unknown asset ids are counted and surfaced for
review instead.
"""

from __future__ import annotations

import datetime as dt
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select, update
from sqlalchemy.ext.asyncio import AsyncSession

from ..config import settings
from ..db import get_session
from ..models import Asset, Event
from ..schemas import EventBatch, IngestResult

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["events"])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


@router.post("/events", response_model=IngestResult, status_code=status.HTTP_202_ACCEPTED)
async def ingest(batch: EventBatch, session: AsyncSession = Depends(get_session)) -> IngestResult:
    if not batch.events:
        return IngestResult(accepted=0)
    if len(batch.events) > settings.max_events_per_batch:
        raise HTTPException(
            status.HTTP_413_REQUEST_ENTITY_TOO_LARGE,
            detail=f"batch exceeds max_events_per_batch={settings.max_events_per_batch}",
        )

    now = _now()
    rows: list[Event] = []
    seen_assets: set[str] = set()

    for e in batch.events:
        row = Event(
            ts=e.ts or now,
            ingested_at=now,
            source_type=e.source_type,
            source_id=e.source_id,
            category=e.category,
            action=e.action,
            outcome=e.outcome,
            severity=e.severity,
            zone=e.zone,
            asset_id=e.asset_id,
            actor=e.actor.model_dump(exclude_none=True),
            target=e.target.model_dump(exclude_none=True),
            process_context=e.process_context,
            labels=e.labels,
            correlation_id=e.correlation_id,
            detail=e.detail,
            raw=e.raw,
        )
        rows.append(row)
        if e.asset_id:
            seen_assets.add(e.asset_id)

    session.add_all(rows)

    # Refresh last_seen for assets that already exist. No upsert: see module docstring.
    if seen_assets:
        await session.execute(
            update(Asset).where(Asset.asset_id.in_(seen_assets)).values(last_seen=now)
        )

    await session.commit()
    return IngestResult(accepted=len(rows), event_uids=[str(r.event_uid) for r in rows])


@router.get("/events")
async def list_events(
    session: AsyncSession = Depends(get_session),
    limit: int = Query(100, ge=1, le=1000),
    category: str | None = None,
    asset_id: str | None = None,
    source_type: str | None = None,
    min_severity: int = Query(0, ge=0, le=100),
    since_minutes: int | None = Query(None, ge=1, le=60 * 24 * 30),
    after_id: int | None = Query(
        None,
        ge=0,
        description=(
            "Cursor for streaming consumers: return only events with a higher "
            "insertion id, oldest first. Ordering by insertion id rather than by "
            "`ts` matters — producers' clocks and buffering can deliver events "
            "out of timestamp order, and a ts-based cursor would silently skip "
            "them."
        ),
    ),
) -> dict:
    if after_id is not None:
        stmt = select(Event).where(Event.id > after_id).order_by(Event.id.asc()).limit(limit)
    else:
        stmt = select(Event).order_by(Event.ts.desc()).limit(limit)
    if category:
        stmt = stmt.where(Event.category == category)
    if asset_id:
        stmt = stmt.where(Event.asset_id == asset_id)
    if source_type:
        stmt = stmt.where(Event.source_type == source_type)
    if min_severity:
        stmt = stmt.where(Event.severity >= min_severity)
    if since_minutes:
        cutoff = _now() - dt.timedelta(minutes=since_minutes)
        stmt = stmt.where(Event.ts >= cutoff)

    rows = (await session.execute(stmt)).scalars().all()
    return {
        "count": len(rows),
        "cursor": max((r.id for r in rows), default=after_id or 0),
        "events": [
            {
                "id": r.id,
                "event_uid": str(r.event_uid),
                "ts": r.ts.isoformat(),
                "source_type": r.source_type,
                "source_id": r.source_id,
                "category": r.category,
                "action": r.action,
                "outcome": r.outcome,
                "severity": r.severity,
                "zone": r.zone,
                "asset_id": r.asset_id,
                "actor": r.actor,
                "target": r.target,
                "process_context": r.process_context,
                "labels": r.labels,
                "correlation_id": r.correlation_id,
                "detail": r.detail,
            }
            for r in rows
        ],
    }


@router.get("/events/unknown-assets")
async def unknown_assets(session: AsyncSession = Depends(get_session)) -> dict:
    """Asset ids seen in events but absent from the inventory.

    This is both an inventory-completeness signal and a weak rogue-device signal;
    it is surfaced, never acted on automatically.
    """
    known = set((await session.execute(select(Asset.asset_id))).scalars().all())
    seen = set(
        (
            await session.execute(select(Event.asset_id).where(Event.asset_id.isnot(None)).distinct())
        )
        .scalars()
        .all()
    )
    missing = sorted(seen - known)
    return {"count": len(missing), "asset_ids": missing}
