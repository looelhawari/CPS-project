#!/usr/bin/env python3
"""PowerShield OT spike — GOOSE subscriber (libIEC61850 SWIG bindings).

Opens a raw AF_PACKET socket on --iface, subscribes to a goCbRef/APPID and
prints every received GOOSE frame with the fields a semantic IDS needs
(stNum, sqNum, timeAllowedToLive, confRev, ndsCom, dataset payload).

Exit code:
  0  at least --min-frames frames were received before --timeout
  1  raw socket could not be opened (missing CAP_NET_RAW) or no frames arrived

This is the actual pass/fail oracle for "does L2 GOOSE multicast traverse this
Docker network?". Container startup alone proves nothing.

Usage: python3 goose_sub.py [--iface eth0] [--timeout 20] [--min-frames 3]
"""
import argparse
import sys
import threading
import time

import pyiec61850 as iec

STATE = {"frames": 0, "last": None}
LOCK = threading.Lock()


class TripGooseHandler(iec.GooseHandler):
    def __init__(self):
        iec.GooseHandler.__init__(self)

    def trigger(self):
        # Runs on the libIEC61850 receiver thread. Never let an exception out.
        try:
            sub = self._libiec61850_goose_subscriber
            info = {
                "goCbRef": iec.GooseSubscriber_getGoCbRef(sub),
                "goId": iec.GooseSubscriber_getGoId(sub),
                "dataSet": iec.GooseSubscriber_getDataSet(sub),
                "stNum": iec.GooseSubscriber_getStNum(sub),
                "sqNum": iec.GooseSubscriber_getSqNum(sub),
                "confRev": iec.GooseSubscriber_getConfRev(sub),
                "ttl": iec.GooseSubscriber_getTimeAllowedToLive(sub),
                "ndsCom": iec.GooseSubscriber_needsCommission(sub),
                "valid": iec.GooseSubscriber_isValid(sub),
                "timestamp": iec.GooseSubscriber_getTimestamp(sub),
            }
            vals = iec.GooseSubscriber_getDataSetValues(sub)
            payload = []
            if vals is not None:
                size = iec.MmsValue_getArraySize(vals)
                for i in range(size):
                    el = iec.MmsValue_getElement(vals, i)
                    t = iec.MmsValue_getTypeString(el)
                    if t == "boolean":
                        payload.append(f"boolean={iec.MmsValue_getBoolean(el)}")
                    elif t in ("integer", "unsigned"):
                        payload.append(f"{t}={iec.MmsValue_toInt32(el)}")
                    elif t == "float":
                        payload.append(f"float={iec.MmsValue_toFloat(el)}")
                    else:
                        payload.append(f"{t}=<raw>")
            with LOCK:
                STATE["frames"] += 1
                STATE["last"] = info
                n = STATE["frames"]
            print(f"GOOSE RX #{n}: goCbRef={info['goCbRef']} "
                  f"stNum={info['stNum']} sqNum={info['sqNum']} "
                  f"confRev={info['confRev']} ttl={info['ttl']}ms "
                  f"valid={info['valid']} ndsCom={info['ndsCom']} "
                  f"dataset=[{', '.join(payload)}]", flush=True)
        except Exception as exc:
            print(f"handler error: {exc}", flush=True)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--iface", default="eth0")
    ap.add_argument("--appid", type=int, default=1000)
    ap.add_argument("--gocbref", default="PSHLDPROT/LLN0$GO$gcbTrip")
    ap.add_argument("--timeout", type=float, default=20.0)
    ap.add_argument("--min-frames", type=int, default=3)
    args = ap.parse_args()

    receiver = iec.GooseReceiver_create()
    iec.GooseReceiver_setInterfaceId(receiver, args.iface)

    sub = iec.GooseSubscriber_create(args.gocbref, None)
    iec.GooseSubscriber_setAppId(sub, args.appid)

    wrapped = iec.GooseSubscriberForPython()
    wrapped.setLibiec61850GooseSubscriber(sub)
    handler = TripGooseHandler()
    handler.thisown = 0  # the subscriber takes ownership
    wrapped.setEventHandler(handler)
    if not wrapped.subscribe():
        print("FAIL: GooseSubscriberForPython.subscribe() failed", flush=True)
        return 1

    iec.GooseReceiver_addSubscriber(receiver, sub)
    iec.GooseReceiver_start(receiver)

    if not iec.GooseReceiver_isRunning(receiver):
        print(f"FAIL: GooseReceiver could not start on '{args.iface}'. "
              f"Raw AF_PACKET socket denied -- CAP_NET_RAW missing, or the "
              f"interface does not exist.", flush=True)
        iec.GooseReceiver_destroy(receiver)
        return 1

    print(f"GOOSE subscriber up: iface={args.iface} appId={args.appid} "
          f"goCbRef={args.gocbref} waiting up to {args.timeout}s for "
          f">={args.min_frames} frames", flush=True)

    deadline = time.time() + args.timeout
    while time.time() < deadline:
        with LOCK:
            if STATE["frames"] >= args.min_frames:
                break
        time.sleep(0.2)

    iec.GooseReceiver_stop(receiver)
    with LOCK:
        got = STATE["frames"]
    iec.GooseReceiver_destroy(receiver)

    if got >= args.min_frames:
        print(f"\nRESULT: PASS  received {got} GOOSE frames on {args.iface}")
        return 0
    print(f"\nRESULT: FAIL  received {got} GOOSE frames on {args.iface} "
          f"(needed {args.min_frames}) -- L2 multicast did not reach this "
          f"container on this network type")
    return 1


if __name__ == "__main__":
    sys.exit(main())
