"""Response actions (SOAR), gated by the Safety Guard.

Control flow, which is the whole point of this module:

    request -> resolve target in inventory -> safety.classify()
            -> persist SafetyDecision (always, allow or deny)
            -> allow            : execute now
               require_approval : park as awaiting_approval, execute only after
                                  a human approval is recorded
               deny             : never executable, full stop

`safety.require_clearance()` is called immediately before every dispatch, so an
action can only run with a decision that permits it.
"""

from __future__ import annotations

import datetime as dt
import logging

from fastapi import APIRouter, Depends, HTTPException, Query, status
from sqlalchemy import select
from sqlalchemy.ext.asyncio import AsyncSession

from .. import safety
from ..config import settings
from ..db import get_session
from ..executors import EXECUTORS
from ..models import Approval, Asset, Event, ResponseAction, SafetyDecision
from ..schemas import ActionOut, ActionRequest, ApprovalRequest, SafetyVerdict

log = logging.getLogger(__name__)
router = APIRouter(prefix="/api/v1/actions", tags=["response"])


def _now() -> dt.datetime:
    return dt.datetime.now(dt.timezone.utc)


async def _resolve_target(target: dict, session: AsyncSession) -> safety.TargetFacts:
    """Look the target up in the inventory so classification is not request-driven."""
    asset_id = target.get("asset_id")
    row: Asset | None = None
    if asset_id:
        row = await session.get(Asset, asset_id)
    if row is None and target.get("ip"):
        row = (
            await session.execute(select(Asset).where(Asset.ip == target["ip"]).limit(1))
        ).scalar_one_or_none()
    if row is None:
        return safety.TargetFacts(known=False, asset_id=asset_id)
    return safety.TargetFacts(
        known=True,
        asset_id=row.asset_id,
        zone=row.zone,
        safety_class=row.safety_class,
        protocol=(row.protocols or [None])[0] if row.protocols else None,
        ip=row.ip,
    )


async def _record_decision(
    action_type: str, target: dict, verdict: safety.Verdict, requested_by: str,
    session: AsyncSession,
) -> SafetyDecision:
    row = SafetyDecision(
        ts=_now(),
        action_type=action_type,
        target=target,
        verdict=verdict.verdict,
        tier=verdict.tier,
        reasons=verdict.reasons,
        policy_version=verdict.policy_version,
        profile=settings.profile,
        requested_by=requested_by,
    )
    session.add(row)
    await session.flush()
    # The decision itself is a security event: it belongs in the timeline.
    session.add(
        Event(
            ts=row.ts,
            source_type="safety_guard",
            source_id="ps-backend",
            category="response",
            action=f"safety_{verdict.verdict}",
            outcome="denied" if verdict.verdict == "deny" else "success",
            severity=70 if verdict.verdict == "deny" else 30,
            asset_id=target.get("asset_id"),
            detail={
                "requested_action": action_type,
                "tier": verdict.tier,
                "reasons": verdict.reasons,
                "policy_version": verdict.policy_version,
            },
        )
    )
    return row


def _verdict_out(d: SafetyDecision) -> SafetyVerdict:
    return SafetyVerdict(
        verdict=d.verdict,
        tier=d.tier,
        reasons=list(d.reasons or []),
        policy_version=d.policy_version,
        action_type=d.action_type,
        decision_id=d.id,
    )


async def _execute(action: ResponseAction, session: AsyncSession) -> None:
    """Dispatch. Only ever called after require_clearance() has passed."""
    fn = EXECUTORS.get(action.action_type)
    if fn is None:
        action.status = "failed"
        action.result = {"ok": False, "error": "no executor registered"}
        return
    try:
        result = await fn(dict(action.target or {}), session)
    except Exception as exc:
        log.exception("executor %s raised", action.action_type)
        action.status = "failed"
        action.result = {"ok": False, "error": repr(exc)}
        return
    action.result = result
    action.rollback = result.pop("rollback", {}) or {}
    action.status = "executed" if result.get("ok") else "failed"
    action.executed_at = _now()
    session.add(
        Event(
            ts=action.executed_at,
            source_type="soar",
            source_id="ps-backend",
            category="response",
            action=f"action_{action.status}",
            outcome="success" if action.status == "executed" else "failure",
            severity=40,
            asset_id=(action.target or {}).get("asset_id"),
            detail={
                "action_id": action.id,
                "action_type": action.action_type,
                "tier": action.tier,
                "playbook": action.playbook,
                "result": action.result,
            },
        )
    )


# ---------------------------------------------------------------------------
# Endpoints
# ---------------------------------------------------------------------------
@router.post("/preview", response_model=SafetyVerdict)
async def preview(req: ActionRequest, session: AsyncSession = Depends(get_session)) -> SafetyVerdict:
    """Classify without creating or executing anything. Nothing is persisted."""
    facts = await _resolve_target(req.target, session)
    v = safety.classify(req.action_type, req.target, facts)
    return SafetyVerdict(
        verdict=v.verdict,
        tier=v.tier,
        reasons=v.reasons,
        policy_version=v.policy_version,
        action_type=req.action_type,
    )


