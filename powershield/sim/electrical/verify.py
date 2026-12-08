#!/usr/bin/env python3
"""
PowerShield OT -- electrical simulation: contract verification script.

Exercises every frozen HTTP endpoint against a running service and prints the
real responses, so the protection-relevant behaviour can be checked rather
than asserted. Standard library only -- no test framework, no extra packages,
so it runs inside the service container.

Usage:
    python verify.py [--base http://127.0.0.1:8080] [--sink-port 8098]

With --sink-port, a local HTTP sink is started first and every event the
service POSTs to it is printed at the end. Start the service with
PS_BACKEND_URL=http://<host>:<sink-port>/api/v1/events to capture events.
"""

from __future__ import annotations

import argparse
import json
import sys
import threading
import time
import urllib.error
import urllib.request
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from typing import Any, Dict, List, Optional, Tuple

FAILURES: List[str] = []
RECEIVED: List[Dict[str, Any]] = []


# ---------------------------------------------------------------------------
# tiny HTTP client
# ---------------------------------------------------------------------------


def call(base: str, method: str, path: str,
         body: Optional[Dict[str, Any]] = None) -> Tuple[int, Any]:
    data = json.dumps(body).encode() if body is not None else None
    req = urllib.request.Request(
        base + path, data=data, method=method,
        headers={"Content-Type": "application/json"} if data else {},
    )
    try:
        # Generous: /fault does a deep copy, an IEC 60909 calculation and up to
        # a few load flows, and this laptop runs ~17 other containers.
        with urllib.request.urlopen(req, timeout=60) as resp:
            return resp.status, json.loads(resp.read().decode())
    except urllib.error.HTTPError as exc:
        raw = exc.read().decode()
        try:
            return exc.code, json.loads(raw)
        except json.JSONDecodeError:
            return exc.code, raw


def check(label: str, condition: bool, detail: str = "") -> None:
    print(f"  [{'PASS' if condition else 'FAIL'}] {label}"
          + (f"  -- {detail}" if detail else ""))
    if not condition:
        FAILURES.append(label)


def section(title: str) -> None:
    print("\n" + "=" * 78)
    print(title)
    print("=" * 78)


def wait_tick(base: str, n: int = 2) -> Dict[str, Any]:
    """Wait until at least ``n`` further ticks have been computed."""
    _, h = call(base, "GET", "/healthz")
    start = h["tick"]
    deadline = time.time() + 20
    while time.time() < deadline:
        _, st = call(base, "GET", "/state")
        if st["tick"] >= start + n:
            return st
        time.sleep(0.15)
    raise TimeoutError("simulation did not advance")


def feeder_row(st: Dict[str, Any], name: str) -> str:
    f = st["feeders"][name]
    b = st["breakers"][f["breaker"]]
    return (f"  {name:3s} cb={f['breaker']:<9s} closed={str(b['closed']):<5s} "
            f"i={_f(f['i_ka'],5):>9s} kA  p={_f(f['p_mw']):>9s} MW  "
            f"load={_f(f['load_mw']):>8s} MW  v_remote={_f(f['v_pu_remote'],4):>7s} pu")


def _f(v: Any, nd: int = 4) -> str:
    return "null" if v is None else f"{v:.{nd}f}"


def dump_state(st: Dict[str, Any], title: str) -> None:
    print(f"\n-- {title} (tick={st['tick']} converged={st['converged']} "
          f"ts={st['ts']}) --")
    print("  buses:")
    for name, b in st["buses"].items():
        print(f"    {name:8s} vn={b['vn_kv']:6.1f} kV  vm={_f(b['vm_pu'],5):>8s} pu  "
              f"v={_f(b['v_kv'],3):>9s} kV  energized={b['energized']}")
    print("  feeders:")
    for name in st["feeders"]:
        print(feeder_row(st, name))
    print("  transformers:")
    for name, t in st["transformers"].items():
        print(f"    {name:3s} loading={_f(t['loading_percent'],2):>7s} %  "
              f"p_hv={_f(t['p_hv_mw']):>9s} MW  i_lv={_f(t['i_lv_ka'],5):>9s} kA")
    print("  incomer / coupler breakers:")
    for name, b in st["breakers"].items():
        if b["role"] != "feeder":
            print(f"    {name:9s} closed={str(b['closed']):<5s} "
                  f"i={_f(b['i_ka'],5):>9s} kA  p={_f(b['p_mw']):>9s} MW")
    print(f"  faults: {json.dumps(st['faults'])}")


# ---------------------------------------------------------------------------
# event sink
# ---------------------------------------------------------------------------


