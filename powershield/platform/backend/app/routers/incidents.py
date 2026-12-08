"""Detections and incident correlation.

Correlation rule for the vertical slice: detections sharing a `correlation_id`
(or, failing that, the same asset within a time window) are folded into one
incident. The incident's severity is the maximum contributing severity, raised
when the chain advances through more kill-chain stages — a multi-stage chain is
worse than the sum of its alerts.

`process_impact` is set when any contributing detection touched a process or
protection asset. That flag is what makes an incident operationally, not just
informationally, serious.
"""

from __future__ import annotations

import datetime as dt
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import func, select
from sqlalchemy.ext.asyncio import AsyncSession

from ..db import get_session
from ..models import Asset, Detection, Event, Incident
from ..schemas import DetectionIn, IncidentOut

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1", tags=["detections", "incidents"])

# MITRE ATT&CK for ICS tactic order, coarse-grained.
STAGE_ORDER = [
    "reconnaissance",
    "initial_access",
    "execution",
    "persistence",
    "privilege_escalation",
    "evasion",
    "discovery",
    "lateral_movement",
    "collection",
    "command_and_control",
    "inhibit_response_function",
    "impair_process_control",
    "impact",
]
STAGE_RANK = {s: i for i, s in enumerate(STAGE_ORDER)}

# How long an asset-keyed chain stays open when there is no correlation_id.
CORRELATION_WINDOW = dt.timedelta(minutes=30)


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


def _stage_of(labels: dict) -> str:
    stage = str(labels.get("kill_chain_stage") or labels.get("tactic") or "").strip().lower()
    return stage if stage in STAGE_RANK else "unknown"


