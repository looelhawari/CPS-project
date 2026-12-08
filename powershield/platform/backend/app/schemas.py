"""Pydantic contracts. The event envelope here is the platform's wire format —
every producer (firewall shipper, electrical sim, protection, protocol monitor,
detection engines) emits this shape.
"""

from __future__ import annotations

import datetime as dt
from typing import Any, Literal

from pydantic import BaseModel, ConfigDict, Field, field_validator

Category = Literal["network", "identity", "process", "protocol", "host", "detection", "response"]
Outcome = Literal["success", "failure", "denied", "unknown"]
Layer = Literal["atomic", "baseline", "process_aware", "ml"]


class Actor(BaseModel):
    model_config = ConfigDict(extra="allow")
    subject: str | None = None
    auth_method: str | None = None
    session_id: str | None = None
    src_ip: str | None = None


class Target(BaseModel):
    model_config = ConfigDict(extra="allow")
    asset_id: str | None = None
    ip: str | None = None
    port: int | None = None
    protocol: str | None = None
    # IEC 61850 addressing, when the event is a 61850 event.
    logical_device: str | None = None
    logical_node: str | None = None
    data_object: str | None = None


class EventIn(BaseModel):
    """One normalized event."""

    model_config = ConfigDict(extra="forbid")

    ts: dt.datetime | None = None
    source_type: str = Field(max_length=48)
    source_id: str = Field(max_length=128)
    category: Category
    action: str = Field(max_length=128)
    outcome: Outcome = "success"
    severity: int = Field(default=10, ge=0, le=100)
    zone: str | None = Field(default=None, max_length=8)
    asset_id: str | None = Field(default=None, max_length=128)
    actor: Actor = Field(default_factory=Actor)
    target: Target = Field(default_factory=Target)
    process_context: dict[str, Any] = Field(default_factory=dict)
    labels: dict[str, Any] = Field(default_factory=dict)
    correlation_id: str | None = Field(default=None, max_length=64)
    detail: dict[str, Any] = Field(default_factory=dict)
    raw: dict[str, Any] = Field(default_factory=dict)

    @field_validator("ts")
    @classmethod
    def _tz_aware(cls, v: dt.datetime | None) -> dt.datetime | None:
        if v is not None and v.tzinfo is None:
            return v.replace(tzinfo=dt.timezone.utc)
        return v


class EventBatch(BaseModel):
    model_config = ConfigDict(extra="forbid")
    events: list[EventIn]


class IngestResult(BaseModel):
    accepted: int
    rejected: int = 0
    event_uids: list[str] = Field(default_factory=list)


# ---------------------------------------------------------------------------
# Assets
# ---------------------------------------------------------------------------
class AssetIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    asset_id: str = Field(max_length=128)
    name: str = Field(max_length=255)
    kind: str = Field(max_length=64)
    zone: str = Field(max_length=8)
    safety_class: Literal["process", "protection", "automation", "it", "security"] = "it"
    criticality: int = Field(default=50, ge=0, le=100)
    ip: str | None = None
    mac: str | None = None
    protocols: list[str] = Field(default_factory=list)
    role: str | None = None
    attributes: dict[str, Any] = Field(default_factory=dict)


class AssetOut(AssetIn):
    first_seen: dt.datetime
    last_seen: dt.datetime


# ---------------------------------------------------------------------------
# Detections / incidents
# ---------------------------------------------------------------------------
class DetectionIn(BaseModel):
    model_config = ConfigDict(extra="forbid")
    ts: dt.datetime | None = None
    rule_id: str = Field(max_length=128)
    rule_name: str = Field(max_length=255)
    layer: Layer
    severity: int = Field(default=50, ge=0, le=100)
    confidence: int = Field(default=50, ge=0, le=100)
    asset_id: str | None = None
    description: str = ""
    evidence: dict[str, Any] = Field(default_factory=dict)
    labels: dict[str, Any] = Field(default_factory=dict)
    correlation_id: str | None = None


class IncidentOut(BaseModel):
    id: int
    opened_at: dt.datetime
    updated_at: dt.datetime
    closed_at: dt.datetime | None
    status: str
    severity: int
    title: str
    summary: str
    kill_chain_stage: str
    stages_seen: list[Any]
    asset_id: str | None
    correlation_id: str | None
    process_impact: bool
    detection_count: int = 0


# ---------------------------------------------------------------------------
# Response actions
# ---------------------------------------------------------------------------
class ActionRequest(BaseModel):
    """A *request*. Nothing is executed until the Safety Guard has ruled on it."""

    model_config = ConfigDict(extra="forbid")
    action_type: str = Field(max_length=96)
    target: dict[str, Any] = Field(default_factory=dict)
    incident_id: int | None = None
    playbook: str | None = None
    requested_by: str = "soar"
    justification: str = ""


class SafetyVerdict(BaseModel):
    verdict: Literal["allow", "require_approval", "deny"]
    tier: int
    reasons: list[str]
    policy_version: str
    action_type: str
    decision_id: int | None = None


class ActionOut(BaseModel):
    id: int
    ts: dt.datetime
    action_type: str
    target: dict[str, Any]
    tier: int
    status: str
    playbook: str | None
    incident_id: int | None
    requested_by: str
    safety: SafetyVerdict | None = None
    result: dict[str, Any] = Field(default_factory=dict)
    rollback: dict[str, Any] = Field(default_factory=dict)


class ApprovalRequest(BaseModel):
    model_config = ConfigDict(extra="forbid")
    decision: Literal["approve", "reject"]
    approver: str = Field(max_length=128)
    justification: str = ""
