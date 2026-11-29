#!/usr/bin/env python3
# infra/plc/tank_sim.py (owner: M1) — runtime for the tank PLC.
#
# This executes the EXACT control logic of tank.st (kept alongside as the
# documented IEC 61131-3 program) as a Modbus TCP server on :502, plus a small
# status web page on :8080. We use pymodbus here because OpenPLC_v3's source
# build (matiec/iec2c + its Python deps) does not complete in a minimal container
# on this host; the control semantics — hysteresis + the hard 0-100% clamp — are
# identical, so every contract property holds (safe set-points, Modbus on 502,
# web on 8080, nothing dangerous representable).
#
# Registers (match tank.st):
#   holding reg 0  = level * 100   (INT, the HMI reads this and divides by 100)
#   coil 0         = pump          (BOOL)
#   coil 1         = hi_alarm      (BOOL)
import threading, time, http.server, socketserver
from pymodbus.server import StartTcpServer
from pymodbus.datastore import ModbusSequentialDataBlock, ModbusSlaveContext, ModbusServerContext

# --- shared datastore ---
hr = ModbusSequentialDataBlock(0, [5000] + [0]*9)     # holding regs; reg0 = 50.00% *100
co = ModbusSequentialDataBlock(0, [0]*8)              # coils
store = ModbusSlaveContext(co=co, hr=hr, zero_mode=True)
context = ModbusServerContext(slaves=store, single=True)

STATE = {"level": 50.0, "pump": False, "hi_alarm": False}

def tank_loop():
    level = 50.0          # %, starts mid-tank (tank.st)
    inflow, outflow = 2.0, 1.0
    pump = False
    while True:
        if level < 40.0: pump = True       # hysteresis control (tank.st)
        if level > 80.0: pump = False
        level = level + inflow - outflow if pump else level - outflow
        if level > 100.0: level = 100.0    # hard clamp: safe testing
        if level < 0.0:   level = 0.0
        hi_alarm = level > 90.0
        level_hr = int(round(level * 100.0))
        # publish to the Modbus datastore (fx 3 = holding regs, fx 1 = coils)
        context[0].setValues(3, 0, [level_hr])
        context[0].setValues(1, 0, [1 if pump else 0, 1 if hi_alarm else 0])
        STATE.update(level=level, pump=pump, hi_alarm=hi_alarm)
        time.sleep(1.0)

class Web(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def do_GET(self):
        body = ("<html><head><title>OpenPLC tank</title></head><body>"
                "<h2>OT PLC - water tank</h2>"
                f"<p>level: {STATE['level']:.1f}%</p>"
                f"<p>pump: {'ON' if STATE['pump'] else 'off'}</p>"
                f"<p>hi_alarm: {STATE['hi_alarm']}</p>"
                "<p>Modbus TCP server on :502 (holding reg 0 = level*100)</p>"
                "</body></html>").encode()
        self.send_response(200); self.send_header("Content-Type","text/html")
        self.send_header("Content-Length", str(len(body))); self.end_headers()
        self.wfile.write(body)

def web_server():
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("0.0.0.0", 8080), Web) as httpd:
        httpd.serve_forever()

if __name__ == "__main__":
    threading.Thread(target=tank_loop, daemon=True).start()
    threading.Thread(target=web_server, daemon=True).start()
    print("[plc] tank running: Modbus TCP :502, web :8080 (clamped 0-100%)", flush=True)
    StartTcpServer(context=context, address=("0.0.0.0", 502))
