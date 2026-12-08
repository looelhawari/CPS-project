"""SQLAlchemy ORM model — the platform's single source of truth.

Design notes
------------
* `events` is the normalized event store. ELK remains the bulk event *lake*;
  this table holds the events the correlation engine needs to reason over, which
  is a much smaller set. We do not duplicate all of ELK here.
* `process_context` on an event is what makes process-aware detection possible:
  it records what the electrical twin was doing at the moment of a cyber event.
* `safety_decisions` is append-only evidence. Every response action has exactly
  one safety decision, created *before* execution is possible.
"""

from __future__ import annotations

import datetime as dt
import uuid

from sqlalchemy import (
    BigInteger,
    Boolean,
    DateTime,
    ForeignKey,
    Index,
    Integer,
    String,
    Text,
    UniqueConstraint,
)
from sqlalchemy.dialects.postgresql import JSONB, UUID
from sqlalchemy.orm import DeclarativeBase, Mapped, mapped_column, relationship


class Base(DeclarativeBase):
    pass


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


TS = DateTime(timezone=True)


# ---------------------------------------------------------------------------
# Asset inventory
# ---------------------------------------------------------------------------
class Asset(Base):
    """Anything the platform can reason about: IED, breaker, host, firewall, service.

    `safety_class` is the field the Safety Guard keys off. It is intentionally
    separate from `zone` so that a mis-zoned asset cannot silently become
    safety-irrelevant.
    """

    __tablename__ = "assets"

    asset_id: Mapped[str] = mapped_column(String(128), primary_key=True)
    name: Mapped[str] = mapped_column(String(255))
    kind: Mapped[str] = mapped_column(String(64))  # ied|breaker|relay|host|firewall|gateway|service
    zone: Mapped[str] = mapped_column(String(8))  # A..G (see architecture C.1)
    # process|protection|automation|it|security — drives safety classification
    safety_class: Mapped[str] = mapped_column(String(32), default="it")
    criticality: Mapped[int] = mapped_column(Integer, default=50)  # 0..100
    ip: Mapped[str | None] = mapped_column(String(64), nullable=True)
    mac: Mapped[str | None] = mapped_column(String(32), nullable=True)
    protocols: Mapped[list] = mapped_column(JSONB, default=list)
    role: Mapped[str | None] = mapped_column(String(128), nullable=True)
    attributes: Mapped[dict] = mapped_column(JSONB, default=dict)
    first_seen: Mapped[dt.datetime] = mapped_column(TS, default=_now)
    last_seen: Mapped[dt.datetime] = mapped_column(TS, default=_now)

    __table_args__ = (Index("ix_assets_zone_class", "zone", "safety_class"),)


# ---------------------------------------------------------------------------
# Normalized events
# ---------------------------------------------------------------------------
class Event(Base):
    __tablename__ = "events"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    event_uid: Mapped[uuid.UUID] = mapped_column(
        UUID(as_uuid=True), default=uuid.uuid4, unique=True
    )
    ts: Mapped[dt.datetime] = mapped_column(TS, index=True)
    ingested_at: Mapped[dt.datetime] = mapped_column(TS, default=_now)

    # Where it came from.
    source_type: Mapped[str] = mapped_column(String(48), index=True)
    source_id: Mapped[str] = mapped_column(String(128))

    # What it is. category: network|identity|process|protocol|host|detection|response
    category: Mapped[str] = mapped_column(String(32), index=True)
    action: Mapped[str] = mapped_column(String(128), index=True)
    outcome: Mapped[str] = mapped_column(String(32), default="success")  # success|failure|denied
    severity: Mapped[int] = mapped_column(Integer, default=10)  # 0..100

    # Who / what it touched.
    zone: Mapped[str | None] = mapped_column(String(8), nullable=True)
    asset_id: Mapped[str | None] = mapped_column(String(128), index=True, nullable=True)
    actor: Mapped[dict] = mapped_column(JSONB, default=dict)   # subject, auth_method, session_id
    target: Mapped[dict] = mapped_column(JSONB, default=dict)  # asset, ip, port, protocol, ln, do

    # The process-aware hook: twin state at event time.
    process_context: Mapped[dict] = mapped_column(JSONB, default=dict)

    labels: Mapped[dict] = mapped_column(JSONB, default=dict)  # mitre_ics[], iec62443[], tags[]
    correlation_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    detail: Mapped[dict] = mapped_column(JSONB, default=dict)
    raw: Mapped[dict] = mapped_column(JSONB, default=dict)

    __table_args__ = (
        Index("ix_events_ts_category", "ts", "category"),
        Index("ix_events_asset_ts", "asset_id", "ts"),
    )


# ---------------------------------------------------------------------------
# Detections
# ---------------------------------------------------------------------------
class Detection(Base):
    """One detector firing. Not an incident — incidents aggregate detections."""

    __tablename__ = "detections"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(TS, index=True, default=_now)
    rule_id: Mapped[str] = mapped_column(String(128), index=True)
    rule_name: Mapped[str] = mapped_column(String(255))
    # atomic|baseline|process_aware|ml — the four detection layers (architecture C.3)
    layer: Mapped[str] = mapped_column(String(32), index=True)
    severity: Mapped[int] = mapped_column(Integer, default=50)
    confidence: Mapped[int] = mapped_column(Integer, default=50)  # 0..100
    asset_id: Mapped[str | None] = mapped_column(String(128), index=True, nullable=True)
    description: Mapped[str] = mapped_column(Text, default="")
    evidence: Mapped[dict] = mapped_column(JSONB, default=dict)  # event_uids + computed values
    labels: Mapped[dict] = mapped_column(JSONB, default=dict)
    correlation_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    incident_id: Mapped[int | None] = mapped_column(
        ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True, index=True
    )

    incident: Mapped["Incident | None"] = relationship(back_populates="detections")


