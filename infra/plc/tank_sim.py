#!/usr/bin/env python3
# ===================================================================
# RETIRED — LEGACY REFERENCE ONLY (owner of retirement: WS5).
# The water-tank runtime is NOT the protected environment any more. The
# `plc` slot (10.10.3.20:8080) now hosts the railway Signalling Equipment
# Controller (SEC); see RAILWAY_CONTRACT.md §2 and the docs. This file is
# kept only as implementation history of the earlier OT demonstrator and is
# removed from the live path when WS2 switches the plc image to the SEC.
# ===================================================================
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
import threading, time, http.server, socketserver, json
from urllib.parse import urlparse, parse_qs
from pymodbus.server import StartTcpServer
from pymodbus.datastore import ModbusSequentialDataBlock, ModbusSlaveContext, ModbusServerContext

# --- shared datastore ---
hr = ModbusSequentialDataBlock(0, [5000] + [0]*9)     # holding regs; reg0 = 50.00% *100
co = ModbusSequentialDataBlock(0, [0]*8)              # coils
store = ModbusSlaveContext(co=co, hr=hr, zero_mode=True)
context = ModbusServerContext(slaves=store, single=True)

# mode AUTO = autonomous hysteresis control (the default; this is what the attack
# scenarios run against). MANUAL = an operator drives the pump from the web panel
# or HMI; the 0-100% clamp and the hi-alarm still apply, so nothing unsafe is
# representable. manual_pump holds the operator's last command.
STATE = {"level": 50.0, "pump": False, "hi_alarm": False,
         "mode": "AUTO", "manual_pump": False}

def tank_loop():
    level = 50.0          # %, starts mid-tank (tank.st)
    inflow, outflow = 2.0, 1.0
    pump = False
    while True:
        if STATE["mode"] == "MANUAL":
            pump = bool(STATE["manual_pump"])            # operator override
        else:
            if level < 40.0: pump = True                 # hysteresis control (tank.st)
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

