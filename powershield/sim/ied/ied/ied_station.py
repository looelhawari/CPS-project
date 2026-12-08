#!/usr/bin/env python3
"""PowerShield OT — station IED service (IEC 61850-based simulation).

Runs one MMS server per protection IED of the simulated 110/20 kV substation,
each on its own TCP port, with a data model DRIVEN BY LIVE TWIN STATE. This is
the Phase 4 "Substation Automation Simulation" layer (directive §4.2) built on
the de-risked spike (docs/powershield/SPIKE_iec61850.md).

  per IED (<name>PROT logical device):
    MMXU1.TotW.mag.f   (MX)  active power, derived from the feeder current
    MMXU1.A.phsA.cVal  (MX)  phase-A current magnitude in A, from twin i_ka
    MMXU1.PhV.phsA     (MX)  phase-A voltage, from the bus vm_pu
    CSWI1.Pos          (CO/ST) controllable breaker position
    PTOC1.Str.stVal    (ST)  protection pickup flag, from the protection module
    PTOC1.Op.general   (ST)  protection operate (trip) flag
    LLN0 NamePlate            device identity (vendor/model) metadata

WHO IS THE AUTHORITY. The electrical twin is the single source of truth. An MMS
Operate on CSWI1.Pos is FORWARDED to the twin's /breaker endpoint with a clear
`source` label; the IED does not decide anything about the process itself. This
is the legitimate SCADA/HMI control path — and precisely the surface the §13-05
"unauthorized MMS control" scenario attacks, which the process-aware detector
then catches (a breaker opening with no electrical cause).

HARD CONSTRAINTS honoured: this module contains NO protection logic (constraint
4 — that lives in the protection module) and NO security decision logic
(constraint 6). It never operates a breaker on its own initiative (constraint 5):
it only relays an explicit external Operate to the twin and reflects the twin's
state back. MMS is not published to the host (constraint 7); ports are internal
to the process-bus network.

This is an IEC 61850-BASED SIMULATION. It is NOT conformance tested and must
never be described as IEC 61850 conformant.
"""
from __future__ import annotations

import json
import os
import signal
import sys
import threading
import time
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pyiec61850 as iec

from psied_events import (SEV_INFO, SEV_NOTICE, SEV_WARNING, emitter_from_env,
                          make_event)

RUNNING = True
LOG_PREFIX = "ps.ied"


def log(msg: str) -> None:
    print(f"{LOG_PREFIX} {msg}", flush=True)


def _stop(signum, frame):  # noqa: ARG001
    global RUNNING
    RUNNING = False


# --------------------------------------------------------------------------
# Device inventory. Each IED has the identity the directive §4.2 asks for:
# unique asset id, device name, role, network location (host:port), protocol
# capabilities and the process element it represents.
# --------------------------------------------------------------------------
class IedSpec:
    def __init__(self, asset_id, ied_name, port, breaker, bus, role, feeder):
        self.asset_id = asset_id      # platform inventory id, e.g. IED_F1_PROT
        self.ied_name = ied_name      # MMS IED name, LD becomes <ied_name>PROT
        self.port = port
        self.breaker = breaker        # twin breaker this IED's CSWI controls
        self.bus = bus                # twin bus this IED measures
        self.role = role
        self.feeder = feeder
        # GOOSE identity, filled by _assign_goose().
        self.goose_index = 0
        self.appid = 0
        self.gocbref = ""
        self.dataset_ref = ""


# GOOSE addressing. Each IED gets a deterministic APPID and multicast MAC (last
# octet = index) so the monitor and any analyst can map a frame to an IED. These
# are the identities a GOOSE anomaly detector keys on (directive §13-06).
GOOSE_APPID_BASE = 0x1000     # 4096; IED i -> 0x1000 + i
GOOSE_CONF_REV = 1


def _assign_goose(specs: list[IedSpec]) -> list[IedSpec]:
    for idx, s in enumerate(specs, start=1):
        s.goose_index = idx
        s.appid = GOOSE_APPID_BASE + idx
        s.gocbref = f"{s.ied_name}PROT/LLN0$GO$gcbTrip"
        s.dataset_ref = f"{s.ied_name}PROT/LLN0$TripDataSet"
    return specs


