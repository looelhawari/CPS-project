#!/usr/bin/env python3
"""PowerShield OT — GOOSE monitor (IEC 61850-based simulation).

Subscribes to every protection IED's trip-signalling GOOSE on the process bus,
decodes each frame, and emits protocol-observability events to the shared
evidence volume. This is the station bus's passive monitor — a bay-controller /
SIEM sensor. It makes NO control decision and sends NO frame; it only listens.

What it watches for (the substrate for directive §13-06 GOOSE anomaly and §13-09
alarm/suppression gaps):

  * goose_subscribed      first frame seen for a known publisher
  * goose_state_change    observed stNum increment (a trip asserted/cleared)
  * goose_replay_suspected stNum went BACKWARDS, or a (stNum,sqNum) pair repeated
                           -> classic replay/spoof signature
  * goose_confrev_mismatch confRev != the configured revision -> tampered config
  * goose_liveness_lost    no frame within ~3x TimeAllowedToLive -> publisher
                           silenced (suppression / DoS / cut link)
  * goose_liveness_restored

Requires CAP_NET_RAW (raw AF_PACKET socket). Reuses the exact IED GOOSE identity
map from ied_station, so monitor and publisher can never drift apart.

This is an IEC 61850-based simulation; not conformance tested.
"""
from __future__ import annotations

import os
import signal
import sys
import threading
import time

import pyiec61850 as iec

from ied_station import GOOSE_CONF_REV, specs_from_env
from psied_events import SEV_INFO, SEV_NOTICE, SEV_WARNING, emitter_from_env, make_event

RUNNING = True
LOG_PREFIX = "ps.goose-mon"


def log(msg: str) -> None:
    print(f"{LOG_PREFIX} {msg}", flush=True)


def _stop(signum, frame):  # noqa: ARG001
    global RUNNING
    RUNNING = False


class Monitor:
    def __init__(self):
        self.iface = os.environ.get("PS_GOOSE_IFACE", "eth0")
        self.zone = os.environ.get("PS_ZONE", "D")[:8]
        self.ttl_ms = int(os.environ.get("PS_GOOSE_TTL_MS", "3000"))
        # Liveness: miss this many TTLs in a row -> publisher considered silent.
        self.liveness_factor = float(os.environ.get("PS_GOOSE_LIVENESS_FACTOR", "3"))
        self.emitter = emitter_from_env()
        self.specs = specs_from_env()
        self.by_gocb = {s.gocbref: s for s in self.specs}
        self.lock = threading.Lock()
        # per-gocbref runtime state
        self.state: dict[str, dict] = {}

    # -- frame handling (receiver thread) ----------------------------------
    def on_frame(self, sub) -> None:
        gocb = iec.GooseSubscriber_getGoCbRef(sub)
        spec = self.by_gocb.get(gocb)
        if spec is None:
            # A GOOSE whose goCbRef is not one we published. With per-publisher
            # subscribers this is rarely delivered, but if it is, it is exactly
            # the "unexpected publisher" signal §13-06 cares about.
            self.emitter.emit(make_event(
                "goose_unknown_publisher", "goose-monitor",
                {"gocbref": gocb, "stNum": iec.GooseSubscriber_getStNum(sub),
                 "appid_expected": None},
                source_id="goose-monitor", category="protocol",
                outcome="failure", severity=SEV_WARNING, zone=self.zone))
            return
        stnum = int(iec.GooseSubscriber_getStNum(sub))
        sqnum = int(iec.GooseSubscriber_getSqNum(sub))
        confrev = int(iec.GooseSubscriber_getConfRev(sub))
        valid = bool(iec.GooseSubscriber_isValid(sub))
        now = time.monotonic()
        asset = spec.asset_id

        with self.lock:
            st = self.state.get(gocb)
            first = st is None
            if first:
                st = {"stNum": None, "sqNum": None, "seen_pairs": set(),
                      "last_seen": now, "alive": True, "frames": 0}
                self.state[gocb] = st
            prev_stnum = st["stNum"]
            st["last_seen"] = now
            st["frames"] += 1
            st["alive"] = True

            events = []
            if first:
                events.append(("goose_subscribed", SEV_INFO, "success", {
                    "gocbref": gocb, "appid": spec.appid, "stNum": stnum,
                    "confRev": confrev, "valid": valid}))

            # confRev tamper check
            if confrev != GOOSE_CONF_REV:
                events.append(("goose_confrev_mismatch", SEV_WARNING, "failure", {
                    "gocbref": gocb, "confRev_seen": confrev,
                    "confRev_expected": GOOSE_CONF_REV}))

            # replay / spoof: stNum must be monotonic non-decreasing; a repeated
            # (stNum,sqNum) pair means the same frame was seen twice.
            pair = (stnum, sqnum)
            if prev_stnum is not None and stnum < prev_stnum:
                events.append(("goose_replay_suspected", SEV_WARNING, "failure", {
                    "gocbref": gocb, "stNum_seen": stnum, "stNum_prev": prev_stnum,
                    "reason": "stNum decreased"}))
            elif pair in st["seen_pairs"]:
                events.append(("goose_replay_suspected", SEV_WARNING, "failure", {
                    "gocbref": gocb, "stNum": stnum, "sqNum": sqnum,
                    "reason": "duplicate (stNum,sqNum)"}))
            elif prev_stnum is not None and stnum > prev_stnum:
                events.append(("goose_state_change", SEV_NOTICE, "success", {
                    "gocbref": gocb, "stNum": stnum, "stNum_prev": prev_stnum,
                    "payload": self._decode(sub)}))

            st["stNum"] = stnum
            st["sqNum"] = sqnum
            # bound the replay-detection memory
            st["seen_pairs"].add(pair)
            if len(st["seen_pairs"]) > 256:
                st["seen_pairs"] = set(list(st["seen_pairs"])[-128:])

        for action, sev, outcome, detail in events:
            self.emitter.emit(make_event(
                action, asset, detail, source_id=asset, category="protocol",
                outcome=outcome, severity=sev, zone=self.zone,
                target={"asset_id": spec.breaker, "logical_device": f"{spec.ied_name}PROT",
                        "logical_node": "PTOC1", "data_object": "Op"}))

    def _decode(self, sub) -> list:
        vals = iec.GooseSubscriber_getDataSetValues(sub)
        out = []
        if vals is None:
            return out
        try:
            for i in range(iec.MmsValue_getArraySize(vals)):
                el = iec.MmsValue_getElement(vals, i)
                t = iec.MmsValue_getTypeString(el)
                if t == "boolean":
                    out.append(bool(iec.MmsValue_getBoolean(el)))
                elif t in ("integer", "unsigned"):
                    out.append(int(iec.MmsValue_toInt32(el)))
                else:
                    out.append(f"<{t}>")
        except Exception:
            pass
        return out

    # -- liveness loop (own thread) ----------------------------------------
    def check_liveness(self) -> None:
        budget = (self.ttl_ms / 1000.0) * self.liveness_factor
        now = time.monotonic()
        with self.lock:
            for gocb, st in self.state.items():
                spec = self.by_gocb.get(gocb)
                if spec is None:
                    continue
                age = now - st["last_seen"]
                if st["alive"] and age > budget:
                    st["alive"] = False
                    self.emitter.emit(make_event(
                        "goose_liveness_lost", spec.asset_id,
                        {"gocbref": gocb, "silent_for_s": round(age, 1),
                         "budget_s": round(budget, 1)},
                        source_id=spec.asset_id, category="protocol",
                        outcome="failure", severity=SEV_WARNING, zone=self.zone,
                        target={"asset_id": spec.breaker,
                                "logical_device": f"{spec.ied_name}PROT"}))


