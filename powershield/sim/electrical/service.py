#!/usr/bin/env python3
"""
PowerShield OT -- electrical simulation service (the digital twin).

A quasi-static pandapower model of a 110/20 kV substation, driven by a fixed-rate
tick loop and exposed over a small stdlib HTTP API.

    GET  /healthz    liveness + tick + convergence
    GET  /state      full cached electrical state (buses, breakers, feeders, ...)
    GET  /model      static model description (asset inventory source)
    GET  /breaker_mechanism  which breaker mechanisms are currently failed
    POST /breaker    open/close a named circuit breaker (applied next tick)
    POST /fault      inject a short circuit for a limited duration
    POST /breaker_mechanism  mark a breaker mechanism operable / failed
    POST /reset      return to the nominal all-closed, no-fault state

SCOPE AND NON-SCOPE
-------------------
* SIMULATION ONLY. Synthetic model; no connection to, scanning of, or reference
  to any real electrical installation.
* NO CYBERSECURITY LOGIC LIVES HERE. This service simulates physics and executes
  breaker commands. It does not authenticate, authorise, rate-limit, score or
  judge its callers, and it makes no security decisions whatsoever. Protection
  logic lives in a separate module; detection and policy live in the defence
  plane. If a command arrives, it is executed and reported.
* Configuration comes from environment variables only. No secrets in source.
"""

from __future__ import annotations

import json
import logging
import math
import os
import signal
import sys
import threading
import time
import traceback
import warnings

# pandapower 3.x emits pandas FutureWarnings from its own internals on every
# solve. They are not actionable here and would drown the service log.
warnings.filterwarnings("ignore", category=FutureWarning, module=r"pandapower.*")
warnings.filterwarnings("ignore", category=DeprecationWarning, module=r"pandapower.*")
from dataclasses import dataclass, field
from datetime import datetime, timedelta, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

import pandapower as pp
import pandapower.shortcircuit as pp_sc

from events import (SEV_INFO, SEV_NOTICE, SEV_WARNING, EventEmitter,
                    emitter_from_env, iso, make_event, utc_now)
from model import build_substation, describe_model, nominal_copy

LOG = logging.getLogger("ps.electrical")

MAX_BODY_BYTES = 64 * 1024
SQRT3 = math.sqrt(3.0)

# IEC 60909 voltage factor c for the "max" calculation case (U_n > 1 kV).
C_FACTOR_MAX = 1.1

SUPPORTED_FAULT_TYPES = ("3ph", "2ph", "1ph")


# ---------------------------------------------------------------------------
# Configuration
# ---------------------------------------------------------------------------


def _env_float(key: str, default: float) -> float:
    try:
        return float(os.environ.get(key, default))
    except (TypeError, ValueError):
        LOG.warning("bad float in %s, using %s", key, default)
        return default


def _env_int(key: str, default: int) -> int:
    try:
        return int(os.environ.get(key, default))
    except (TypeError, ValueError):
        LOG.warning("bad int in %s, using %s", key, default)
        return default


@dataclass
class Config:
    host: str = field(default_factory=lambda: os.environ.get("PS_HTTP_HOST", "0.0.0.0"))
    port: int = field(default_factory=lambda: _env_int("PS_PORT", 8080))
    tick_hz: float = field(default_factory=lambda: _env_float("PS_TICK_HZ", 2.0))
    source_id: str = field(
        default_factory=lambda: os.environ.get("PS_SOURCE_ID", "ps-electrical"))
    # Fault resistance as a fraction of the faulted bus' own source impedance
    # (derived from the IEC 60909 result). A bolted (zero-impedance) fault has
    # no load-flow solution with constant-power loads, so a finite fault
    # resistance is required; 0.6 was measured as the lowest value that still
    # converges for this model and gives a ~47 % voltage dip at the fault bus.
    fault_r_factor: float = field(
        default_factory=lambda: _env_float("PS_FAULT_R_FACTOR", 0.6))
    # If the load flow will not converge with the requested fault resistance,
    # it is increased by this factor and retried, up to fault_backoff_tries.
    fault_backoff: float = field(
        default_factory=lambda: _env_float("PS_FAULT_BACKOFF", 1.6))
    fault_backoff_tries: int = field(
        default_factory=lambda: _env_int("PS_FAULT_BACKOFF_TRIES", 5))
    # Fallback fault resistance per kV of nominal bus voltage, used only when
    # the short-circuit calculation fails and no source impedance is known.
    fault_z_per_kv: float = field(
        default_factory=lambda: _env_float("PS_FAULT_Z_OHM_PER_KV", 0.02))
    max_fault_duration_s: float = field(
        default_factory=lambda: _env_float("PS_FAULT_MAX_DURATION_S", 60.0))
    log_level: str = field(
        default_factory=lambda: os.environ.get("PS_LOG_LEVEL", "INFO"))

    def __post_init__(self) -> None:
        if not (0.05 <= self.tick_hz <= 50.0):
            LOG.warning("PS_TICK_HZ=%s out of range, clamping", self.tick_hz)
            self.tick_hz = min(max(self.tick_hz, 0.05), 50.0)


# ---------------------------------------------------------------------------
# Pending command / fault bookkeeping
# ---------------------------------------------------------------------------


@dataclass
class BreakerCommand:
    name: str
    closed: bool
    source: str
    reason: str
    received: datetime


@dataclass
class ActiveFault:
    bus: str
    ftype: str
    started: datetime
    expires: datetime
    i_ka: Optional[float]           # IEC 60909 Ik" (ikss_ka), or None
    z_fault_ohm: float              # resistance used in the load flow
    z_source_ohm: Optional[float]   # derived bus source impedance
    z_basis: str
    shunt_index: Optional[int]
    sc_error: Optional[str]
    p_mw_rating: float
    lf_converged: bool = True
    lf_derated: bool = False
    lf_warning: Optional[str] = None

    def to_json(self) -> Dict[str, Any]:
        return {
            "bus": self.bus,
            "type": self.ftype,
            "i_ka": self.i_ka,
            "started": iso(self.started),
            "expires": iso(self.expires),
            "z_fault_ohm": round(self.z_fault_ohm, 4),
            "z_source_ohm": (round(self.z_source_ohm, 4)
                             if self.z_source_ohm is not None else None),
            "z_basis": self.z_basis,
            "lf_converged": self.lf_converged,
            "lf_derated": self.lf_derated,
            "lf_warning": self.lf_warning,
            "sc_error": self.sc_error,
        }


