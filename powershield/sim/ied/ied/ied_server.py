#!/usr/bin/env python3
"""PowerShield OT spike — minimal simulated IED server (MMS) in pure Python.

Builds an IEC 61850 dynamic data model with libIEC61850's Python (SWIG)
bindings and serves it over MMS on TCP 102:

  <ied>PROT/MMXU1.TotW.mag.f   (MX, float)  -- a measurement that walks
  <ied>PROT/MMXU1.PhV.phsA...  (not modelled in the spike)
  <ied>PROT/CSWI1.Pos          (CO/ST, SPC) -- a controllable breaker command
  <ied>PROT/PTOC1.Str.stVal    (ST, SPS)    -- protection pickup flag

This is an IEC 61850-BASED SIMULATION. It is not conformance tested.

Usage: python3 ied_server.py --ied-name PSHLD --port 102
"""
import argparse
import signal
import sys
import threading
import time

import pyiec61850 as iec

RUNNING = True


def _stop(signum, frame):  # noqa: ARG001
    global RUNNING
    RUNNING = False


class BreakerControlHandler(iec.ControlHandlerForPython):
    """Applies an MMS Operate on CSWI1.Pos to the simulated breaker."""

    def __init__(self, ied):
        iec.ControlHandlerForPython.__init__(self)
        self.ied = ied

    def trigger(self):
        try:
            val = bool(iec.MmsValue_getBoolean(self._libiec61850_mms_value))
            print(f"[{self.ied.ied_name}] CONTROL: Operate CSWI1.Pos ctlVal={val} "
                  f"test={self._libiec61850_test}", flush=True)
            self.ied.set_breaker(val)
            self._libiec61850_control_handler_result = iec.CONTROL_RESULT_OK
        except Exception as exc:  # never raise into the C callback
            print(f"[{self.ied.ied_name}] CONTROL handler error: {exc}", flush=True)
            self._libiec61850_control_handler_result = iec.CONTROL_RESULT_FAILED


class SimulatedIED:
    def __init__(self, ied_name: str, port: int):
        self.ied_name = ied_name
        self.port = port
        self.ld = f"{ied_name}PROT"

        self.model = iec.IedModel_create(ied_name)
        ld = iec.LogicalDevice_create("PROT", self.model)
        iec.LogicalNode_create("LLN0", ld)

        mmxu1 = iec.LogicalNode_create("MMXU1", ld)
        iec.CDC_MV_create("TotW", iec.toModelNode(mmxu1),
                          iec.CDC_OPTION_INST_MAG, False)
        iec.CDC_MV_create("TotVAr", iec.toModelNode(mmxu1),
                          iec.CDC_OPTION_INST_MAG, False)

        cswi1 = iec.LogicalNode_create("CSWI1", ld)
        iec.CDC_SPC_create("Pos", iec.toModelNode(cswi1), 0,
                           iec.CDC_CTL_MODEL_DIRECT_NORMAL)

        ptoc1 = iec.LogicalNode_create("PTOC1", ld)
        iec.CDC_SPS_create("Str", iec.toModelNode(ptoc1), 0)

        self.server = iec.IedServer_create(self.model)

        self.da_totw = self._da(f"{self.ld}/MMXU1.TotW.mag.f")
        self.da_totvar = self._da(f"{self.ld}/MMXU1.TotVAr.mag.f")
        self.da_pos = self._da(f"{self.ld}/CSWI1.Pos.stVal")
        self.da_str = self._da(f"{self.ld}/PTOC1.Str.stVal")

        pos_obj = iec.toDataObject(
            iec.IedModel_getModelNodeByObjectReference(self.model, f"{self.ld}/CSWI1.Pos"))
        self.ctl_sub = iec.ControlSubscriberForPython()
        self.ctl_sub.setIedServer(self.server)
        self.ctl_sub.setControlObject(pos_obj)
        self.ctl_handler = BreakerControlHandler(self)
        self.ctl_handler.thisown = 0  # subscriber takes ownership
        self.ctl_sub.setControlHandler(self.ctl_handler)
        if not self.ctl_sub.subscribe():
            print(f"[{ied_name}] WARNING: control subscription failed", flush=True)

    def _da(self, ref: str):
        node = iec.IedModel_getModelNodeByObjectReference(self.model, ref)
        if node is None:
            raise RuntimeError(f"model node not found: {ref}")
        return iec.toDataAttribute(node)

    def set_breaker(self, closed: bool) -> None:
        iec.IedServer_lockDataModel(self.server)
        iec.IedServer_updateBooleanAttributeValue(self.server, self.da_pos, closed)
        iec.IedServer_unlockDataModel(self.server)

    def start(self) -> None:
        iec.IedServer_start(self.server, self.port)
        if not iec.IedServer_isRunning(self.server):
            raise RuntimeError(f"IedServer failed to start on port {self.port}")
        print(f"[{self.ied_name}] MMS server listening on TCP {self.port}", flush=True)
        print(f"[{self.ied_name}] refs: {self.ld}/MMXU1.TotW.mag.f (MX), "
              f"{self.ld}/CSWI1.Pos (CO/ST)", flush=True)
        self.set_breaker(True)

    def run(self) -> None:
        """Walk the measurements so a client/report has something to see."""
        t = 0.0
        while RUNNING:
            t += 0.5
            iec.IedServer_lockDataModel(self.server)
            iec.IedServer_updateFloatAttributeValue(
                self.server, self.da_totw, 12.0 + 2.0 * (t % 10) / 10.0)
            iec.IedServer_updateFloatAttributeValue(
                self.server, self.da_totvar, 3.0 + (t % 4) / 4.0)
            iec.IedServer_unlockDataModel(self.server)
            time.sleep(0.5)

    def stop(self) -> None:
        iec.IedServer_stop(self.server)
        iec.IedServer_destroy(self.server)
        iec.IedModel_destroy(self.model)


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--ied-name", default="PSHLD")
    ap.add_argument("--port", type=int, default=102)
    args = ap.parse_args()

    signal.signal(signal.SIGINT, _stop)
    signal.signal(signal.SIGTERM, _stop)

    ied = SimulatedIED(args.ied_name, args.port)
    ied.start()
    worker = threading.Thread(target=ied.run, daemon=True)
    worker.start()
    while RUNNING:
        time.sleep(0.2)
    ied.stop()
    return 0


if __name__ == "__main__":
    sys.exit(main())
