"""Response-action executors.

Every executor is reached through one dispatch function, and that dispatch
function cannot be called without a positive Safety Guard clearance (see
`routers/actions.py`). There is intentionally no second code path.

Phase-3 honesty: only the platform-internal executors do real work. The ones
that need to reach the gateway, CA or firewalls are registered but return
`not_implemented`, and the action is recorded as **failed**, not as executed.
A playbook that "ran" with nothing behind it would be a fabricated result.
"""

from __future__ import annotations

import datetime as dt
import logging
from collections.abc import Awaitable, Callable
from typing import Any

from sqlalchemy.ext.asyncio import AsyncSession

from .models import Asset, Event

log = logging.getLogger(__name__)

Executor = Callable[[dict[str, Any], AsyncSession], Awaitable[dict[str, Any]]]


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


# ---------------------------------------------------------------------------
# Implemented: platform-internal, no external dependency.
# ---------------------------------------------------------------------------
async def _tag_asset(target: dict[str, Any], session: AsyncSession) -> dict[str, Any]:
    asset_id = target.get("asset_id")
    tag = target.get("tag")
    if not asset_id or not tag:
        return {"ok": False, "error": "tag_asset requires target.asset_id and target.tag"}
    row = await session.get(Asset, asset_id)
    if row is None:
        return {"ok": False, "error": f"unknown asset {asset_id}"}
    attrs = dict(row.attributes or {})
    tags = list(attrs.get("tags", []))
    if tag not in tags:
        tags.append(tag)
    attrs["tags"] = tags
    row.attributes = attrs
    return {"ok": True, "asset_id": asset_id, "tags": tags, "rollback": {"remove_tag": tag}}


async def _notify_operator(target: dict[str, Any], session: AsyncSession) -> dict[str, Any]:
    message = str(target.get("message") or "").strip()
    if not message:
        return {"ok": False, "error": "notify_operator requires target.message"}
    session.add(
        Event(
            ts=_now(),
            source_type="soar",
            source_id="ps-backend",
            category="response",
            action="operator_notification",
            outcome="success",
            severity=int(target.get("severity") or 30),
            asset_id=target.get("asset_id"),
            detail={"message": message},
        )
    )
    return {"ok": True, "delivered_to": "event_stream", "message": message}


async def _snapshot_evidence(target: dict[str, Any], session: AsyncSession) -> dict[str, Any]:
    """Freeze the event ids that constitute the evidence for an incident.

    Evidence here means "a durable, immutable reference to what we saw", not a
    pcap — capture_pcap is a separate, not-yet-implemented executor.
    """
    from sqlalchemy import select

    asset_id = target.get("asset_id")
    minutes = int(target.get("window_minutes") or 15)
    cutoff = _now() - dt.timedelta(minutes=minutes)
    stmt = select(Event.event_uid).where(Event.ts >= cutoff).order_by(Event.ts.desc()).limit(500)
    if asset_id:
        stmt = stmt.where(Event.asset_id == asset_id)
    uids = [str(u) for u in (await session.execute(stmt)).scalars().all()]
    return {
        "ok": True,
        "window_minutes": minutes,
        "asset_id": asset_id,
        "event_count": len(uids),
        "event_uids": uids,
    }


# ---------------------------------------------------------------------------
# Registered but not yet wired. Returns a failure, not a fake success.
# ---------------------------------------------------------------------------
def _pending(name: str, needs: str) -> Executor:
    async def _exec(target: dict[str, Any], session: AsyncSession) -> dict[str, Any]:
        log.warning("executor %s is not implemented yet (needs %s)", name, needs)
        return {
            "ok": False,
            "error": "not_implemented",
            "executor": name,
            "blocked_on": needs,
        }

    return _exec


EXECUTORS: dict[str, Executor] = {
    # real
    "tag_asset": _tag_asset,
    "notify_operator": _notify_operator,
    "snapshot_evidence": _snapshot_evidence,
    # pending integration
    "revoke_certificate": _pending("revoke_certificate", "SSH CA revocation API (phase 5)"),
    "terminate_session": _pending("terminate_session", "jump host session control (phase 5)"),
    "revoke_jit_grant": _pending("revoke_jit_grant", "JIT grant store + reaper hook (phase 5)"),
    "disable_mfa_enrollment": _pending("disable_mfa_enrollment", "TOTP enrollment store (phase 5)"),
    "increase_logging": _pending("increase_logging", "per-asset log level control (phase 6)"),
    "capture_pcap": _pending("capture_pcap", "protocol monitor capture API (phase 6)"),
    "block_source_ip": _pending("block_source_ip", "scoped firewall control API (phase 5)"),
    "disable_account": _pending("disable_account", "gateway account store (phase 5)"),
    "quarantine_host": _pending("quarantine_host", "scoped firewall control API (phase 5)"),
    "block_subnet": _pending("block_subnet", "scoped firewall control API (phase 5)"),
    "force_reauthentication": _pending("force_reauthentication", "gateway session control (phase 5)"),
    "isolate_bay_controller": _pending("isolate_bay_controller", "station-bus firewall (phase 5)"),
    "block_station_bus_flow": _pending("block_station_bus_flow", "station-bus firewall (phase 5)"),
    "disable_ied_mms_port": _pending("disable_ied_mms_port", "IED management API (phase 4)"),
    "isolate_zone": _pending("isolate_zone", "scoped firewall control API (phase 5)"),
}


def is_implemented(action_type: str) -> bool:
    fn = EXECUTORS.get(action_type)
    return fn is not None and getattr(fn, "__name__", "") != "_exec"