def default_specs() -> list[IedSpec]:
    specs = [
        IedSpec(f"IED_F{i}_PROT", f"PSF{i}", 10200 + i, f"CB_F{i}", "BB_20",
                "feeder_protection", f"F{i}")
        for i in range(1, 5)
    ]
    specs.append(IedSpec("IED_T1_PROT", "PST1", 10205, "CB_T1", "BB_20",
                         "transformer_protection", None))
    return _assign_goose(specs)


def specs_from_env() -> list[IedSpec]:
    """Allow an override via PS_IED_SPECS (JSON list); else the default scheme."""
    raw = os.environ.get("PS_IED_SPECS")
    if not raw:
        return default_specs()
    out = []
    for d in json.loads(raw):
        out.append(IedSpec(d["asset_id"], d["ied_name"], int(d["port"]),
                           d["breaker"], d["bus"], d.get("role", "ied"),
                           d.get("feeder")))
    return _assign_goose(out)


# --------------------------------------------------------------------------
# One simulated IED: an MMS server whose model mirrors one protection device.
# --------------------------------------------------------------------------
class BreakerControlHandler(iec.ControlHandlerForPython):
    """Forwards an MMS Operate on CSWI1.Pos to the twin. Never raises into C."""

    def __init__(self, ied: "SimulatedIED"):
        iec.ControlHandlerForPython.__init__(self)
        self.ied = ied

    def trigger(self):
        try:
            val = bool(iec.MmsValue_getBoolean(self._libiec61850_mms_value))
            test = bool(self._libiec61850_test)
            ok = self.ied.on_control_operate(val, test)
            self._libiec61850_control_handler_result = (
                iec.CONTROL_RESULT_OK if ok else iec.CONTROL_RESULT_FAILED)
        except Exception as exc:  # pragma: no cover - defensive
            log(f"[{self.ied.spec.asset_id}] control handler error: {exc}")
            self._libiec61850_control_handler_result = iec.CONTROL_RESULT_FAILED