# ---------------------------------------------------------------------------
# Simulator
# ---------------------------------------------------------------------------


class Simulator:
    """Owns the pandapower net, the tick loop and the cached state snapshot."""

    def __init__(self, cfg: Config, emitter: EventEmitter) -> None:
        self.cfg = cfg
        self.emitter = emitter
        self.net, self.meta = build_substation()
        self._template = nominal_copy(self.net)
        # Two locks on purpose. _lock guards the pandapower net and is held for
        # the whole solve (~130 ms). _cmd_lock guards only the command queue, so
        # a protection trip POSTed to /breaker is accepted immediately instead
        # of waiting for the current load flow to finish. The trip path must not
        # queue behind physics.
        self._lock = threading.RLock()
        self._cmd_lock = threading.Lock()
        self._pending: List[BreakerCommand] = []
        self._pending_reset = False
        # Breakers that will acknowledge a command and then not move. This
        # models a mechanical failure-to-operate -- the condition that ANSI
        # 50BF breaker-failure protection exists to catch. It is a property of
        # the primary plant, so it lives here and not in the protection module.
        self._inoperable: set[str] = set()
        self._faults: Dict[str, ActiveFault] = {}
        self.tick = 0
        self.converged = False
        self._last_converged: Optional[bool] = None
        self._state: Dict[str, Any] = self._empty_state()
        self._model_cache: Optional[Dict[str, Any]] = None
        # Set whenever the topology or an injected element changes, so the next
        # solve uses a cold (DC) start instead of warm-starting from stale
        # results. Warm-starting across a topology change was measured to fail.
        self._topology_dirty = True
        self._stop = threading.Event()
        self._thread: Optional[threading.Thread] = None
        self.solve_ms = 0.0
        self.diverged_ticks = 0
        self.started_at = utc_now()

    # -- lifecycle -------------------------------------------------------
    def prime(self) -> None:
        """Solve once and build the model description, synchronously.

        Called before the HTTP server starts so that /healthz, /state and
        /model are all meaningful on the very first request.
        """
        self._step()
        self.model()

    def start(self) -> None:
        self._thread = threading.Thread(target=self._run, name="ps-sim-loop",
                                        daemon=True)
        self._thread.start()

    def stop(self) -> None:
        self._stop.set()

    def _run(self) -> None:
        period = 1.0 / self.cfg.tick_hz
        next_at = time.monotonic()
        while not self._stop.is_set():
            next_at += period
            try:
                self._step()
            except Exception:  # never let the sim loop die
                LOG.error("unhandled error in sim tick:\n%s", traceback.format_exc())
            sleep_for = next_at - time.monotonic()
            if sleep_for > 0:
                self._stop.wait(sleep_for)
            else:
                # Overrun: resynchronise rather than accumulate lag.
                next_at = time.monotonic()

    # -- one tick --------------------------------------------------------
    def _step(self) -> None:
        with self._lock:
            self.tick += 1
            tick = self.tick
            changes = self._apply_pending(tick)
            expired = self._expire_faults(tick)
            t0 = time.perf_counter()
            converged = self._solve()
            self.converged = converged
            if not converged and self._faults:
                # A topology change under a live fault (e.g. the bus coupler
                # opening, which raises the source impedance seen by the fault)
                # can push the load flow past the solvable range. De-rate the
                # fault resistance one notch per tick so the twin recovers
                # usable state instead of staying dark.
                converged = self._derate_active_faults()
                self.converged = converged
            self.solve_ms = (time.perf_counter() - t0) * 1000.0
            if not converged:
                self.diverged_ticks += 1
            self._state = self._build_state()

        # Event emission happens outside the model lock. It is non-blocking
        # anyway, but this keeps the critical section minimal.
        for ev in changes + expired:
            self.emitter.emit(ev)
        if self._last_converged is not None and self._last_converged != converged:
            self.emitter.emit(make_event(
                "loadflow_state_change",
                self.cfg.source_id,
                {"converged": converged, "tick": tick},
                source_id=self.cfg.source_id,
                category="process",
                outcome="success" if converged else "failure",
                severity=SEV_INFO if converged else SEV_WARNING,
            ))
        self._last_converged = converged

    def _apply_pending(self, tick: int) -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []

        with self._cmd_lock:
            do_reset, self._pending_reset = self._pending_reset, False
            cmds, self._pending = self._pending, []

        if do_reset:
            events.extend(self._do_reset(tick))

        for cmd in cmds:
            idx = self.meta.breaker_idx.get(cmd.name)
            if idx is None:  # already validated at the HTTP layer
                continue
            previous = bool(self.net.switch.at[idx, "closed"])
            if cmd.name in self._inoperable and previous != bool(cmd.closed):
                # The command was received and acknowledged; the mechanism did
                # not move. Report it, because a twin that silently swallowed
                # the command would misrepresent the plant. The detector does
                # NOT key PS-PROC-003 on this event: a trip command blocked on
                # the wire produces no such event at all, and the rule has to
                # catch that case too.
                LOG.warning("breaker %s FAILED TO OPERATE (commanded %s, "
                            "source=%s reason=%s) tick=%d", cmd.name,
                            "CLOSED" if cmd.closed else "OPEN", cmd.source,
                            cmd.reason, tick)
                events.append(make_event(
                    "breaker_failed_to_operate",
                    cmd.name,
                    {
                        "commanded_closed": bool(cmd.closed),
                        "actual_closed": previous,
                        "source": cmd.source,
                        "reason": cmd.reason,
                        "bus": self.meta.breakers[cmd.name]["bus"],
                        "role": self.meta.breakers[cmd.name]["role"],
                        "tick": tick,
                        "commanded_at": iso(cmd.received),
                    },
                    source_id=self.cfg.source_id,
                    outcome="failure",
                    severity=SEV_WARNING,
                ))
                continue
            self.net.switch.at[idx, "closed"] = bool(cmd.closed)
            if previous == bool(cmd.closed):
                continue  # no state change -> no event
            self._topology_dirty = True
            LOG.info("breaker %s %s (source=%s reason=%s) tick=%d", cmd.name,
                     "CLOSED" if cmd.closed else "OPEN", cmd.source, cmd.reason, tick)
            events.append(make_event(
                "breaker_state_change",
                cmd.name,
                {
                    "closed": bool(cmd.closed),
                    "previous_closed": previous,
                    "source": cmd.source,
                    "reason": cmd.reason,
                    "bus": self.meta.breakers[cmd.name]["bus"],
                    "role": self.meta.breakers[cmd.name]["role"],
                    "tick": tick,
                    "commanded_at": iso(cmd.received),
                },
                source_id=self.cfg.source_id,
                # A breaker changing state is the single most consequential
                # process event this module reports, and it is what the
                # process-aware detection rules key on. NOTICE, not INFO.
                severity=SEV_NOTICE,
            ))
        return events

    def _expire_faults(self, tick: int) -> List[Dict[str, Any]]:
        now = utc_now()
        events: List[Dict[str, Any]] = []
        for bus in [b for b, f in self._faults.items() if f.expires <= now]:
            events.append(self._remove_fault(bus, tick, "duration_elapsed"))
        return events

    def _remove_fault(self, bus: str, tick: int, reason: str) -> Dict[str, Any]:
        fault = self._faults.pop(bus)
        if fault.shunt_index is not None and fault.shunt_index in self.net.shunt.index:
            self.net.shunt.drop(index=fault.shunt_index, inplace=True)
        self._topology_dirty = True
        LOG.info("fault cleared on %s (%s) tick=%d", bus, reason, tick)
        return make_event(
            "fault_clear",
            bus,
            {
                "bus": bus,
                "type": fault.ftype,
                "reason": reason,
                "i_ka": fault.i_ka,
                "started": iso(fault.started),
                "duration_s": round(
                    (utc_now() - fault.started).total_seconds(), 3),
                "tick": tick,
            },
            source_id=self.cfg.source_id,
            severity=SEV_NOTICE,
        )

    def _do_reset(self, tick: int) -> List[Dict[str, Any]]:
        events: List[Dict[str, Any]] = []
        for bus in list(self._faults.keys()):
            events.append(self._remove_fault(bus, tick, "reset"))
        for name, idx in self.meta.breaker_idx.items():
            previous = bool(self.net.switch.at[idx, "closed"])
            if not previous:
                events.append(make_event(
                    "breaker_state_change",
                    name,
                    {"closed": True, "previous_closed": previous,
                     "source": "manual", "reason": "simulation reset",
                     "bus": self.meta.breakers[name]["bus"],
                     "role": self.meta.breakers[name]["role"], "tick": tick},
                    source_id=self.cfg.source_id,
                    severity=SEV_INFO,
                ))
        # A reset restores the plant, mechanisms included.
        self._inoperable.clear()
        # Rebuild from the pristine template so any injected element is gone.
        self.net = nominal_copy(self._template)
        self._topology_dirty = True
        LOG.info("simulation reset to nominal state at tick=%d", tick)
        events.append(make_event(
            "sim_reset", self.cfg.source_id, {"tick": tick},
            source_id=self.cfg.source_id, severity=SEV_NOTICE,
        ))
        return events

    # Cold start. init_vm_pu/init_va_degree are given explicitly on purpose:
    # pandapower's init="auto" resolves them with six pandas DataFrame.query()
    # calls, which measured ~250 ms of pure overhead per solve on this model.
    # init_va_degree must be "dc" -- a flat 0 deg start does not converge
    # through the 150 deg phase shift of the YNd transformers.
    COLD = {"init_vm_pu": 1.02, "init_va_degree": "dc", "max_iteration": 30}
    COLD_LOW = {"init_vm_pu": 0.85, "init_va_degree": "dc", "max_iteration": 50}
    WARM = {"init": "results", "max_iteration": 30}

    def _solve_once(self, kwargs: Dict[str, Any]) -> bool:
        try:
            pp.runpp(self.net, numba=False, check_connectivity=True, **kwargs)
            self._topology_dirty = False
            return True
        except pp.LoadflowNotConverged:
            return False
        except Exception as exc:
            LOG.warning("load flow raised %s: %s", type(exc).__name__, exc)
            return False

    def _solve(self) -> bool:
        """Run the load flow. Never raises; returns False on non-convergence."""
        if self._topology_dirty or not self.converged:
            attempts = (self.COLD, self.COLD_LOW)
        else:
            attempts = (self.WARM, self.COLD, self.COLD_LOW)
        for i, kwargs in enumerate(attempts):
            if self._solve_once(kwargs):
                if i:
                    LOG.debug("load flow converged on fallback %d", i)
                return True
        LOG.warning("load flow did not converge at tick=%d (faults=%s, open=%s)",
                    self.tick, list(self._faults), self._open_breakers())
        return False

    def _open_breakers(self) -> List[str]:
        return [n for n, i in self.meta.breaker_idx.items()
                if not bool(self.net.switch.at[i, "closed"])]

    # -- state snapshot --------------------------------------------------
    def _empty_state(self) -> Dict[str, Any]:
        return {
            "ts": iso(), "tick": 0, "converged": False,
            "buses": {}, "breakers": {}, "feeders": {}, "transformers": {},
            "faults": [],
        }

    def _build_state(self) -> Dict[str, Any]:
        ok = self.converged
        buses: Dict[str, Any] = {}
        for name, idx in self.meta.bus_idx.items():
            vn_kv = float(self.net.bus.at[idx, "vn_kv"])
            vm_pu = _res(self.net, "res_bus", idx, "vm_pu") if ok else None
            buses[name] = {
                "vn_kv": vn_kv,
                "vm_pu": _r(vm_pu, 5),
                "v_kv": _r(vm_pu * vn_kv, 4) if vm_pu is not None else None,
                "va_degree": _r(_res(self.net, "res_bus", idx, "va_degree"), 3)
                if ok else None,
                # A bus disconnected from every source drops out of the solved
                # island and has no computed voltage. It is reported as
                # de-energised with null voltages rather than an invented 0.
                "energized": bool(vm_pu is not None),
                "in_service": bool(self.net.bus.at[idx, "in_service"]),
            }

        breakers: Dict[str, Any] = {}
        for name, info in self.meta.breakers.items():
            idx = self.meta.breaker_idx[name]
            closed = bool(self.net.switch.at[idx, "closed"])
            if not closed:
                # An open circuit breaker carries exactly no current. This is a
                # definition, not an estimate, so 0.0 is reported rather than null.
                i_ka = p_mw = q_mvar = 0.0
            elif ok:
                i_ka, p_mw, q_mvar = self._breaker_flow(info)
            else:
                i_ka = p_mw = q_mvar = None
            breakers[name] = {
                "closed": closed,
                "bus": info["bus"],
                "i_ka": _r(i_ka, 5),
                "p_mw": _r(p_mw, 4),
                "q_mvar": _r(q_mvar, 4),
                "role": info["role"],
            }

        feeders: Dict[str, Any] = {}
        for name, info in self.meta.feeders.items():
            line = self.meta.line_idx[name]
            load = self.meta.load_idx[name]
            cb_closed = breakers[info["breaker"]]["closed"]
            if not cb_closed:
                # Radial feeder fed only through its own breaker -> no flow.
                vals: Dict[str, Optional[float]] = {
                    "i_ka": 0.0, "p_mw": 0.0, "q_mvar": 0.0,
                    "load_mw": 0.0, "load_mvar": 0.0, "loading_percent": 0.0,
                }
            elif ok:
                vals = {
                    "i_ka": _r(_res(self.net, "res_line", line, "i_from_ka"), 5),
                    "p_mw": _r(_res(self.net, "res_line", line, "p_from_mw")),
                    "q_mvar": _r(_res(self.net, "res_line", line, "q_from_mvar")),
                    "load_mw": _r(_res(self.net, "res_load", load, "p_mw")),
                    "load_mvar": _r(_res(self.net, "res_load", load, "q_mvar")),
                    "loading_percent": _r(
                        _res(self.net, "res_line", line, "loading_percent"), 2),
                }
            else:
                vals = {k: None for k in
                        ("i_ka", "p_mw", "q_mvar", "load_mw", "load_mvar",
                         "loading_percent")}
            feeders[name] = {
                "breaker": info["breaker"],
                **vals,
                "max_i_ka": info["max_i_ka"],
                "v_pu_remote": buses[info["to_bus"]]["vm_pu"],
                "energized": bool(cb_closed and buses[info["to_bus"]]["energized"]),
            }

        transformers: Dict[str, Any] = {}
        for name, info in self.meta.transformers.items():
            t = self.meta.trafo_idx[name]
            transformers[name] = {
                "loading_percent": _r(
                    _res(self.net, "res_trafo", t, "loading_percent"), 2) if ok else None,
                "p_hv_mw": _r(_res(self.net, "res_trafo", t, "p_hv_mw")) if ok else None,
                "q_hv_mvar": _r(_res(self.net, "res_trafo", t, "q_hv_mvar")) if ok else None,
                "i_hv_ka": _r(_res(self.net, "res_trafo", t, "i_hv_ka"), 5) if ok else None,
                "i_lv_ka": _r(_res(self.net, "res_trafo", t, "i_lv_ka"), 5) if ok else None,
                "sn_mva": info["sn_mva"],
                "hv_breaker": info["hv_breaker"],
                "lv_breaker": info["lv_breaker"],
                "in_service": bool(self.net.trafo.at[t, "in_service"]),
            }

        return {
            "ts": iso(),
            "tick": self.tick,
            "converged": ok,
            "buses": buses,
            "breakers": breakers,
            "feeders": feeders,
            "transformers": transformers,
            "faults": [f.to_json() for f in self._faults.values()],
        }

    def _breaker_flow(self, info: Dict[str, Any]
                      ) -> Tuple[Optional[float], Optional[float], Optional[float]]:
        """Flow through a breaker, measured at its own terminal.

        Sign convention: positive power flows from the busbar into the element
        (pandapower's native per-terminal convention).
        """
        et = info["element_type"]
        el = info["element_index"]
        if et == "l":
            return (_res(self.net, "res_line", el, "i_from_ka"),
                    _res(self.net, "res_line", el, "p_from_mw"),
                    _res(self.net, "res_line", el, "q_from_mvar"))
        if et == "t":
            side = "hv" if info["role"] == "transformer_hv" else "lv"
            return (_res(self.net, "res_trafo", el, f"i_{side}_ka"),
                    _res(self.net, "res_trafo", el, f"p_{side}_mw"),
                    _res(self.net, "res_trafo", el, f"q_{side}_mvar"))
        if et == "b":
            # Bus-bus coupler: pandapower fuses closed bus-bus switches into one
            # node, so a current through the coupler is only available if the
            # installed version reports res_switch. Otherwise -> null (never a
            # fabricated number).
            idx = self.meta.breaker_idx[info["name"]]
            return (_res(self.net, "res_switch", idx, "i_ka"),
                    _res(self.net, "res_switch", idx, "p_from_mw"),
                    _res(self.net, "res_switch", idx, "q_from_mvar"))
        return (None, None, None)

    # -- public API used by the HTTP layer -------------------------------
    def state(self) -> Dict[str, Any]:
        # Lock-free on purpose. _state is only ever *replaced* with a complete,
        # internally consistent snapshot, and attribute rebinding is atomic in
        # CPython, so a reader can never see a half-built state and polling
        # relays never block behind a load flow.
        return self._state

    def health(self) -> Dict[str, Any]:
        snap = self._state  # one read -> tick and converged always agree
        return {"status": "ok", "tick": snap["tick"],
                "converged": snap["converged"]}

    def diagnostics(self) -> Dict[str, Any]:
        with self._lock:
            return {
                "tick": self.tick,
                "converged": self.converged,
                "tick_hz": self.cfg.tick_hz,
                "solve_ms": round(self.solve_ms, 2),
                "diverged_ticks": self.diverged_ticks,
                "open_breakers": self._open_breakers(),
                "active_faults": [f.to_json() for f in self._faults.values()],
                "uptime_s": round((utc_now() - self.started_at).total_seconds(), 1),
                "pandapower_version": pp.__version__,
                "events": self.emitter.stats(),
            }

    def model(self) -> Dict[str, Any]:
        # Built once and cached: every field is static, so /model must not wait
        # for a load flow to finish.
        if self._model_cache is None:
            self._model_cache = self._build_model()
        return self._model_cache

    def _build_model(self) -> Dict[str, Any]:
        with self._lock:
            return describe_model(self._template, self.meta, extra={
                "tick_hz": self.cfg.tick_hz,
                "source_id": self.cfg.source_id,
                "sign_convention": (
                    "Breaker p_mw/q_mvar are measured at the breaker's own "
                    "terminal; positive = flow from the busbar into the element."
                ),
                "fault_model": {
                    "short_circuit_standard": "IEC 60909 via pandapower.shortcircuit.calc_sc",
                    "reported_i_ka": "ikss_ka (initial symmetrical short-circuit current)",
                    "load_flow_representation": (
                        "balanced three-phase resistive shunt at the faulted bus, "
                        "R = r_factor * derived bus source impedance"
                    ),
                    "r_factor_default": self.cfg.fault_r_factor,
                    "supported_types": list(SUPPORTED_FAULT_TYPES),
                    "max_duration_s": self.cfg.max_fault_duration_s,
                },
                "breaker_names": sorted(self.meta.breaker_idx),
            })

    def queue_breaker(self, name: str, closed: bool, source: str,
                      reason: str) -> Dict[str, Any]:
        """Queue a breaker command. Applied on the next tick.

        Deliberately takes no view on *who* is commanding or *why*: `source`
        and `reason` are recorded and forwarded, never checked. Authorisation
        is not this module's job. Uses only the command-queue lock so the
        protection trip path never waits for a load flow to finish.
        """
        if name not in self.meta.breaker_idx:  # read-only, no lock needed
            return {"ok": False, "error": "unknown breaker", "status": 404}
        cmd = BreakerCommand(name=name, closed=bool(closed), source=source,
                             reason=reason, received=utc_now())
        with self._cmd_lock:
            self._pending.append(cmd)
        return {"ok": True, "name": name, "closed": bool(closed),
                "applied_tick": self.tick + 1, "status": 200}

    def breaker_mechanisms(self) -> Dict[str, Any]:
        with self._cmd_lock:
            inoperable = sorted(self._inoperable)
        return {"ok": True, "inoperable": inoperable,
                "all_breakers": sorted(self.meta.breaker_idx)}

    def set_breaker_operable(self, name: str, operable: bool) -> Dict[str, Any]:
        """Mark a breaker's mechanism as operable or failed.

        A test/commissioning control on the simulated primary plant, in the
        same family as fault injection: it changes the plant, never the
        protection. Protection has no visibility of it and no way to set it --
        which is the point, since a relay cannot tell a slow breaker from a
        failed one except by watching the current it was asked to interrupt.
        """
        if name not in self.meta.breaker_idx:
            return {"ok": False, "error": "unknown breaker", "status": 404}
        with self._cmd_lock:
            if operable:
                self._inoperable.discard(name)
            else:
                self._inoperable.add(name)
            inoperable = sorted(self._inoperable)
        LOG.warning("breaker %s mechanism marked %s", name,
                    "OPERABLE" if operable else "FAILED")
        return {"ok": True, "name": name, "operable": bool(operable),
                "inoperable": inoperable, "status": 200}

    def queue_reset(self) -> Dict[str, Any]:
        with self._cmd_lock:
            self._pending_reset = True
        return {"ok": True, "applied_tick": self.tick + 1, "status": 200}

    # -- fault injection -------------------------------------------------
    def inject_fault(self, bus: str, ftype: str, duration_s: float,
                     r_factor: Optional[float] = None,
                     z_ohm: Optional[float] = None) -> Dict[str, Any]:
        with self._lock:
            bus_idx = self.meta.bus_idx.get(bus)
            if bus_idx is None:
                return {"ok": False, "error": "unknown bus", "status": 404,
                        "known_buses": sorted(self.meta.bus_idx)}
            if ftype not in SUPPORTED_FAULT_TYPES:
                return {"ok": False, "status": 400,
                        "error": f"unsupported fault type {ftype!r}",
                        "supported": list(SUPPORTED_FAULT_TYPES)}
            duration_s = max(0.1, min(float(duration_s),
                                      self.cfg.max_fault_duration_s))

            # An existing fault on the same bus is replaced (re-ignition).
            replaced = False
            if bus in self._faults:
                self.emitter.emit(self._remove_fault(bus, self.tick, "superseded"))
                replaced = True

            i_ka, z_source, sc_error = self._calc_sc(bus_idx, ftype)

            if z_ohm is not None and z_ohm > 0:
                r_fault = float(z_ohm)
                basis = "explicit_z_ohm"
            elif z_source is not None:
                factor = self.cfg.fault_r_factor if r_factor is None else float(r_factor)
                factor = max(0.02, min(factor, 20.0))
                r_fault = max(factor * z_source, 1e-4)
                basis = f"r_factor*{factor:g}_of_source_impedance"
            else:
                vn_kv = float(self.net.bus.at[bus_idx, "vn_kv"])
                r_fault = max(self.cfg.fault_z_per_kv * vn_kv, 1e-4)
                basis = "fallback_from_vn_kv"

            vn_kv = float(self.net.bus.at[bus_idx, "vn_kv"])
            # Three-phase resistive shunt: P = U_LL^2 / R  (kV^2 / ohm = MVA).
            shunt_idx = pp.create_shunt(
                self.net, bus=bus_idx, q_mvar=0.0, p_mw=(vn_kv ** 2) / r_fault,
                vn_kv=vn_kv, name=f"FAULT_{bus}_{ftype}", step=1, max_step=1,
            )
            self._topology_dirty = True

            # The load flow has no solution for a bolted fault with
            # constant-power loads. Back the fault resistance off until the
            # load flow solves, so the twin keeps producing usable state
            # instead of sitting at converged=false. The IEC 60909 i_ka above
            # is unaffected: it is the true short-circuit current.
            r_fault, lf_ok, derated = self._fit_fault_resistance(
                shunt_idx, vn_kv, r_fault)
            p_rating = (vn_kv ** 2) / r_fault

            # Honest caveat: pandapower's ext_grid is an ideal voltage source
            # for the load flow (its s_sc_max_mva is used only by calc_sc), so
            # the slack bus voltage is held fixed and a fault shunt there does
            # not move any load-flow voltage or current. The IEC 60909 current
            # is still correct. Say so rather than let a caller believe the
            # flat /state response means "no effect".
            lf_warning = None
            if bus_idx in set(self.net.ext_grid.bus.tolist()):
                lf_warning = (
                    f"{bus} is the external-grid (slack) bus. pandapower holds "
                    "its voltage fixed in the load flow, so this fault changes "
                    "no voltage or current in /state. The IEC 60909 i_ka above "
                    "is still valid. Inject at a 20 kV bus to see the fault in "
                    "/state."
                )
                LOG.warning("fault requested on slack bus %s: not visible in "
                            "the load flow", bus)

            now = utc_now()
            fault = ActiveFault(
                bus=bus, ftype=ftype, started=now,
                expires=now + timedelta(seconds=duration_s),
                i_ka=i_ka, z_fault_ohm=r_fault, z_source_ohm=z_source,
                z_basis=basis, shunt_index=int(shunt_idx), sc_error=sc_error,
                p_mw_rating=p_rating, lf_converged=lf_ok, lf_derated=derated,
                lf_warning=lf_warning,
            )
            self._faults[bus] = fault
            applied_tick = self.tick + 1

        LOG.info("fault injected: bus=%s type=%s ikss=%s kA duration=%.2fs "
                 "R_fault=%.4f ohm (%s)", bus, ftype, i_ka, duration_s, r_fault, basis)
        self.emitter.emit(make_event(
            "fault_start",
            bus,
            {
                "bus": bus, "type": ftype, "i_ka": i_ka,
                "duration_s": duration_s,
                "expires": iso(fault.expires),
                "z_fault_ohm": round(r_fault, 4),
                "z_source_ohm": round(z_source, 4) if z_source is not None else None,
                "z_basis": basis,
                "lf_converged": lf_ok,
                "lf_derated": derated,
                "lf_warning": lf_warning,
                "sc_error": sc_error,
                "replaced_existing": replaced,
                "tick": applied_tick,
            },
            source_id=self.cfg.source_id,
            severity=SEV_WARNING,
            outcome="success" if sc_error is None else "partial",
        ))
        return {
            "ok": True, "status": 200, "bus": bus, "type": ftype,
            "i_ka": i_ka,
            "duration_s": duration_s,
            "started": iso(fault.started),
            "expires": iso(fault.expires),
            "applied_tick": applied_tick,
            "z_fault_ohm": round(r_fault, 4),
            "z_source_ohm": round(z_source, 4) if z_source is not None else None,
            "z_basis": basis,
            "load_flow_shunt_mw": round(p_rating, 1),
            "load_flow_converged": fault.lf_converged,
            "load_flow_derated": fault.lf_derated,
            "load_flow_warning": lf_warning,
            "sc_error": sc_error,
            "sc_method": "IEC 60909 (pandapower.shortcircuit.calc_sc, case=max)",
            "load_flow_representation": (
                "balanced three-phase resistive shunt"
                + (" (balanced approximation of an unbalanced fault)"
                   if ftype != "3ph" else "")
            ),
        }

    def _derate_active_faults(self) -> bool:
        """One de-rating notch on every live fault, then re-solve once."""
        factor = max(1.05, self.cfg.fault_backoff)
        for fault in self._faults.values():
            if fault.shunt_index is None or fault.shunt_index not in self.net.shunt.index:
                continue
            fault.z_fault_ohm *= factor
            fault.lf_derated = True
            vn_kv = float(self.net.bus.at[self.meta.bus_idx[fault.bus], "vn_kv"])
            fault.p_mw_rating = (vn_kv ** 2) / fault.z_fault_ohm
            self.net.shunt.at[fault.shunt_index, "p_mw"] = fault.p_mw_rating
        self._topology_dirty = True
        ok = self._solve_once(self.COLD)
        for fault in self._faults.values():
            fault.lf_converged = ok
        LOG.warning("de-rated live fault(s) after divergence -> converged=%s "
                    "(R now %s ohm)", ok,
                    [round(f.z_fault_ohm, 3) for f in self._faults.values()])
        return ok

    def _fit_fault_resistance(self, shunt_idx: int, vn_kv: float,
                              r_fault: float) -> Tuple[float, bool, bool]:
        """Find the smallest (most severe) fault resistance that still solves.

        Starts at the requested value and multiplies by ``fault_backoff`` until
        the load flow converges. Returns ``(r_used, converged, was_derated)``.

        Runs in the HTTP request thread, so it uses one cheap solve attempt per
        step rather than the full fallback cascade: a bounded POST matters more
        than squeezing out the last de-rating step here, and the tick loop's
        own de-rating (:meth:`_derate_active_faults`) finishes the job if this
        gives up.
        """
        r = r_fault
        for attempt in range(max(1, self.cfg.fault_backoff_tries)):
            self.net.shunt.at[shunt_idx, "p_mw"] = (vn_kv ** 2) / r
            self._topology_dirty = True
            if self._solve_once(self.COLD):
                self.converged = True
                if attempt:
                    LOG.warning(
                        "fault load flow needed a de-rated fault resistance: "
                        "%.4f -> %.4f ohm after %d retries", r_fault, r, attempt)
                return r, True, attempt > 0
            r *= max(1.05, self.cfg.fault_backoff)
        self.converged = False
        LOG.error("fault load flow did not converge even at R=%.4f ohm; "
                  "state will report converged=false", r / self.cfg.fault_backoff)
        return r / max(1.05, self.cfg.fault_backoff), False, True

    def _calc_sc(self, bus_idx: int, ftype: str
                 ) -> Tuple[Optional[float], Optional[float], Optional[str]]:
        """IEC 60909 short-circuit current at ``bus_idx``.

        Runs on a copy of the net with every fault shunt removed, so the result
        is the pre-fault short-circuit level and not polluted by an already
        injected fault. Returns ``(ikss_ka, derived_source_impedance_ohm, error)``.
        """
        try:
            scnet = nominal_copy(self.net)
            if len(scnet.shunt):
                scnet.shunt.drop(index=scnet.shunt.index, inplace=True)
            pp_sc.calc_sc(scnet, fault=ftype, case="max", topology="auto",
                          check_connectivity=True, bus=bus_idx)
            ikss = float(scnet.res_bus_sc.at[bus_idx, "ikss_ka"])
            if not math.isfinite(ikss) or ikss <= 0:
                return None, None, "calc_sc returned a non-finite ikss_ka"
            vn_kv = float(self.net.bus.at[bus_idx, "vn_kv"])
            z_source = (C_FACTOR_MAX * vn_kv) / (SQRT3 * ikss)
            return round(ikss, 5), z_source, None
        except Exception as exc:
            msg = f"{type(exc).__name__}: {exc}"
            LOG.warning("calc_sc failed for bus %s (%s): %s", bus_idx, ftype, msg)
            return None, None, msg