@router.post("/detections", status_code=status.HTTP_201_CREATED)
async def ingest_detection(
    payload: DetectionIn, session: AsyncSession = Depends(get_session)
) -> dict:
    now = payload.ts or _now()

    det = Detection(
        ts=now,
        rule_id=payload.rule_id,
        rule_name=payload.rule_name,
        layer=payload.layer,
        severity=payload.severity,
        confidence=payload.confidence,
        asset_id=payload.asset_id,
        description=payload.description,
        evidence=payload.evidence,
        labels=payload.labels,
        correlation_id=payload.correlation_id,
    )
    session.add(det)

    # --- find or open the incident ----------------------------------------
    incident: Incident | None = None
    if payload.correlation_id:
        incident = (
            await session.execute(
                select(Incident)
                .where(
                    Incident.correlation_id == payload.correlation_id,
                    Incident.status != "closed",
                )
                .order_by(Incident.opened_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()
    if incident is None and payload.asset_id:
        incident = (
            await session.execute(
                select(Incident)
                .where(
                    Incident.asset_id == payload.asset_id,
                    Incident.status != "closed",
                    Incident.updated_at >= now - CORRELATION_WINDOW,
                )
                .order_by(Incident.opened_at.desc())
                .limit(1)
            )
        ).scalar_one_or_none()

    stage = _stage_of(payload.labels)
    process_impact = False
    if payload.asset_id:
        asset = await session.get(Asset, payload.asset_id)
        if asset is not None and asset.safety_class in ("process", "protection"):
            process_impact = True

    if incident is None:
        incident = Incident(
            opened_at=now,
            updated_at=now,
            status="open",
            severity=payload.severity,
            title=payload.rule_name,
            summary=payload.description,
            worst_detection_severity=payload.severity,
            kill_chain_stage=stage,
            stages_seen=[stage] if stage != "unknown" else [],
            asset_id=payload.asset_id,
            correlation_id=payload.correlation_id,
            process_impact=process_impact,
        )
        session.add(incident)
        await session.flush()
        opened = True
    else:
        opened = False
        incident.updated_at = now
        # The headline must name the worst thing in the incident, not the first
        # thing. An analyst triaging the list sees only the title, so a chain
        # that starts with a lesser detection and escalates must not keep
        # advertising the lesser one. Compared against the *detection* severity
        # already banked (pre-bonus), so the multi-stage bonus below cannot
        # freeze the title by inflating the figure it is measured against.
        if payload.severity > (incident.worst_detection_severity or 0):
            incident.worst_detection_severity = payload.severity
            incident.title = payload.rule_name
            incident.summary = payload.description
        incident.severity = max(incident.severity, payload.severity)
        stages = list(incident.stages_seen or [])
        if stage != "unknown" and stage not in stages:
            stages.append(stage)
        incident.stages_seen = stages
        # Furthest stage reached wins.
        if stage != "unknown" and STAGE_RANK[stage] >= STAGE_RANK.get(
            incident.kill_chain_stage, -1
        ):
            incident.kill_chain_stage = stage
        # Multi-stage escalation: each additional distinct stage adds weight.
        if len(stages) > 1:
            incident.severity = min(100, incident.severity + 5 * (len(stages) - 1))
        incident.process_impact = incident.process_impact or process_impact

    det.incident_id = incident.id

    session.add(
        Event(
            ts=now,
            source_type="detection",
            source_id=payload.rule_id,
            category="detection",
            action="incident_opened" if opened else "incident_updated",
            outcome="success",
            severity=incident.severity,
            asset_id=payload.asset_id,
            correlation_id=payload.correlation_id,
            labels=payload.labels,
            detail={
                "incident_id": incident.id,
                "rule_id": payload.rule_id,
                "layer": payload.layer,
                "kill_chain_stage": stage,
                "process_impact": incident.process_impact,
            },
        )
    )

    await session.commit()
    return {
        "detection_id": det.id,
        "incident_id": incident.id,
        "incident_opened": opened,
        "incident_severity": incident.severity,
        "kill_chain_stage": incident.kill_chain_stage,
        "stages_seen": incident.stages_seen,
        "process_impact": incident.process_impact,
    }


@router.get("/incidents", response_model=list[IncidentOut])
async def list_incidents(
    session: AsyncSession = Depends(get_session),
    limit: int = Query(50, ge=1, le=500),
    status_filter: str | None = Query(None, alias="status"),
) -> list[IncidentOut]:
    stmt = select(Incident).order_by(Incident.opened_at.desc()).limit(limit)
    if status_filter:
        stmt = stmt.where(Incident.status == status_filter)
    rows = (await session.execute(stmt)).scalars().all()
    counts = dict(
        (
            await session.execute(
                select(Detection.incident_id, func.count())
                .where(Detection.incident_id.in_([r.id for r in rows] or [-1]))
                .group_by(Detection.incident_id)
            )
        ).all()
    )
    return [
        IncidentOut(
            id=r.id,
            opened_at=r.opened_at,
            updated_at=r.updated_at,
            closed_at=r.closed_at,
            status=r.status,
            severity=r.severity,
            title=r.title,
            summary=r.summary,
            kill_chain_stage=r.kill_chain_stage,
            stages_seen=list(r.stages_seen or []),
            asset_id=r.asset_id,
            correlation_id=r.correlation_id,
            process_impact=r.process_impact,
            detection_count=counts.get(r.id, 0),
        )
        for r in rows
    ]


@router.get("/incidents/{incident_id}")
async def get_incident(incident_id: int, session: AsyncSession = Depends(get_session)) -> dict:
    inc = await session.get(Incident, incident_id)
    if inc is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown incident")
    dets = (
        (
            await session.execute(
                select(Detection)
                .where(Detection.incident_id == incident_id)
                .order_by(Detection.ts.asc())
            )
        )
        .scalars()
        .all()
    )
    return {
        "incident": {
            "id": inc.id,
            "opened_at": inc.opened_at.isoformat(),
            "updated_at": inc.updated_at.isoformat(),
            "closed_at": inc.closed_at.isoformat() if inc.closed_at else None,
            "status": inc.status,
            "severity": inc.severity,
            "title": inc.title,
            "summary": inc.summary,
            "kill_chain_stage": inc.kill_chain_stage,
            "stages_seen": list(inc.stages_seen or []),
            "asset_id": inc.asset_id,
            "correlation_id": inc.correlation_id,
            "process_impact": inc.process_impact,
        },
        "timeline": [
            {
                "ts": d.ts.isoformat(),
                "rule_id": d.rule_id,
                "rule_name": d.rule_name,
                "layer": d.layer,
                "severity": d.severity,
                "confidence": d.confidence,
                "asset_id": d.asset_id,
                "description": d.description,
                "evidence": d.evidence,
                "labels": d.labels,
            }
            for d in dets
        ],
    }