@router.post("", response_model=ActionOut, status_code=status.HTTP_201_CREATED)
async def request_action(
    req: ActionRequest, session: AsyncSession = Depends(get_session)
) -> ActionOut:
    facts = await _resolve_target(req.target, session)
    verdict = safety.classify(req.action_type, req.target, facts)
    decision = await _record_decision(
        req.action_type, req.target, verdict, req.requested_by, session
    )

    action = ResponseAction(
        ts=_now(),
        incident_id=req.incident_id,
        action_type=req.action_type,
        target=req.target,
        tier=verdict.tier,
        playbook=req.playbook,
        requested_by=req.requested_by,
        safety_decision_id=decision.id,
        status="proposed",
    )
    session.add(action)
    await session.flush()

    if verdict.verdict == "deny":
        action.status = "denied"
        action.result = {"ok": False, "error": "denied by safety guard", "reasons": verdict.reasons}
    elif verdict.verdict == "require_approval":
        action.status = "awaiting_approval"
    else:
        safety.require_clearance(verdict)  # belt and braces: refuses unless 'allow'
        await _execute(action, session)

    await session.commit()
    await session.refresh(action)
    return ActionOut(
        id=action.id,
        ts=action.ts,
        action_type=action.action_type,
        target=action.target,
        tier=action.tier,
        status=action.status,
        playbook=action.playbook,
        incident_id=action.incident_id,
        requested_by=action.requested_by,
        safety=_verdict_out(decision),
        result=action.result or {},
        rollback=action.rollback or {},
    )


@router.post("/{action_id}/approval", response_model=ActionOut)
async def decide_approval(
    action_id: int, req: ApprovalRequest, session: AsyncSession = Depends(get_session)
) -> ActionOut:
    action = await session.get(ResponseAction, action_id)
    if action is None:
        raise HTTPException(status.HTTP_404_NOT_FOUND, detail="unknown action")
    if action.status != "awaiting_approval":
        raise HTTPException(
            status.HTTP_409_CONFLICT,
            detail=f"action is '{action.status}', not awaiting approval",
        )

    session.add(
        Approval(
            ts=_now(),
            action_id=action.id,
            decision=req.decision,
            approver=req.approver,
            justification=req.justification,
        )
    )

    decision = await session.get(SafetyDecision, action.safety_decision_id or -1)
    if decision is None:
        # No decision on record means no clearance. Fail closed.
        action.status = "denied"
        action.result = {"ok": False, "error": "no safety decision on record"}
        await session.commit()
        await session.refresh(action)
        raise HTTPException(
            status.HTTP_409_CONFLICT, detail="no safety decision on record; refusing to execute"
        )

    if req.decision == "reject":
        action.status = "denied"
        action.result = {"ok": False, "error": "rejected by approver", "approver": req.approver}
    else:
        # Re-classify at approval time. A target's safety class may have changed
        # since the request, and a stale verdict must not authorize anything.
        facts = await _resolve_target(dict(action.target or {}), session)
        fresh = safety.classify(action.action_type, dict(action.target or {}), facts)
        if fresh.verdict == "deny":
            action.status = "denied"
            action.result = {
                "ok": False,
                "error": "re-classified as denied at approval time",
                "reasons": fresh.reasons,
            }
        else:
            safety.require_clearance(fresh, approved=True)
            action.status = "approved"
            await _execute(action, session)

    session.add(
        Event(
            ts=_now(),
            source_type="soar",
            source_id="ps-backend",
            category="response",
            action="approval_recorded",
            outcome="success" if req.decision == "approve" else "denied",
            severity=50,
            asset_id=(action.target or {}).get("asset_id"),
            detail={
                "action_id": action.id,
                "action_type": action.action_type,
                "decision": req.decision,
                "approver": req.approver,
                "justification": req.justification,
            },
        )
    )
    await session.commit()
    await session.refresh(action)
    return ActionOut(
        id=action.id,
        ts=action.ts,
        action_type=action.action_type,
        target=action.target,
        tier=action.tier,
        status=action.status,
        playbook=action.playbook,
        incident_id=action.incident_id,
        requested_by=action.requested_by,
        safety=_verdict_out(decision),
        result=action.result or {},
        rollback=action.rollback or {},
    )


@router.get("", response_model=list[ActionOut])
async def list_actions(
    session: AsyncSession = Depends(get_session),
    limit: int = Query(100, ge=1, le=500),
    status_filter: str | None = Query(None, alias="status"),
) -> list[ActionOut]:
    stmt = select(ResponseAction).order_by(ResponseAction.ts.desc()).limit(limit)
    if status_filter:
        stmt = stmt.where(ResponseAction.status == status_filter)
    rows = (await session.execute(stmt)).scalars().all()
    out: list[ActionOut] = []
    for a in rows:
        d = await session.get(SafetyDecision, a.safety_decision_id or -1)
        out.append(
            ActionOut(
                id=a.id,
                ts=a.ts,
                action_type=a.action_type,
                target=a.target,
                tier=a.tier,
                status=a.status,
                playbook=a.playbook,
                incident_id=a.incident_id,
                requested_by=a.requested_by,
                safety=_verdict_out(d) if d else None,
                result=a.result or {},
                rollback=a.rollback or {},
            )
        )
    return out


@router.get("/policy")
async def policy() -> dict:
    """Publish the policy so the UI and the report can show it verbatim."""
    return {
        "policy_version": safety.POLICY_VERSION,
        "forbidden_actions": sorted(safety.FORBIDDEN_ACTIONS),
        "tiers": {
            name: {
                "tier": p.tier,
                "reversible": p.reversible,
                "cyber_only": p.cyber_only,
                "description": p.description,
                "executor_implemented": name in EXECUTORS
                and getattr(EXECUTORS[name], "__name__", "") != "_exec",
            }
            for name, p in sorted(safety.ACTION_POLICY.items(), key=lambda kv: (kv[1].tier, kv[0]))
        },
        "sensitive": {
            "safety_classes": sorted(safety.SENSITIVE_SAFETY_CLASSES),
            "zones": sorted(safety.SENSITIVE_ZONES),
            "protocols": sorted(safety.SENSITIVE_PROTOCOLS),
            "networks": [str(n) for n in safety.SENSITIVE_NETWORKS],
        },
    }
