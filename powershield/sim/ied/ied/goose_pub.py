#!/usr/bin/env python3
"""PowerShield OT spike — GOOSE publisher (libIEC61850 SWIG bindings).

Publishes a 2-element trip dataset as L2 Ethernet multicast
(ethertype 0x88B8) to 01:0C:CD:01:00:01, APPID 0x03E8 (1000).
Toggles the trip boolean every --toggle-period seconds so stNum increments,
which is what a GOOSE subscriber and a replay/spoof detector both key on.

Requires CAP_NET_RAW in the container (raw AF_PACKET socket, no IP involved).

Usage: python3 goose_pub.py [--iface eth0] [--appid 1000] [--seconds 0]
"""
import argparse
import signal
import sys
import time

import pyiec61850 as iec

RUNNING = True


def _stop(signum, frame):  # noqa: ARG001
    global RUNNING
    RUNNING = False


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--iface", default="eth0")
    ap.add_argument("--appid", type=int, default=1000)
    ap.add_argument("--gocbref", default="PSHLDPROT/LLN0$GO$gcbTrip")
    ap.add_argument("--dataset", default="PSHLDPROT/LLN0$TripDataSet")
    ap.add_argument("--interval", type=float, default=1.0,
                    help="retransmission interval in seconds (stable state)")
    ap.add_argument("--toggle-period", type=float, default=5.0)
    ap.add_argument("--seconds", type=float, default=0.0,
                    help="run time; 0 = forever")
    args = ap.parse_args()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    params = iec.CommParameters()
    params.appId = args.appid
    params.vlanId = 0
    params.vlanPriority = 4
    # 01:0C:CD:01:00:01 -- the IEC 61850-8-1 GOOSE multicast range
    iec.CommParameters_setDstAddress(params, 0x01, 0x0C, 0xCD, 0x01, 0x00, 0x01)

    pub = iec.GoosePublisher_create(params, args.iface)
    if pub is None:
        print(f"FAIL: GoosePublisher_create on '{args.iface}' returned NULL "
              f"(missing CAP_NET_RAW, or interface does not exist)", flush=True)
        return 1

    iec.GoosePublisher_setGoCbRef(pub, args.gocbref)
    iec.GoosePublisher_setConfRev(pub, 1)
    iec.GoosePublisher_setDataSetRef(pub, args.dataset)
    iec.GoosePublisher_setTimeAllowedToLive(pub, int(args.interval * 3 * 1000))

    trip = iec.MmsValue_newBoolean(False)
    counter = iec.MmsValue_newIntegerFromInt32(0)
    dataset = iec.LinkedList_create()
    iec.LinkedList_add(dataset, trip)
    iec.LinkedList_add(dataset, counter)

    print(f"GOOSE publisher up: iface={args.iface} appId={args.appid} "
          f"dst=01:0c:cd:01:00:01 goCbRef={args.gocbref}", flush=True)

    start = time.time()
    n = 0
    trip_state = False
    last_toggle = start
    while RUNNING:
        now = time.time()
        if now - last_toggle >= args.toggle_period:
            trip_state = not trip_state
            iec.MmsValue_setBoolean(trip, trip_state)
            # IEC 61850-8-1: stNum increments (and sqNum resets to 0) on a
            # dataset state change; sqNum alone increments on retransmission.
            # libIEC61850 does NOT do this for you -- GoosePublisher_publish
            # only bumps sqNum -- so the application must call this explicitly.
            # Getting it wrong is exactly what a GOOSE replay/spoof detector
            # keys on, so the IED sim has to be correct here.
            iec.GoosePublisher_increaseStNum(pub)
            last_toggle = now
            print(f"state change -> trip={trip_state} (stNum incremented)", flush=True)
        iec.MmsValue_setInt32(counter, n)
        rc = iec.GoosePublisher_publish(pub, dataset)
        n += 1
        if n % 5 == 1:
            print(f"published frame #{n} rc={rc} trip={trip_state}", flush=True)
        if args.seconds and (now - start) >= args.seconds:
            break
        time.sleep(args.interval)

    print(f"GOOSE publisher stopping after {n} frames", flush=True)
    iec.GoosePublisher_destroy(pub)
    return 0


if __name__ == "__main__":
    sys.exit(main())