class SinkHandler(BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.1"

    def do_POST(self) -> None:  # noqa: N802
        n = int(self.headers.get("Content-Length") or 0)
        try:
            payload = json.loads(self.rfile.read(n).decode())
            RECEIVED.extend(payload.get("events", []))
        except Exception:
            pass
        self.send_response(202)
        self.send_header("Content-Length", "0")
        self.end_headers()

    def log_message(self, *_a: Any) -> None:  # noqa: A003
        pass


def start_sink(port: int) -> ThreadingHTTPServer:
    srv = ThreadingHTTPServer(("0.0.0.0", port), SinkHandler)
    srv.daemon_threads = True
    threading.Thread(target=srv.serve_forever, daemon=True).start()
    print(f"event sink listening on :{port}")
    return srv


# ---------------------------------------------------------------------------
# the verification run
# ---------------------------------------------------------------------------


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--base", default="http://127.0.0.1:8080")
    ap.add_argument("--sink-port", type=int, default=0)
    args = ap.parse_args()
    base = args.base.rstrip("/")

    if args.sink_port:
        start_sink(args.sink_port)

    section("1. GET /healthz")
    code, h = call(base, "GET", "/healthz")
    print(json.dumps(h))
    check("/healthz returns 200", code == 200)
    check("/healthz shape", set(h) == {"status", "tick", "converged"}, str(set(h)))
    check("status ok", h.get("status") == "ok")
    check("load flow converged", h.get("converged") is True)

    section("2. GET /model")
    code, m = call(base, "GET", "/model")
    check("/model returns 200", code == 200)
    print(f"  name                : {m['name']}")
    print(f"  pandapower          : {m['pandapower_version']}")
    print(f"  model class         : {m['model_class']}")
    print(f"  std types           : {json.dumps(m['std_types'])}")
    print(f"  ext grid            : {json.dumps(m['ext_grid'])}")
    print(f"  totals              : {json.dumps(m['totals'])}")
    print(f"  breaker names       : {m['breaker_names']}")
    for f in m["feeders"]:
        print(f"  feeder {f['name']}: cb={f['breaker']} {f['from_bus']}->{f['to_bus']} "
              f"{f['length_km']} km {f['std_type']} max_i={f['max_i_ka']} kA "
              f"load={f['load_mw']} MW / {f['load_mvar']} Mvar")
    for t in m["transformers"]:
        print(f"  trafo  {t['name']}: {t['std_type']} {t['sn_mva']} MVA "
              f"{t['vn_hv_kv']}/{t['vn_lv_kv']} kV vk={t['vk_percent']} % "
              f"breakers {t['hv_breaker']}/{t['lv_breaker']}")
    check("9 breakers exposed by name", len(m["breaker_names"]) == 9,
          str(len(m["breaker_names"])))
    check("4 feeders", m["totals"]["n_feeders"] == 4)
    check("bus-tie breaker present", "CB_TIE" in m["breaker_names"])
    check("simulation_only flag set", m["simulation_only"] is True)

    section("3. GET /state -- nominal")
    call(base, "POST", "/reset")
    nominal = wait_tick(base, 3)
    dump_state(nominal, "nominal state")
    check("all breakers closed", all(b["closed"] for b in nominal["breakers"].values()))
    check("no faults", nominal["faults"] == [])
    bb20 = nominal["buses"]["BB_20"]
    check("v_kv == vm_pu * vn_kv",
          abs(bb20["v_kv"] - bb20["vm_pu"] * bb20["vn_kv"]) < 1e-3,
          f"{bb20['v_kv']} vs {bb20['vm_pu'] * bb20['vn_kv']:.4f}")
    nom_f1 = nominal["feeders"]["F1"]["i_ka"]
    nom_t1 = nominal["breakers"]["CB_T1"]["i_ka"]
    check("F1 carries current", nom_f1 > 0.05, f"{nom_f1} kA")

    section("4. POST /fault -- 3-phase fault on the 20 kV busbar BB_20")
    code, fr = call(base, "POST", "/fault",
                    {"bus": "BB_20", "type": "3ph", "duration_s": 6.0})
    print(json.dumps(fr, indent=2))
    check("/fault returns 200", code == 200)
    check("i_ka computed by calc_sc", isinstance(fr.get("i_ka"), float)
          and fr["i_ka"] > 1.0, str(fr.get("i_ka")))
    faulted = wait_tick(base, 2)
    dump_state(faulted, "during the BB_20 busbar fault")
    f_f1 = faulted["feeders"]["F1"]["i_ka"]
    f_t1 = faulted["breakers"]["CB_T1"]["i_ka"]
    f_v = faulted["buses"]["BB_20"]["vm_pu"]
    print(f"\n  BB_20 busbar fault, measured in /state:")
    print(f"    CB_T1 (transformer incomer) {nom_t1:.5f} -> {f_t1:.5f} kA "
          f"= x{f_t1 / nom_t1:.1f}")
    print(f"    F1 feeder current           {nom_f1:.5f} -> {f_f1:.5f} kA "
          f"= x{f_f1 / nom_f1:.2f}")
    print(f"    BB_20 voltage               {nominal['buses']['BB_20']['vm_pu']:.4f}"
          f" -> {f_v:.4f} pu")
    check("fault is visible in /state faults[]",
          any(f["bus"] == "BB_20" for f in faulted["faults"]))
    check("transformer incomer current rises > 5x", f_t1 > 5 * nom_t1,
          f"x{f_t1 / nom_t1:.1f}")
    check("feeder current rises substantially (> 1.5x)", f_f1 > 1.5 * nom_f1,
          f"x{f_f1 / nom_f1:.2f}")
    check("busbar voltage collapses below 0.7 pu", f_v < 0.7, f"{f_v:.4f} pu")
    check("still converged during the fault", faulted["converged"] is True)

    section("5. fault auto-clears after duration_s")
    time.sleep(6.5)
    cleared = wait_tick(base, 2)
    print(f"  faults after expiry: {cleared['faults']}")
    print(f"  F1 current back to {cleared['feeders']['F1']['i_ka']:.5f} kA, "
          f"BB_20 {cleared['buses']['BB_20']['vm_pu']:.4f} pu")
    check("fault auto-cleared", cleared["faults"] == [])
    check("F1 current back to nominal",
          abs(cleared["feeders"]["F1"]["i_ka"] - nom_f1) < 0.005)

    section("6. POST /fault -- 3-phase fault at the far end of feeder F1")
    code, fr2 = call(base, "POST", "/fault",
                     {"bus": "BUS_F1", "type": "3ph", "duration_s": 5.0})
    print(json.dumps(fr2, indent=2))
    ff = wait_tick(base, 2)
    print(feeder_row(ff, "F1"))
    print(feeder_row(ff, "F2"))
    ff_f1 = ff["feeders"]["F1"]["i_ka"]
    print(f"\n  F1 feeder current {nom_f1:.5f} -> {ff_f1:.5f} kA = x{ff_f1 / nom_f1:.1f}"
          f"   (feeder max_i_ka = {ff['feeders']['F1']['max_i_ka']} kA)")
    check("feeder fault drives the feeder breaker current > 10x nominal",
          ff_f1 > 10 * nom_f1, f"x{ff_f1 / nom_f1:.1f}")

    section("7. POST /breaker -- trip CB_F1 while the F1 fault is live")
    code, br = call(base, "POST", "/breaker",
                    {"name": "CB_F1", "closed": False, "source": "protection",
                     "reason": "ANSI 50 instantaneous overcurrent, I>10xIn"})
    print(json.dumps(br))
    check("/breaker returns 200", code == 200)
    check("/breaker response shape",
          set(br) == {"ok", "name", "closed", "applied_tick"}, str(set(br)))
    tripped = wait_tick(base, 3)
    dump_state(tripped, "after CB_F1 tripped (fault still on the F1 cable)")
    print("\n  selectivity check:")
    print(f"    F1 current {ff_f1:.5f} -> {_f(tripped['feeders']['F1']['i_ka'],5)} kA, "
          f"load {_f(tripped['feeders']['F1']['load_mw'])} MW")
    for other in ("F2", "F3", "F4"):
        of = tripped["feeders"][other]
        print(f"    {other} still energized={of['energized']} "
              f"i={_f(of['i_ka'],5)} kA load={_f(of['load_mw'])} MW")
    check("CB_F1 reported open", tripped["breakers"]["CB_F1"]["closed"] is False)
    check("F1 current is zero/null", tripped["feeders"]["F1"]["i_ka"] in (0.0, None))
    check("F1 power is zero/null", tripped["feeders"]["F1"]["p_mw"] in (0.0, None))
    check("F1 load dropped", tripped["feeders"]["F1"]["load_mw"] in (0.0, None))
    check("F1 remote bus de-energized",
          tripped["buses"]["BUS_F1"]["energized"] is False)
    check("rest of the substation stays energized",
          all(tripped["feeders"][f]["energized"] and tripped["feeders"][f]["i_ka"] > 0.0
              for f in ("F2", "F3", "F4")))
    check("20 kV busbar stays energized",
          tripped["buses"]["BB_20"]["energized"] is True
          and tripped["buses"]["BB_20"]["vm_pu"] > 0.9,
          f"{_f(tripped['buses']['BB_20']['vm_pu'],4)} pu")
    check("transformers still loaded",
          all(t["loading_percent"] > 1.0 for t in tripped["transformers"].values()))
    check("still converged", tripped["converged"] is True)

    section("8. POST /breaker -- reclose, unknown name, bad body")
    code, br = call(base, "POST", "/breaker",
                    {"name": "CB_F1", "closed": True, "source": "scada",
                     "reason": "manual reclose after fault clearance"})
    print(f"  reclose -> {code} {json.dumps(br)}")
    reclosed = wait_tick(base, 3)
    print(f"  F1 after reclose: i={_f(reclosed['feeders']['F1']['i_ka'],5)} kA "
          f"load={_f(reclosed['feeders']['F1']['load_mw'])} MW "
          f"energized={reclosed['feeders']['F1']['energized']}")
    check("CB_F1 reclosed and feeder restored",
          reclosed["breakers"]["CB_F1"]["closed"] is True
          and reclosed["feeders"]["F1"]["i_ka"] > 0.05)

    code, br = call(base, "POST", "/breaker",
                    {"name": "CB_NOPE", "closed": False, "source": "scada",
                     "reason": "probe"})
    print(f"  unknown breaker -> {code} {json.dumps(br)}")
    check("unknown breaker -> 404", code == 404)
    check("unknown breaker error body",
          br == {"ok": False, "error": "unknown breaker"}, json.dumps(br))

    code, br = call(base, "POST", "/breaker", {"name": "CB_F1"})
    print(f"  missing 'closed' -> {code} {json.dumps(br)}")
    check("missing 'closed' -> 400", code == 400)

    code, br = call(base, "POST", "/fault", {"bus": "NOWHERE", "type": "3ph",
                                             "duration_s": 1.0})
    print(f"  unknown bus -> {code} {json.dumps(br)}")
    check("unknown fault bus -> 404", code == 404)

    section("9. other fault types on BB_20 (IEC 60909 via calc_sc)")
    for ftype in ("3ph", "2ph", "1ph"):
        code, r = call(base, "POST", "/fault",
                       {"bus": "BB_20", "type": ftype, "duration_s": 0.5})
        print(f"  {ftype:4s} -> i_ka={r.get('i_ka')} "
              f"z_source={r.get('z_source_ohm')} ohm "
              f"sc_error={r.get('sc_error')}")
        time.sleep(1.0)
    code, r = call(base, "POST", "/fault", {"bus": "BB_20", "type": "llll",
                                            "duration_s": 1.0})
    print(f"  unsupported type -> {code} {json.dumps(r)}")
    check("unsupported fault type -> 400", code == 400)

    section("10. POST /reset")
    call(base, "POST", "/breaker", {"name": "CB_TIE", "closed": False,
                                    "source": "manual", "reason": "pre-reset probe"})
    call(base, "POST", "/fault", {"bus": "BB_20", "type": "3ph",
                                  "duration_s": 30.0})
    time.sleep(1.2)
    code, rs = call(base, "POST", "/reset")
    print(f"  /reset -> {code} {json.dumps(rs)}")
    after = wait_tick(base, 3)
    dump_state(after, "after /reset")
    check("/reset returns 200", code == 200)
    check("all breakers closed again",
          all(b["closed"] for b in after["breakers"].values()))
    check("no faults left", after["faults"] == [])
    check("back to nominal F1 current", abs(after["feeders"]["F1"]["i_ka"] - nom_f1)
          < 0.005, f"{after['feeders']['F1']['i_ka']} vs {nom_f1}")

    section("11. diagnostics")
    code, d = call(base, "GET", "/diagnostics")
    print(json.dumps(d, indent=2))

    if args.sink_port:
        section("12. events POSTed to PS_BACKEND_URL")
        time.sleep(2.0)
        print(f"  {len(RECEIVED)} events received by the sink")
        for ev in RECEIVED:
            print(f"    {ev['ts']} {ev['action']:<22s} {ev['asset_id']:<12s} "
                  f"sev={ev['severity']} {json.dumps(ev['detail'])}")
        check("events were received", len(RECEIVED) > 0)
        if RECEIVED:
            ev = RECEIVED[0]
            check("envelope keys",
                  set(ev) == {"ts", "source_type", "source_id", "category",
                              "action", "outcome", "asset_id", "severity",
                              "detail"}, str(set(ev)))
            check("source_type == electrical", ev["source_type"] == "electrical")
            check("breaker_state_change emitted",
                  any(e["action"] == "breaker_state_change" for e in RECEIVED))
            check("fault_start emitted",
                  any(e["action"] == "fault_start" for e in RECEIVED))
            check("fault_clear emitted",
                  any(e["action"] == "fault_clear" for e in RECEIVED))

    section("RESULT")
    if FAILURES:
        print(f"{len(FAILURES)} CHECK(S) FAILED:")
        for f in FAILURES:
            print(f"  - {f}")
        return 1
    print("all checks passed")
    return 0


if __name__ == "__main__":
    sys.exit(main())