class SimulatedIED:
    def __init__(self, spec: IedSpec, twin_url: str, emitter, zone: str,
                 goose_iface: str | None = None):
        self.spec = spec
        self.twin_url = twin_url.rstrip("/")
        self.emitter = emitter
        self.zone = zone[:8]
        self.ld = f"{spec.ied_name}PROT"
        self._last_closed: bool | None = None
        # GOOSE publishing state (set up in init_goose when an iface is given).
        self.goose_iface = goose_iface
        self.gpub = None
        self._goose_ds = None
        self._goose_trip = None
        self._goose_pos = None
        self._goose_amp = None
        self._goose_last_trip: bool | None = None
        self._goose_last_pos: bool | None = None
        self._goose_frames = 0

        self.model = iec.IedModel_create(spec.ied_name)
        ld = iec.LogicalDevice_create("PROT", self.model)
        lln0 = iec.LogicalNode_create("LLN0", ld)
        # Device identity (NamePlate) so the IED advertises what it is. CDC_LPL
        # is not wrapped in every build of the SWIG bindings; the identity is
        # also carried in the emitted ied_online event, so a missing wrapper is
        # not fatal.
        try:
            iec.CDC_LPL_create("NamePlate", iec.toModelNode(lln0), 0)
        except AttributeError:
            log(f"[{spec.asset_id}] note: CDC_LPL not in bindings; NamePlate omitted")

        # Measurements are modelled as SIMPLE measured values (CDC_MV, data
        # attribute path .mag.f) -- the pattern proven in the spike. This is a
        # deliberate simplification: the standard MMXU.A is a WYE of complex
        # measured values (CMV, .cVal.mag.f). We represent magnitudes only. This
        # is documented, not presented as standards-complete (directive §4.2).
        mmxu1 = iec.LogicalNode_create("MMXU1", ld)
        iec.CDC_MV_create("TotW", iec.toModelNode(mmxu1), iec.CDC_OPTION_INST_MAG, False)
        iec.CDC_MV_create("A", iec.toModelNode(mmxu1), iec.CDC_OPTION_INST_MAG, False)
        iec.CDC_MV_create("PhV", iec.toModelNode(mmxu1), iec.CDC_OPTION_INST_MAG, False)

        cswi1 = iec.LogicalNode_create("CSWI1", ld)
        iec.CDC_SPC_create("Pos", iec.toModelNode(cswi1), 0,
                           iec.CDC_CTL_MODEL_DIRECT_NORMAL)

        ptoc1 = iec.LogicalNode_create("PTOC1", ld)
        iec.CDC_SPS_create("Str", iec.toModelNode(ptoc1), 0)
        iec.CDC_SPS_create("Op", iec.toModelNode(ptoc1), 0)

        self.server = iec.IedServer_create(self.model)

        self.da_totw = self._da(f"{self.ld}/MMXU1.TotW.mag.f")
        self.da_amp = self._da(f"{self.ld}/MMXU1.A.mag.f")
        self.da_vol = self._da(f"{self.ld}/MMXU1.PhV.mag.f")
        self.da_pos = self._da(f"{self.ld}/CSWI1.Pos.stVal")
        self.da_str = self._da(f"{self.ld}/PTOC1.Str.stVal")
        self.da_op = self._da(f"{self.ld}/PTOC1.Op.stVal")

        pos_obj = iec.toDataObject(
            iec.IedModel_getModelNodeByObjectReference(self.model, f"{self.ld}/CSWI1.Pos"))
        self.ctl_sub = iec.ControlSubscriberForPython()
        self.ctl_sub.setIedServer(self.server)
        self.ctl_sub.setControlObject(pos_obj)
        self.ctl_handler = BreakerControlHandler(self)
        self.ctl_handler.thisown = 0
        self.ctl_sub.setControlHandler(self.ctl_handler)
        if not self.ctl_sub.subscribe():
            log(f"[{spec.asset_id}] WARNING: control subscription failed")

    def _da(self, ref: str):
        node = iec.IedModel_getModelNodeByObjectReference(self.model, ref)
        if node is None:
            raise RuntimeError(f"model node not found: {ref}")
        return iec.toDataAttribute(node)

    # -- GOOSE publishing --------------------------------------------------
    def init_goose(self) -> None:
        """Create this IED's GOOSE publisher. Needs CAP_NET_RAW on the container.

        Trip-signalling GOOSE: a protection IED multicasts its trip/position so a
        bay controller (here, the monitor) hears it in milliseconds. stNum is
        bumped by the application on a state change, sqNum on each
        retransmission — getting that right is exactly what a GOOSE replay/spoof
        detector checks, so the sim must be correct about it.
        """
        if not self.goose_iface:
            return
        params = iec.CommParameters()
        params.appId = self.spec.appid
        params.vlanId = 0
        params.vlanPriority = 4
        last = self.spec.goose_index & 0xFF
        iec.CommParameters_setDstAddress(params, 0x01, 0x0C, 0xCD, 0x01, 0x00, last)
        pub = iec.GoosePublisher_create(params, self.goose_iface)
        if pub is None:
            log(f"[{self.spec.asset_id}] WARNING: GoosePublisher_create failed "
                f"(missing CAP_NET_RAW or iface {self.goose_iface}?) — GOOSE off")
            return
        iec.GoosePublisher_setGoCbRef(pub, self.spec.gocbref)
        iec.GoosePublisher_setConfRev(pub, GOOSE_CONF_REV)
        iec.GoosePublisher_setDataSetRef(pub, self.spec.dataset_ref)
        iec.GoosePublisher_setTimeAllowedToLive(pub, 3000)  # 3 s TTL
        self._goose_trip = iec.MmsValue_newBoolean(False)
        self._goose_pos = iec.MmsValue_newBoolean(True)
        # Current carried as integer amps, using only MmsValue constructors the
        # spike proved (boolean + int32), to avoid a float-binding surprise.
        self._goose_amp = iec.MmsValue_newIntegerFromInt32(0)
        ds = iec.LinkedList_create()
        iec.LinkedList_add(ds, self._goose_trip)
        iec.LinkedList_add(ds, self._goose_pos)
        iec.LinkedList_add(ds, self._goose_amp)
        self._goose_ds = ds
        self.gpub = pub
        log(f"[{self.spec.asset_id}] GOOSE publisher up: appId={self.spec.appid} "
            f"gocbRef={self.spec.gocbref} dst=01:0c:cd:01:00:{last:02x}")
        self.emitter.emit(make_event(
            "goose_publisher_online", self.spec.asset_id,
            {"appid": self.spec.appid, "gocbref": self.spec.gocbref,
             "dataset": self.spec.dataset_ref, "conf_rev": GOOSE_CONF_REV,
             "ttl_ms": 3000, "iface": self.goose_iface},
            source_id=self.spec.asset_id, category="protocol",
            severity=SEV_NOTICE, zone=self.zone,
            target={"asset_id": self.spec.breaker, "logical_device": self.ld}))

    def publish_goose(self, trip: bool, pos: bool, i_ka: float | None) -> None:
        if self.gpub is None:
            return
        changed = (trip != self._goose_last_trip) or (pos != self._goose_last_pos)
        iec.MmsValue_setBoolean(self._goose_trip, trip)
        iec.MmsValue_setBoolean(self._goose_pos, pos)
        iec.MmsValue_setInt32(self._goose_amp, int(round((i_ka or 0.0) * 1000)))
        if changed and self._goose_last_trip is not None:
            # State change: bump stNum (sqNum resets to 0 inside libIEC61850).
            iec.GoosePublisher_increaseStNum(self.gpub)
            self.emitter.emit(make_event(
                "goose_state_change", self.spec.asset_id,
                {"trip": trip, "pos_closed": pos, "appid": self.spec.appid,
                 "gocbref": self.spec.gocbref},
                source_id=self.spec.asset_id, category="protocol",
                severity=SEV_NOTICE, zone=self.zone,
                process_context={"breaker": self.spec.breaker, "trip": trip},
                target={"asset_id": self.spec.breaker, "logical_device": self.ld,
                        "logical_node": "PTOC1", "data_object": "Op"}))
        iec.GoosePublisher_publish(self.gpub, self._goose_ds)
        self._goose_frames += 1
        self._goose_last_trip = trip
        self._goose_last_pos = pos

    # -- lifecycle ---------------------------------------------------------
    def start(self) -> None:
        iec.IedServer_start(self.server, self.spec.port)
        if not iec.IedServer_isRunning(self.server):
            raise RuntimeError(f"IedServer failed to start on port {self.spec.port}")
        log(f"[{self.spec.asset_id}] MMS listening TCP {self.spec.port} "
            f"LD={self.ld} role={self.spec.role} breaker={self.spec.breaker}")
        self.emitter.emit(make_event(
            "ied_online", self.spec.asset_id,
            {"ied_name": self.spec.ied_name, "ld": self.ld, "port": self.spec.port,
             "role": self.spec.role, "breaker": self.spec.breaker, "bus": self.spec.bus,
             "protocols": ["MMS/TCP-102-sim"], "model": "PowerShield-IED-sim"},
            source_id=self.spec.asset_id, category="protocol",
            severity=SEV_NOTICE, zone=self.zone,
            target={"asset_id": self.spec.breaker, "logical_device": self.ld,
                    "port": self.spec.port}))

    def stop(self) -> None:
        try:
            if self.gpub is not None:
                iec.GoosePublisher_destroy(self.gpub)
            iec.IedServer_stop(self.server)
            iec.IedServer_destroy(self.server)
            iec.IedModel_destroy(self.model)
        except Exception:  # pragma: no cover
            pass

    # -- state reflection (gateway -> MMS) ---------------------------------
    def reflect(self, closed: bool | None, i_ka: float | None, v_pu: float | None,
                picked_up: bool, tripped: bool) -> None:
        iec.IedServer_lockDataModel(self.server)
        try:
            if closed is not None:
                iec.IedServer_updateBooleanAttributeValue(self.server, self.da_pos, closed)
            if i_ka is not None:
                amps = i_ka * 1000.0
                iec.IedServer_updateFloatAttributeValue(self.server, self.da_amp, amps)
                # Rough active-power proxy (20 kV phase-phase, unity-ish): P≈√3·U·I.
                iec.IedServer_updateFloatAttributeValue(
                    self.server, self.da_totw, 1.732 * 20000.0 * amps / 1e6)
            if v_pu is not None:
                iec.IedServer_updateFloatAttributeValue(
                    self.server, self.da_vol, v_pu * (20000.0 / 1.732))
            iec.IedServer_updateBooleanAttributeValue(self.server, self.da_str, picked_up)
            iec.IedServer_updateBooleanAttributeValue(self.server, self.da_op, tripped)
        finally:
            iec.IedServer_unlockDataModel(self.server)
        self._last_closed = closed

    # -- control (MMS -> twin) ---------------------------------------------
    def on_control_operate(self, ctl_val: bool, test: bool) -> bool:
        """Forward an MMS Operate to the twin. Returns True if accepted."""
        log(f"[{self.spec.asset_id}] MMS Operate CSWI1.Pos ctlVal={ctl_val} test={test}")
        if test:
            # A test-mode operate must not touch the process.
            self.emitter.emit(make_event(
                "mms_control_operate", self.spec.asset_id,
                {"ctlVal": ctl_val, "test": True, "forwarded": False,
                 "note": "test-mode operate not applied to the process"},
                source_id=self.spec.asset_id, category="protocol",
                outcome="success", severity=SEV_NOTICE,
                actor={"subject": "mms-client", "auth_method": "none-sim"},
                target={"asset_id": self.spec.breaker, "logical_device": self.ld,
                        "logical_node": "CSWI1", "data_object": "Pos"},
                zone=self.zone))
            return True
        ok = self._post_breaker(ctl_val)
        if ok:
            # Reflect immediately; the gateway keeps it in sync thereafter.
            iec.IedServer_lockDataModel(self.server)
            try:
                iec.IedServer_updateBooleanAttributeValue(self.server, self.da_pos, ctl_val)
            finally:
                iec.IedServer_unlockDataModel(self.server)
        self.emitter.emit(make_event(
            "mms_control_operate", self.spec.asset_id,
            {"ctlVal": ctl_val, "test": False, "forwarded": True, "accepted": ok,
             "control_model": "direct-with-normal-security"},
            source_id=self.spec.asset_id, category="protocol",
            outcome="success" if ok else "failure",
            severity=SEV_NOTICE if ok else SEV_WARNING,
            actor={"subject": "mms-client", "auth_method": "none-sim"},
            target={"asset_id": self.spec.breaker, "logical_device": self.ld,
                    "logical_node": "CSWI1", "data_object": "Pos"},
            zone=self.zone,
            process_context={"breaker": self.spec.breaker, "commanded_closed": ctl_val}))
        return ok

    def _post_breaker(self, closed: bool) -> bool:
        body = json.dumps({
            "name": self.spec.breaker, "closed": closed,
            "source": "mms-control",
            "reason": f"MMS Operate CSWI1.Pos via {self.spec.asset_id}",
        }).encode()
        req = urllib.request.Request(
            f"{self.twin_url}/breaker", data=body,
            headers={"Content-Type": "application/json"}, method="POST")
        try:
            with urllib.request.urlopen(req, timeout=5) as resp:
                return json.load(resp).get("ok", False)
        except Exception as exc:
            log(f"[{self.spec.asset_id}] breaker forward failed: {exc}")
            return False


