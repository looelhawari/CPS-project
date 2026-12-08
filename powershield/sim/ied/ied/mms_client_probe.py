#!/usr/bin/env python3
"""PowerShield OT spike — MMS client probe (libIEC61850 SWIG bindings).

Proves the MMS leg end to end from Python:
  1. TCP 102 association to the IED server
  2. GetServerDirectory (logical devices) + GetLogicalDeviceDirectory
  3. Read a measurement data attribute (FC=MX)
  4. Read the breaker status (FC=ST)
  5. Operate the control object (FC=CO, direct-with-normal-security)
  6. Re-read the status to confirm the server applied the command

Exit code 0 only if every step passed.

Usage: python3 mms_client_probe.py <host> [port] [ied-name]
"""
import sys
import time

import pyiec61850 as iec


def ll_strings(linked_list):
    out = []
    if linked_list is None:
        return out
    entry = iec.LinkedList_getNext(linked_list)
    while entry:
        out.append(iec.toCharP(iec.LinkedList_getData(entry)))
        entry = iec.LinkedList_getNext(entry)
    return out


def main() -> int:
    host = sys.argv[1] if len(sys.argv) > 1 else "localhost"
    port = int(sys.argv[2]) if len(sys.argv) > 2 else 102
    ied = sys.argv[3] if len(sys.argv) > 3 else "PSHLD"
    ld = f"{ied}PROT"
    failures = []

    con = iec.IedConnection_create()
    err = iec.IedConnection_connect(con, host, port)
    if err != iec.IED_ERROR_OK:
        print(f"FAIL: connect {host}:{port} -> IedClientError {err}")
        return 1
    print(f"PASS step1  MMS association established to {host}:{port}")

    devices = ll_strings(iec.IedConnection_getLogicalDeviceList(con)[0])
    print(f"PASS step2a GetServerDirectory -> logical devices: {devices}")
    if ld not in devices:
        failures.append(f"expected logical device {ld} in {devices}")

    nodes = ll_strings(iec.IedConnection_getLogicalDeviceDirectory(con, ld)[0])
    print(f"PASS step2b GetLogicalDeviceDirectory({ld}) -> {nodes}")

    ref_mx = f"{ld}/MMXU1.TotW.mag.f"
    val, err = iec.IedConnection_readFloatValue(con, ref_mx, iec.IEC61850_FC_MX)
    if err != iec.IED_ERROR_OK:
        failures.append(f"read {ref_mx} failed err={err}")
        print(f"FAIL step3  read {ref_mx} err={err}")
    else:
        print(f"PASS step3  read {ref_mx} (FC=MX) = {val:.4f}")

    ref_st = f"{ld}/CSWI1.Pos.stVal"
    before, err = iec.IedConnection_readBooleanValue(con, ref_st, iec.IEC61850_FC_ST)
    if err != iec.IED_ERROR_OK:
        failures.append(f"read {ref_st} failed err={err}")
        print(f"FAIL step4  read {ref_st} err={err}")
    else:
        print(f"PASS step4  read {ref_st} (FC=ST) = {before}")

    # ---- control: Operate the breaker to the opposite state -----------------
    ref_co = f"{ld}/CSWI1.Pos"
    target = not before
    cob = iec.ControlObjectClient_create(ref_co, con)
    if cob is None:
        failures.append(f"ControlObjectClient_create({ref_co}) returned None")
        print(f"FAIL step5  ControlObjectClient_create({ref_co}) failed")
    else:
        iec.ControlObjectClient_setOrigin(cob, "powershield-spike", 3)
        ctl_val = iec.MmsValue_newBoolean(target)
        ok = iec.ControlObjectClient_operate(cob, ctl_val, 0)
        print(f"{'PASS' if ok else 'FAIL'} step5  Operate {ref_co} ctlVal={target} "
              f"-> accepted={ok} (lastApplError={iec.ControlObjectClient_getLastError(cob)})")
        if not ok:
            failures.append(f"Operate {ref_co} rejected")
        iec.MmsValue_delete(ctl_val)
        time.sleep(0.5)

        after, err = iec.IedConnection_readBooleanValue(con, ref_st, iec.IEC61850_FC_ST)
        if err != iec.IED_ERROR_OK:
            failures.append(f"re-read {ref_st} err={err}")
            print(f"FAIL step6  re-read {ref_st} err={err}")
        elif after != target:
            failures.append(f"server did not apply Operate: stVal={after}, wanted {target}")
            print(f"FAIL step6  {ref_st} = {after}, expected {target}")
        else:
            print(f"PASS step6  {ref_st} = {after} (server applied the Operate)")
        iec.ControlObjectClient_destroy(cob)

    iec.IedConnection_close(con)
    iec.IedConnection_destroy(con)

    if failures:
        print("\nRESULT: FAIL")
        for f in failures:
            print(f"  - {f}")
        return 1
    print("\nRESULT: PASS (MMS read + control verified)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