# Module-level handler: libIEC61850 calls trigger() on its receiver thread.
MON: Monitor | None = None


class GooseFrameHandler(iec.GooseHandler):
    def __init__(self):
        iec.GooseHandler.__init__(self)

    def trigger(self):
        try:
            if MON is not None:
                MON.on_frame(self._libiec61850_goose_subscriber)
        except Exception as exc:  # never raise into the C callback
            log(f"handler error: {exc}")


def main() -> int:
    global MON
    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    MON = Monitor()
    log(f"starting: iface={MON.iface} ieds={[s.asset_id for s in MON.specs]} "
        f"sink={MON.emitter.sink_path}")

    receiver = iec.GooseReceiver_create()
    iec.GooseReceiver_setInterfaceId(receiver, MON.iface)
    handlers = []  # keep refs alive
    for spec in MON.specs:
        sub = iec.GooseSubscriber_create(spec.gocbref, None)
        iec.GooseSubscriber_setAppId(sub, spec.appid)
        wrapped = iec.GooseSubscriberForPython()
        wrapped.setLibiec61850GooseSubscriber(sub)
        h = GooseFrameHandler()
        h.thisown = 0
        wrapped.setEventHandler(h)
        if not wrapped.subscribe():
            log(f"WARNING: subscribe failed for {spec.gocbref}")
        iec.GooseReceiver_addSubscriber(receiver, sub)
        handlers.append((wrapped, h))

    iec.GooseReceiver_start(receiver)
    if not iec.GooseReceiver_isRunning(receiver):
        log(f"FATAL: GooseReceiver could not start on {MON.iface} "
            f"(CAP_NET_RAW missing, or iface absent)")
        iec.GooseReceiver_destroy(receiver)
        return 1
    log(f"receiver up on {MON.iface}, subscribed to {len(MON.specs)} publishers")

    last_stats = 0.0
    while RUNNING:
        MON.check_liveness()
        now = time.monotonic()
        if now - last_stats > 30:
            with MON.lock:
                frames = {MON.by_gocb[g].asset_id: s["frames"]
                          for g, s in MON.state.items()}
            log(f"frames so far: {frames}")
            last_stats = now
        time.sleep(1.0)

    iec.GooseReceiver_stop(receiver)
    iec.GooseReceiver_destroy(receiver)
    log("stopped")
    return 0


if __name__ == "__main__":
    sys.exit(main())