# The dashboard shell. Live values arrive from /api; __LEVELTXT__ etc. are also
# server-rendered on every GET so the HMI (which scrapes this page) keeps working.
PAGE = r"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OT PLC - Water Tank</title><style>
:root{--bg:#0e1621;--card:#16202c;--ink:#e8eef4;--mut:#8aa0b4;--line:#223040;
--blue:#2f9be6;--grn:#2fbf71;--amb:#e6a100;--red:#e2483d}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 Segoe UI,system-ui,Arial;
background:var(--bg);color:var(--ink)}
.wrap{max-width:820px;margin:0 auto;padding:22px 16px}
h1{font-size:20px;margin:0 0 2px}.sub{color:var(--mut);font-size:13px;margin:0 0 18px}
.grid{display:flex;gap:18px;flex-wrap:wrap}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px}
.tankcard{flex:0 0 220px;text-align:center}.info{flex:1;min-width:280px}
.lvl{font-size:40px;font-weight:700;margin:6px 0 0}
.row{display:flex;justify-content:space-between;padding:9px 0;border-bottom:1px solid var(--line)}
.row:last-child{border:0}.k{color:var(--mut)}
.pill{display:inline-block;padding:3px 12px;border-radius:999px;font-weight:600;font-size:13px}
.on{background:rgba(47,191,113,.16);color:var(--grn)}
.off{background:rgba(138,160,180,.16);color:var(--mut)}
.alarm{background:rgba(226,72,61,.16);color:var(--red)}
.banner{margin:14px 0 0;padding:10px 14px;border-radius:10px;font-weight:600;display:none}
.banner.show{display:block;background:rgba(226,72,61,.14);color:var(--red);
border:1px solid rgba(226,72,61,.4)}
.ctrls{margin-top:16px;display:flex;gap:10px;flex-wrap:wrap}
button{cursor:pointer;border:0;border-radius:9px;padding:10px 16px;font-weight:600;font-size:14px;color:#fff}
.bon{background:var(--grn)}.boff{background:#55657a}.bauto{background:var(--blue)}
button:active{transform:translateY(1px)}
.mode{font-size:13px;color:var(--mut);margin-top:10px}
.mode b{color:var(--ink)}
table{width:100%;border-collapse:collapse;margin-top:6px;font-size:13px}
td{padding:6px 0;border-bottom:1px solid var(--line);color:var(--mut)}
td.v{text-align:right;color:var(--ink);font-variant-numeric:tabular-nums}
.foot{color:var(--mut);font-size:12px;margin-top:16px}
</style></head><body><div class="wrap">
<h1>OT PLC &mdash; Water Tank Controller</h1>
<p class="sub">IEC 61131-3 hysteresis control &middot; Modbus TCP :502 (holding reg 0 = level&times;100)</p>
<div class="grid">
  <div class="card tankcard">
    <svg width="150" height="240" viewBox="0 0 150 240" aria-label="tank">
      <rect x="20" y="10" width="110" height="220" rx="8" fill="#0b1118" stroke="#2b3a4b" stroke-width="3"/>
      <rect id="water" x="23" y="118" width="104" height="109" rx="5" fill="var(--blue)"/>
      <line x1="20" y1="32" x2="130" y2="32" stroke="#3a4b5e" stroke-dasharray="4 4"/>
      <text x="134" y="36" fill="#6f8296" font-size="10">90% alarm</text>
    </svg>
    <div class="lvl"><span id="lvl">--</span><span style="font-size:20px">%</span></div>
  </div>
  <div class="info card">
    <div class="row"><span class="k">Pump</span><span id="pumpPill" class="pill off">--</span></div>
    <div class="row"><span class="k">High-level alarm</span><span id="alPill" class="pill off">--</span></div>
    <div class="row"><span class="k">Control mode</span><span id="modePill" class="pill off">--</span></div>
    <div id="banner" class="banner">HIGH-LEVEL ALARM &mdash; tank above 90%</div>
    <div class="ctrls">
      <button class="bon"  onclick="cmd('pump=on')">Pump ON</button>
      <button class="boff" onclick="cmd('pump=off')">Pump OFF</button>
      <button class="bauto" onclick="cmd('mode=auto')">AUTO mode</button>
    </div>
    <div class="mode">Buttons force <b>MANUAL</b> control; <b>AUTO mode</b> hands the
      tank back to the PLC's automatic pump control. 0&ndash;100% clamp always enforced.</div>
    <table>
      <tr><td>Modbus holding reg 0 (level&times;100)</td><td class="v" id="r0">--</td></tr>
      <tr><td>Modbus coil 0 (pump)</td><td class="v" id="c0">--</td></tr>
      <tr><td>Modbus coil 1 (hi_alarm)</td><td class="v" id="c1">--</td></tr>
    </table>
  </div>
</div>
<p class="foot">Live OT process &middot; refreshes every second &middot; served by the PLC on :8080</p>
<!-- machine-readable for the HMI scraper: level: __LEVELTXT__% pump: __PUMPTXT__ hi_alarm: __ALARMTXT__ -->
</div><script>
function paint(d){
  var lvl=d.level.toFixed(1);
  document.getElementById('lvl').textContent=lvl;
  var w=document.getElementById('water'), top=10, h=220, fill=h*d.level/100;
  w.setAttribute('y', (top+h-fill).toFixed(1)); w.setAttribute('height', Math.max(0,fill).toFixed(1));
  w.setAttribute('fill', d.hi_alarm ? 'var(--red)' : (d.level<40 ? 'var(--amb)' : 'var(--blue)'));
  var pp=document.getElementById('pumpPill');
  pp.textContent=d.pump?'ON':'OFF'; pp.className='pill '+(d.pump?'on':'off');
  var ap=document.getElementById('alPill');
  ap.textContent=d.hi_alarm?'ACTIVE':'normal'; ap.className='pill '+(d.hi_alarm?'alarm':'off');
  var mp=document.getElementById('modePill');
  mp.textContent=d.mode; mp.className='pill '+(d.mode=='MANUAL'?'alarm':'on');
  document.getElementById('banner').className='banner'+(d.hi_alarm?' show':'');
  document.getElementById('r0').textContent=Math.round(d.level*100);
  document.getElementById('c0').textContent=d.pump?1:0;
  document.getElementById('c1').textContent=d.hi_alarm?1:0;
}
function tick(){fetch('/api').then(r=>r.json()).then(paint).catch(function(){});}
function cmd(q){fetch('/cmd?'+q).then(function(){setTimeout(tick,120);}).catch(function(){});}
tick(); setInterval(tick,1000);
</script></body></html>"""

class Web(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, body, ctype="text/html"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b))); self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); path = u.path
        if path == "/api":
            self._send(json.dumps({"level": round(STATE["level"], 1),
                                   "pump": bool(STATE["pump"]),
                                   "hi_alarm": bool(STATE["hi_alarm"]),
                                   "mode": STATE["mode"]}), "application/json"); return
        if path == "/cmd":
            q = parse_qs(u.query)
            if "pump" in q:
                STATE["mode"] = "MANUAL"; STATE["manual_pump"] = (q["pump"][0] == "on")
            if q.get("mode", [""])[0] == "auto":
                STATE["mode"] = "AUTO"
            self._send("ok", "text/plain"); return
        # root (and anything else): the dashboard, with live values server-rendered
        # into the HMI-scraper comment so the HMI gauge keeps reading this page.
        page = (PAGE.replace("__LEVELTXT__", "%.1f" % STATE["level"])
                    .replace("__PUMPTXT__", "ON" if STATE["pump"] else "off")
                    .replace("__ALARMTXT__", "True" if STATE["hi_alarm"] else "False"))
        self._send(page)

def web_server():
    socketserver.TCPServer.allow_reuse_address = True
    with socketserver.TCPServer(("0.0.0.0", 8080), Web) as httpd:
        httpd.serve_forever()

if __name__ == "__main__":
    threading.Thread(target=tank_loop, daemon=True).start()
    threading.Thread(target=web_server, daemon=True).start()
    print("[plc] tank running: Modbus TCP :502, web :8080 (clamped 0-100%)", flush=True)
    StartTcpServer(context=context, address=("0.0.0.0", 502))