# ---------------------------------------------------------------------------
# Incidents
# ---------------------------------------------------------------------------
class Incident(Base):
    __tablename__ = "incidents"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    opened_at: Mapped[dt.datetime] = mapped_column(TS, default=_now, index=True)
    updated_at: Mapped[dt.datetime] = mapped_column(TS, default=_now)
    closed_at: Mapped[dt.datetime | None] = mapped_column(TS, nullable=True)
    status: Mapped[str] = mapped_column(String(32), default="open", index=True)
    severity: Mapped[int] = mapped_column(Integer, default=50)
    title: Mapped[str] = mapped_column(String(255))
    summary: Mapped[str] = mapped_column(Text, default="")
    # Severity of the single worst *detection* in this incident, before the
    # multi-stage bonus is applied to `severity`. Kept separately so the title
    # tracks the worst contributing rule: comparing against `severity` would
    # let the bonus outrank every later detection and freeze the headline.
    worst_detection_severity: Mapped[int] = mapped_column(Integer, default=0)
    # MITRE ATT&CK for ICS style progression, e.g. initial_access -> ... -> impact
    kill_chain_stage: Mapped[str] = mapped_column(String(64), default="unknown")
    stages_seen: Mapped[list] = mapped_column(JSONB, default=list)
    asset_id: Mapped[str | None] = mapped_column(String(128), index=True, nullable=True)
    correlation_id: Mapped[str | None] = mapped_column(String(64), index=True, nullable=True)
    # True when any contributing detection touched a process/protection asset.
    process_impact: Mapped[bool] = mapped_column(Boolean, default=False)

    detections: Mapped[list[Detection]] = relationship(back_populates="incident")
    actions: Mapped[list["ResponseAction"]] = relationship(back_populates="incident")


# ---------------------------------------------------------------------------
# Safety Guard decisions (append-only evidence)
# ---------------------------------------------------------------------------
class SafetyDecision(Base):
    __tablename__ = "safety_decisions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(TS, default=_now, index=True)
    action_type: Mapped[str] = mapped_column(String(96), index=True)
    target: Mapped[dict] = mapped_column(JSONB, default=dict)
    # allow | require_approval | deny
    verdict: Mapped[str] = mapped_column(String(32), index=True)
    tier: Mapped[int] = mapped_column(Integer)  # 1|2|3, or 0 for forbidden
    reasons: Mapped[list] = mapped_column(JSONB, default=list)
    policy_version: Mapped[str] = mapped_column(String(32))
    profile: Mapped[str] = mapped_column(String(32), default="core")
    requested_by: Mapped[str] = mapped_column(String(128), default="soar")


# ---------------------------------------------------------------------------
# Response actions (SOAR)
# ---------------------------------------------------------------------------
class ResponseAction(Base):
    __tablename__ = "response_actions"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(TS, default=_now, index=True)
    incident_id: Mapped[int | None] = mapped_column(
        ForeignKey("incidents.id", ondelete="SET NULL"), nullable=True, index=True
    )
    action_type: Mapped[str] = mapped_column(String(96), index=True)
    target: Mapped[dict] = mapped_column(JSONB, default=dict)
    tier: Mapped[int] = mapped_column(Integer)
    playbook: Mapped[str | None] = mapped_column(String(128), nullable=True)
    requested_by: Mapped[str] = mapped_column(String(128), default="soar")
    # proposed|awaiting_approval|approved|denied|executed|failed|rolled_back
    status: Mapped[str] = mapped_column(String(32), default="proposed", index=True)
    safety_decision_id: Mapped[int | None] = mapped_column(
        ForeignKey("safety_decisions.id"), nullable=True
    )
    executed_at: Mapped[dt.datetime | None] = mapped_column(TS, nullable=True)
    result: Mapped[dict] = mapped_column(JSONB, default=dict)
    # How to undo it — recorded so Tier 1/2 actions are demonstrably reversible.
    rollback: Mapped[dict] = mapped_column(JSONB, default=dict)

    incident: Mapped[Incident | None] = relationship(back_populates="actions")


class Approval(Base):
    __tablename__ = "approvals"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    ts: Mapped[dt.datetime] = mapped_column(TS, default=_now)
    action_id: Mapped[int] = mapped_column(
        ForeignKey("response_actions.id", ondelete="CASCADE"), index=True
    )
    decision: Mapped[str] = mapped_column(String(16))  # approve|reject
    approver: Mapped[str] = mapped_column(String(128))
    justification: Mapped[str] = mapped_column(Text, default="")


# ---------------------------------------------------------------------------
# Behavioral baselines (deterministic layer)
# ---------------------------------------------------------------------------
class Baseline(Base):
    __tablename__ = "baselines"

    id: Mapped[int] = mapped_column(BigInteger, primary_key=True, autoincrement=True)
    asset_id: Mapped[str] = mapped_column(String(128), index=True)
    # comm_partners | message_rate | access_window | control_ops | protocol_mix
    dimension: Mapped[str] = mapped_column(String(64))
    stats: Mapped[dict] = mapped_column(JSONB, default=dict)
    samples: Mapped[int] = mapped_column(Integer, default=0)
    learning: Mapped[bool] = mapped_column(Boolean, default=True)
    updated_at: Mapped[dt.datetime] = mapped_column(TS, default=_now)

    __table_args__ = (UniqueConstraint("asset_id", "dimension", name="uq_baseline_asset_dim"),)
