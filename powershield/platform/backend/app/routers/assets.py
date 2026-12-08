"""Asset inventory.

The inventory is authoritative for safety classification, so writes are an
explicit administrative action, never a side effect of event ingest.
"""

from __future__ import annotations

import datetime as dt

from fastapi import APIRouter, Depends, HTTPException, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import Asset
from ..schemas import AssetIn, AssetOut

router = APIRouter(prefix="/api/v1/assets", tags=["assets"])


@router.get("", response_model=list[AssetOut])
async def list_assets(
    session: AsyncSession = Depends(get_session),
    zone: str | None = None,
    safety_class: str | None = None,
) -> list[Asset]:
    stmt = select(Asset).order_by(Asset.zone, Asset.asset_id)
    if zone:
        stmt = stmt.where(Asset.zone == zone)
    if safety_class:
        stmt = stmt.where(Asset.safety_class == safety_class)
    return list((await session.execute(stmt)).scalars().all())


@router.get("/{asset_id}", response_model=AssetOut)
async def get_asset(asset_id: str, session: AsyncSession = Depends(get_session)) -> Asset:
    row = await session.get(Asset, asset_id)
    if row is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown asset")
    return row


@router.put("", response_model=AssetOut)
async def upsert_asset(payload: AssetIn, session: AsyncSession = Depends(get_session)) -> Asset:
    now = dt.datetime.now(dt.timezone.utc)
    row = await session.get(Asset, payload.asset_id)
    if row is None:
        row = Asset(asset_id=payload.asset_id, first_seen=now, last_seen=now)
        session.add(row)
    for field, value in payload.model_dump(exclude={"asset_id"}).items():
        setattr(row, field, value)
    row.last_seen = now
    await session.commit()
    await session.refresh(row)
    return row