# --------------------------------------------------------------------------
# Twin gateway: poll real state, drive every IED's MMS model.
# --------------------------------------------------------------------------
class Station:
    def __init__(self):
        self.twin_url = os.environ.get("PS_ELECTRICAL_URL", "http://10.10.5.10:9101").rstrip("/")
        self.prot_url = os.environ.get("PS_PROTECTION_URL", "http://10.10.5.11:9102").rstrip("/")
        self.zone = os.environ.get("PS_ZONE", "D-substation-automation")
        # GOOSE publishing is opt-in (needs CAP_NET_RAW). When off, the MMS leg
        # still runs exactly as before.
        self.goose_iface = (os.environ.get("PS_GOOSE_IFACE", "").strip() or None
                            if os.environ.get("PS_IED_GOOSE", "0") == "1" else None)
        self.poll_s = float(os.environ.get("PS_IED_POLL_S", "1.0"))
        self.heartbeat_s = float(os.environ.get("PS_IED_HEARTBEAT_S", "15.0"))
        self.emitter = emitter_from_env()
        self.specs = specs_from_env()
        self.ieds: dict[str, SimulatedIED] = {}
        self.twin_ok = False
        self.last_poll_ok = 0.0
        self._last_hb = 0.0

    def _get(self, url: str):
        try:
            with urllib.request.urlopen(url, timeout=5) as resp:
                return json.load(resp)
        except Exception:
            return None

    def start_all(self) -> None:
        for spec in self.specs:
            ied = SimulatedIED(spec, self.twin_url, self.emitter, self.zone,
                               goose_iface=self.goose_iface)
            ied.start()
            ied.init_goose()
            self.ieds[spec.asset_id] = ied

    def poll_once(self) -> None:
        state = self._get(f"{self.twin_url}/state")
        prot = self._get(f"{self.prot_url}/state")
        if state is None:
            if self.twin_ok:
                self.emitter.emit(make_event(
                    "ied_twin_lost", "station",
                    {"twin_url": self.twin_url},
                    source_id="station", category="protocol",
                    outcome="failure", severity=SEV_WARNING, zone=self.zone))
            self.twin_ok = False
            return
        self.twin_ok = True
        self.last_poll_ok = time.monotonic()
        breakers = state.get("breakers") or {}
        buses = state.get("buses") or {}
        picked = set((prot or {}).get("protection_picked_up") or [])
        tripped = set((prot or {}).get("protection_tripped") or [])
        for spec in self.specs:
            br = breakers.get(spec.breaker) or {}
            bus = buses.get(spec.bus) or {}
            closed = br.get("closed")
            i_ka = br.get("i_ka")
            v_pu = bus.get("vm_pu")
            closed_b = bool(closed) if closed is not None else None
            i_ka_f = float(i_ka) if isinstance(i_ka, (int, float)) else None
            v_pu_f = float(v_pu) if isinstance(v_pu, (int, float)) else None
            is_tripped = spec.asset_id in tripped
            ied = self.ieds[spec.asset_id]
            ied.reflect(closed_b, i_ka_f, v_pu_f, spec.asset_id in picked, is_tripped)
            # Publish this IED's trip-signalling GOOSE every cycle (retransmit);
            # stNum bumps only when trip/position actually changes.
            ied.publish_goose(is_tripped, bool(closed) if closed is not None else True,
                              i_ka_f)

    def heartbeat(self) -> None:
        """Emit a per-IED heartbeat. A gap in these is what §13-09 keys on."""
        now = time.monotonic()
        if now - self._last_hb < self.heartbeat_s:
            return
        self._last_hb = now
        for spec in self.specs:
            self.emitter.emit(make_event(
                "ied_heartbeat", spec.asset_id,
                {"twin_ok": self.twin_ok, "role": spec.role},
                source_id=spec.asset_id, category="protocol",
                severity=SEV_INFO, zone=self.zone))

    def stop_all(self) -> None:
        for ied in self.ieds.values():
            ied.stop()