def _res(net, table: str, idx: int, col: str) -> Optional[float]:
    """Read one result value, mapping missing/NaN to ``None`` (never faked)."""
    try:
        df = getattr(net, table)
    except AttributeError:
        return None
    try:
        if idx not in df.index or col not in df.columns:
            return None
        val = float(df.at[idx, col])
    except (KeyError, TypeError, ValueError):
        return None
    return None if not math.isfinite(val) else val


def _r(val: Optional[float], digits: int = 4) -> Optional[float]:
    if val is None:
        return None
    try:
        if not math.isfinite(val):
            return None
    except TypeError:
        return None
    return round(float(val), digits)


# ---------------------------------------------------------------------------
# HTTP layer
# ---------------------------------------------------------------------------


class Handler(BaseHTTPRequestHandler):
    server_version = "PowerShieldElectrical/1.0"
    sys_version = ""
    protocol_version = "HTTP/1.1"

    sim: Simulator  # injected on the server class

    # -- helpers ---------------------------------------------------------
    def _send(self, code: int, payload: Dict[str, Any]) -> None:
        body = json.dumps(payload, allow_nan=False).encode("utf-8")
        try:
            self.send_response(code)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(body)
        except OSError as exc:
            # The client gave up (timeout, abort, reset). Not our problem, and
            # certainly not a reason to log a stack trace per dropped poll.
            LOG.debug("client went away while responding: %s", exc)
            self.close_connection = True

    def _drain_body(self) -> None:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            return
        remaining = min(max(length, 0), MAX_BODY_BYTES)
        while remaining > 0:
            chunk = self.rfile.read(min(remaining, 8192))
            if not chunk:
                return
            remaining -= len(chunk)

    def _read_json(self) -> Tuple[Optional[Dict[str, Any]], Optional[str]]:
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            self.close_connection = True  # body length unknown -> cannot drain
            return None, "invalid Content-Length"
        if length <= 0:
            return None, "empty request body"
        if length > MAX_BODY_BYTES:
            self.close_connection = True  # refusing to read it -> cannot drain
            return None, "request body too large"
        try:
            raw = self.rfile.read(length)
            obj = json.loads(raw.decode("utf-8"))
        except (UnicodeDecodeError, json.JSONDecodeError) as exc:
            return None, f"invalid JSON: {exc}"
        except OSError as exc:
            return None, f"could not read body: {exc}"
        if not isinstance(obj, dict):
            return None, "body must be a JSON object"
        return obj, None

    def log_message(self, fmt: str, *args: Any) -> None:  # noqa: A003
        LOG.debug("%s - %s", self.address_string(), fmt % args)

    # -- routes ----------------------------------------------------------
    def do_GET(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        try:
            if path == "/healthz":
                self._send(200, self.sim.health())
            elif path == "/state":
                self._send(200, self.sim.state())
            elif path == "/model":
                self._send(200, self.sim.model())
            elif path == "/diagnostics":
                self._send(200, self.sim.diagnostics())
            elif path == "/breaker_mechanism":
                # Deliberately NOT part of /state: the protection module polls
                # /state, and a relay must not be able to read whether a
                # breaker will actually operate. It can only infer that from
                # the current it asked to be interrupted.
                self._send(200, self.sim.breaker_mechanisms())
            elif path == "/":
                self._send(200, {
                    "service": "powershield-electrical",
                    "simulation_only": True,
                    "endpoints": ["/healthz", "/state", "/model", "/diagnostics",
                                  "/breaker_mechanism", "POST /breaker",
                                  "POST /fault", "POST /breaker_mechanism",
                                  "POST /reset"],
                })
            else:
                self._send(404, {"ok": False, "error": "not found"})
        except Exception:
            LOG.error("GET %s failed:\n%s", path, traceback.format_exc())
            self._send(500, {"ok": False, "error": "internal error"})

    def do_POST(self) -> None:  # noqa: N802
        path = self.path.split("?", 1)[0].rstrip("/") or "/"
        try:
            if path == "/reset":
                # /reset takes no body, but any bytes a client did send must be
                # drained: this is a keep-alive HTTP/1.1 connection and leftover
                # body would be parsed as the next request.
                self._drain_body()
                result = self.sim.queue_reset()
                self._send(result.pop("status", 200), result)
                return
            body, err = self._read_json()
            if path == "/breaker":
                self._post_breaker(body, err)
            elif path == "/fault":
                self._post_fault(body, err)
            elif path == "/breaker_mechanism":
                self._post_breaker_mechanism(body, err)
            else:
                self._send(404, {"ok": False, "error": "not found"})
        except Exception:
            LOG.error("POST %s failed:\n%s", path, traceback.format_exc())
            self._send(500, {"ok": False, "error": "internal error"})

    def _post_breaker(self, body: Optional[Dict[str, Any]],
                      err: Optional[str]) -> None:
        if err or body is None:
            self._send(400, {"ok": False, "error": err or "missing body"})
            return
        name = body.get("name")
        if not isinstance(name, str) or not name:
            self._send(400, {"ok": False, "error": "'name' must be a string"})
            return
        closed = body.get("closed")
        if not isinstance(closed, bool):
            self._send(400, {"ok": False, "error": "'closed' must be a boolean"})
            return
        source = body.get("source")
        source = source if isinstance(source, str) and source else "manual"
        reason = body.get("reason")
        reason = reason if isinstance(reason, str) else ""
        result = self.sim.queue_breaker(name, closed, source[:64], reason[:512])
        status = result.pop("status", 200)
        self._send(status, result)

    def _post_breaker_mechanism(self, body: Optional[Dict[str, Any]],
                                err: Optional[str]) -> None:
        if err or body is None:
            self._send(400, {"ok": False, "error": err or "missing body"})
            return
        name = body.get("name")
        if not isinstance(name, str) or not name:
            self._send(400, {"ok": False, "error": "'name' must be a string"})
            return
        operable = body.get("operable")
        if not isinstance(operable, bool):
            self._send(400, {"ok": False, "error": "'operable' must be a boolean"})
            return
        result = self.sim.set_breaker_operable(name, operable)
        self._send(result.pop("status", 200), result)

    def _post_fault(self, body: Optional[Dict[str, Any]],
                    err: Optional[str]) -> None:
        if err or body is None:
            self._send(400, {"ok": False, "error": err or "missing body"})
            return
        bus = body.get("bus")
        if not isinstance(bus, str) or not bus:
            self._send(400, {"ok": False, "error": "'bus' must be a string"})
            return
        ftype = body.get("type", "3ph")
        if not isinstance(ftype, str):
            self._send(400, {"ok": False, "error": "'type' must be a string"})
            return
        try:
            duration_s = float(body.get("duration_s", 2.0))
        except (TypeError, ValueError):
            self._send(400, {"ok": False, "error": "'duration_s' must be a number"})
            return
        if not math.isfinite(duration_s) or duration_s <= 0:
            self._send(400, {"ok": False, "error": "'duration_s' must be > 0"})
            return
        r_factor = body.get("r_factor")
        z_ohm = body.get("z_ohm")
        try:
            r_factor = float(r_factor) if r_factor is not None else None
            z_ohm = float(z_ohm) if z_ohm is not None else None
        except (TypeError, ValueError):
            self._send(400, {"ok": False,
                             "error": "'r_factor'/'z_ohm' must be numbers"})
            return
        result = self.sim.inject_fault(bus, ftype, duration_s, r_factor, z_ohm)
        status = result.pop("status", 200)
        self._send(status, result)


# ---------------------------------------------------------------------------
# main
# ---------------------------------------------------------------------------


def main() -> int:
    cfg = Config()
    logging.basicConfig(
        level=getattr(logging, cfg.log_level.upper(), logging.INFO),
        format="%(asctime)s %(levelname)-7s %(name)s %(message)s",
        stream=sys.stdout,
    )
    LOG.info("PowerShield OT electrical simulation -- SIMULATION ONLY, "
             "no real plant connection, no security logic in this module")
    LOG.info("pandapower %s | tick=%.2f Hz | listen %s:%d", pp.__version__,
             cfg.tick_hz, cfg.host, cfg.port)

    emitter = emitter_from_env()
    emitter.start()
    sim = Simulator(cfg, emitter)
    sim.prime()
    sim.start()

    Handler.sim = sim
    httpd = ThreadingHTTPServer((cfg.host, cfg.port), Handler)
    httpd.daemon_threads = True

    def shutdown(signum: int, _frame: Any) -> None:
        LOG.info("signal %s received, shutting down", signum)
        sim.stop()
        emitter.stop()
        threading.Thread(target=httpd.shutdown, daemon=True).start()

    for sig in (signal.SIGINT, signal.SIGTERM):
        try:
            signal.signal(sig, shutdown)
        except (ValueError, OSError):  # pragma: no cover - non-main thread
            pass

    LOG.info("serving on http://%s:%d", cfg.host, cfg.port)
    try:
        httpd.serve_forever(poll_interval=0.25)
    finally:
        httpd.server_close()
        sim.stop()
        emitter.stop()
    LOG.info("stopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