# --------------------------------------------------------------------------
# Health endpoint (internal only; never published to the host).
# --------------------------------------------------------------------------
def make_health_server(station: Station, port: int) -> ThreadingHTTPServer:
    class H(BaseHTTPRequestHandler):
        def log_message(self, *a):  # silence access log
            return

        def do_GET(self):  # noqa: N802
            if self.path.split("?")[0] not in ("/healthz", "/", "/status"):
                self.send_response(404); self.end_headers(); return
            age = (time.monotonic() - station.last_poll_ok) if station.last_poll_ok else None
            ok = station.twin_ok and bool(station.ieds)
            body = json.dumps({
                "ok": ok, "twin_ok": station.twin_ok,
                "ieds": [s.asset_id for s in station.specs],
                "last_poll_age_s": round(age, 2) if age is not None else None,
            }).encode()
            self.send_response(200 if ok else 503)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(body)))
            self.end_headers()
            self.wfile.write(body)

    return ThreadingHTTPServer(("0.0.0.0", port), H)


def main() -> int:
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    station = Station()
    log(f"station starting: twin={station.twin_url} prot={station.prot_url} "
        f"ieds={[s.asset_id for s in station.specs]} sink={station.emitter.sink_path}")
    station.start_all()

    health_port = int(os.environ.get("PS_IED_HEALTH_PORT", "9110"))
    httpd = make_health_server(station, health_port)
    threading.Thread(target=httpd.serve_forever, daemon=True).start()
    log(f"health endpoint on :{health_port}")

    while RUNNING:
        station.poll_once()
        station.heartbeat()
        time.sleep(station.poll_s)

    log("shutting down")
    httpd.shutdown()
    station.stop_all()
    return 0


if __name__ == "__main__":
    sys.exit(main())
