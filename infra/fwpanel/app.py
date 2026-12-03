#!/usr/bin/env python3
# infra/fwpanel/app.py (owner: M1) — Firewall Control Console (admin plane).
#
# A 5th dashboard that VIEWS and CONTROLS the two zone firewalls (fw1 IT->DMZ,
# fw2 DMZ->OT). It is an OUT-OF-BAND management tool: it has NO network path into
# any security zone — it drives nftables inside fw1/fw2 through the Docker
# management API (the mounted docker.sock), exactly as a separate management
# plane would in production. It shows live drop counters + the most recent blocked
# packets, and offers a few clearly-marked, fully reversible policy toggles.
#
# Every toggle only ADDS or REMOVES a rule tagged  comment "PANEL-<id>"  at the top
# of the forward chain; it never edits a contract rule. "Restore secure defaults"
# deletes all PANEL-* rules, returning both firewalls to the frozen contract.
import json, re, threading, time, http.server, socketserver
from urllib.parse import urlparse, parse_qs
import docker

cli = docker.from_env()

# compose service name -> cached container handle
_cache = {}
def fw(service):
    c = _cache.get(service)
    try:
        if c is not None:
            c.reload(); return c
    except Exception:
        pass
    found = cli.containers.list(filters={"label": "com.docker.compose.service=" + service})
    if not found:
        found = cli.containers.list(filters={"name": service})
    if not found:
        raise RuntimeError("firewall container '%s' not found" % service)
    _cache[service] = found[0]
    return found[0]

def run(service, argv):
    """Run argv (a list, no shell) inside the firewall container; return stdout text."""
    res = fw(service).exec_run(argv, stdout=True, stderr=True, demux=False)
    out = res.output
    return out.decode("utf-8", "replace") if isinstance(out, (bytes, bytearray)) else str(out)

# ---- policy toggles (the only rules this console ever writes) ----
TOGGLES = [
    {"id": "modbus", "fw": "fw2", "kind": "hole",
     "label": "Modbus 502  (jump host → PLC)",
     "on_text": "ALLOWED — insecure", "off_text": "blocked (secure)",
     "desc": "Opens the Modbus control port across the OT firewall. Normally blocked so "
             "Modbus never leaves OT; turn on to demonstrate the risk, then restore.",
     "rule": ["ip", "saddr", "10.10.2.10", "ip", "daddr", "10.10.3.20", "tcp", "dport", "502", "accept"]},
    {"id": "blockguac", "fw": "fw1", "kind": "cut",
     "label": "corp → Guacamole (8080)",
     "on_text": "BLOCKED", "off_text": "allowed (normal)",
     "desc": "Cuts the browser-gateway login path from the corporate zone (availability impact).",
     "rule": ["ip", "saddr", "10.10.1.0/24", "ip", "daddr", "10.10.2.20", "tcp", "dport", "8080", "drop"]},
    {"id": "blockssh", "fw": "fw1", "kind": "cut",
     "label": "corp → jump host SSH (22)",
     "on_text": "BLOCKED", "off_text": "allowed (normal)",
     "desc": "Cuts the SSH remote-access path from the corporate zone (availability impact).",
     "rule": ["ip", "saddr", "10.10.1.0/24", "ip", "daddr", "10.10.2.10", "tcp", "dport", "22", "drop"]},
]
def tg(tid):
    for t in TOGGLES:
        if t["id"] == tid:
            return t
    return None

CHAIN = ["inet", "filter", "forward"]

def chain_text(service):
    return run(service, ["nft", "-a", "list", "chain"] + CHAIN)

def is_on(service, tid, text=None):
    text = chain_text(service) if text is None else text
    return ('comment "PANEL-%s"' % tid) in text

def handle_of(service, tid):
    for ln in chain_text(service).splitlines():
        if ('comment "PANEL-%s"' % tid) in ln:
            m = re.search(r"handle (\d+)", ln)
            if m:
                return m.group(1)
    return None

def set_toggle(tid, on):
    t = tg(tid)
    if not t:
        return
    svc = t["fw"]
    if on and not is_on(svc, tid):
        run(svc, ["nft", "insert", "rule"] + CHAIN + t["rule"] + ["comment", "PANEL-" + tid])
    elif (not on) and is_on(svc, tid):
        h = handle_of(svc, tid)
        if h:
            run(svc, ["nft", "delete", "rule"] + CHAIN + ["handle", h])

def restore_defaults():
    for svc in ("fw1", "fw2"):
        for t in TOGGLES:
            if t["fw"] == svc:
                h = handle_of(svc, t["id"])
                if h:
                    run(svc, ["nft", "delete", "rule"] + CHAIN + ["handle", h])

# ---- live read-out: drop counters + recent blocked packets ----
def counters(text):
    pkts = total = 0
    for ln in text.splitlines():
        if "DROP" in ln and " drop" in ln:
            m = re.search(r"counter packets (\d+) bytes (\d+)", ln)
            if m:
                pkts += int(m.group(1)); total += int(m.group(2))
    return pkts, total

def allows(text):
    out = []
    for ln in text.splitlines():
        if " accept" not in ln or "ct state established" in ln:
            continue
        sd = re.search(r"ip daddr (\S+)", ln); dp = re.search(r"dport (\d+)", ln)
        ss = re.search(r"ip saddr (\S+)", ln)
        if sd and dp and ss:
            panel = "PANEL-" in ln
            out.append({"txt": "%s → %s:%s" % (ss.group(1), sd.group(1), dp.group(1)),
                        "panel": panel})
    return out

LOGre = re.compile(r"(\w{3}\s+\d+\s[\d:]+).*?(FW[12]-DROP\S*)\s.*?SRC=(\S+)\s+DST=(\S+)"
                   r".*?PROTO=(\S+).*?DPT=(\d+)")
def recent(service, tag):
    txt = run(service, ["sh", "-c", "tail -n 300 /var/log/fw/fw.log 2>/dev/null"])
    rows = []
    for ln in txt.splitlines():
        m = LOGre.search(ln)
        if m:
            rows.append({"t": m.group(1), "fw": tag, "src": m.group(3),
                         "dst": m.group(4), "proto": m.group(5), "dport": m.group(6)})
    return rows[-40:]

def snapshot():
    t1 = chain_text("fw1"); t2 = chain_text("fw2")
    p1, b1 = counters(t1); p2, b2 = counters(t2)
    tog = []
    for t in TOGGLES:
        on = is_on(t["fw"], t["id"], t1 if t["fw"] == "fw1" else t2)
        tog.append({"id": t["id"], "fw": t["fw"], "kind": t["kind"], "label": t["label"],
                    "desc": t["desc"], "on": on,
                    "state": t["on_text"] if on else t["off_text"]})
    rec = (recent("fw1", "FW1") + recent("fw2", "FW2"))
    rec.sort(key=lambda r: r["t"]); rec = rec[-14:][::-1]
    return {"fw1": {"drops": p1, "bytes": b1, "allows": allows(t1)},
            "fw2": {"drops": p2, "bytes": b2, "allows": allows(t2)},
            "toggles": tog, "recent": rec}

PAGE = r"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OT Firewall Console</title><style>
:root{--bg:#0e1621;--card:#16202c;--ink:#e8eef4;--mut:#8aa0b4;--line:#223040;
--blue:#2f9be6;--grn:#2fbf71;--amb:#e6a100;--red:#e2483d}
*{box-sizing:border-box}body{margin:0;font:15px/1.5 Segoe UI,system-ui,Arial;background:var(--bg);color:var(--ink)}
.wrap{max-width:1000px;margin:0 auto;padding:22px 16px}
h1{font-size:20px;margin:0 0 2px}.sub{color:var(--mut);font-size:13px;margin:0 0 18px}
.grid{display:flex;gap:18px;flex-wrap:wrap}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:18px;flex:1;min-width:300px}
.fwh{display:flex;justify-content:space-between;align-items:baseline}
.fwh b{font-size:16px}.fwh span{color:var(--mut);font-size:12px}
.big{font-size:38px;font-weight:700;color:var(--red);margin:8px 0 0;font-variant-numeric:tabular-nums}
.big small{font-size:14px;color:var(--mut);font-weight:400}
.lbl{color:var(--mut);font-size:12px;text-transform:uppercase;letter-spacing:.04em;margin-top:14px}
.allow{font-size:13px;padding:4px 0;border-bottom:1px solid var(--line);color:var(--grn)}
.allow:last-child{border:0}.allow.p{color:var(--amb)}
table{width:100%;border-collapse:collapse;font-size:13px;margin-top:6px}
th{text-align:left;color:var(--mut);font-weight:600;padding:6px 8px;border-bottom:1px solid var(--line)}
td{padding:6px 8px;border-bottom:1px solid var(--line);color:var(--ink);font-variant-numeric:tabular-nums}
td.m{color:var(--mut)}tr:last-child td{border:0}
.tog{display:flex;align-items:center;gap:14px;padding:12px 0;border-bottom:1px solid var(--line)}
.tog:last-child{border:0}.tog .meta{flex:1}.tog .nm{font-weight:600}.tog .ds{color:var(--mut);font-size:12.5px}
.sw{position:relative;width:52px;height:28px;flex:0 0 52px;border-radius:999px;background:#39485a;cursor:pointer;transition:.15s}
.sw.on{background:var(--red)}.sw b{position:absolute;top:3px;left:3px;width:22px;height:22px;border-radius:50%;background:#fff;transition:.15s}
.sw.on b{left:27px}
.st{font-size:12px;font-weight:700;min-width:120px;text-align:right}
.st.on{color:var(--red)}.st.off{color:var(--grn)}
.bar{display:flex;gap:10px;align-items:center;margin-top:16px;flex-wrap:wrap}
button{cursor:pointer;border:0;border-radius:9px;padding:10px 16px;font-weight:600;font-size:14px;color:#fff;background:var(--blue)}
button.reset{background:var(--grn)}button:active{transform:translateY(1px)}
.foot{color:var(--mut);font-size:12px;margin-top:8px}
.pill{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(230,161,0,.16);color:var(--amb);margin-left:6px}
h2{font-size:15px;margin:22px 0 6px}
</style></head><body><div class="wrap">
<h1>OT Firewall Control Console</h1>
<p class="sub">Out-of-band admin plane &middot; two default-deny nftables firewalls &middot; live drop counters + reversible policy toggles</p>
<div class="grid">
  <div class="card">
    <div class="fwh"><b>FW1</b><span>IT &rarr; DMZ&nbsp; (corp 10.10.1 → dmz 10.10.2)</span></div>
    <div class="big"><span id="d1">0</span> <small>packets dropped</small></div>
    <div class="lbl">Allowed paths</div><div id="a1"></div>
  </div>
  <div class="card">
    <div class="fwh"><b>FW2</b><span>DMZ &rarr; OT&nbsp; (dmz 10.10.2 → ot 10.10.3)</span></div>
    <div class="big"><span id="d2">0</span> <small>packets dropped</small></div>
    <div class="lbl">Allowed paths</div><div id="a2"></div>
  </div>
</div>

<h2>Traffic controls</h2>
<div class="card" id="toglist"></div>
<div class="bar">
  <button class="reset" onclick="reset()">🔒 Restore secure defaults</button>
  <span class="foot">removes every console-added rule &mdash; both firewalls back to the frozen contract</span>
</div>

<h2>Live blocked packets</h2>
<div class="card"><table id="rec"><thead><tr><th>time</th><th>fw</th><th>source</th><th>destination</th><th>proto</th><th>port</th></tr></thead><tbody></tbody></table></div>
<p class="foot">Refreshes every 2 s &middot; this console reaches the firewalls only through the Docker management API, never over a zone network.</p>
</div><script>
function allowHTML(list){return list.map(function(a){return '<div class="allow'+(a.panel?' p':'')+'">'+a.txt+(a.panel?'<span class="pill">console rule</span>':'')+'</div>';}).join('')||'<div class="allow" style="color:var(--mut)">(none)</div>';}
function paint(d){
  document.getElementById('d1').textContent=d.fw1.drops.toLocaleString();
  document.getElementById('d2').textContent=d.fw2.drops.toLocaleString();
  document.getElementById('a1').innerHTML=allowHTML(d.fw1.allows);
  document.getElementById('a2').innerHTML=allowHTML(d.fw2.allows);
  document.getElementById('toglist').innerHTML=d.toggles.map(function(t){
    return '<div class="tog"><div class="sw'+(t.on?' on':'')+'" onclick="flip(\''+t.id+'\','+(t.on?0:1)+')"><b></b></div>'
      +'<div class="meta"><div class="nm">'+t.label+'  <span style="color:var(--mut);font-size:11px">['+t.fw+']</span></div><div class="ds">'+t.desc+'</div></div>'
      +'<div class="st '+(t.on?'on':'off')+'">'+t.state+'</div></div>';
  }).join('');
  var tb=document.querySelector('#rec tbody');
  tb.innerHTML=d.recent.map(function(r){return '<tr><td class="m">'+r.t+'</td><td>'+r.fw+'</td><td>'+r.src+'</td><td>'+r.dst+'</td><td class="m">'+r.proto+'</td><td>'+r.dport+'</td></tr>';}).join('')||'<tr><td class="m" colspan="6">no drops yet</td></tr>';
}
function tick(){fetch('api').then(r=>r.json()).then(paint).catch(function(){});}
function flip(id,on){fetch('cmd?toggle='+id+'&on='+on).then(function(){setTimeout(tick,200);});}
function reset(){fetch('cmd?reset=1').then(function(){setTimeout(tick,200);});}
tick();setInterval(tick,2000);
</script></body></html>"""

class H(http.server.BaseHTTPRequestHandler):
    def log_message(self, *a): pass
    def _send(self, body, ctype="text/html"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b))); self.end_headers()
        self.wfile.write(b)
    def do_GET(self):
        u = urlparse(self.path); p = u.path.rstrip("/")
        try:
            if p.endswith("/api") or p == "/api":
                self._send(json.dumps(snapshot()), "application/json"); return
            if p.endswith("/cmd") or p == "/cmd":
                q = parse_qs(u.query)
                if q.get("reset", ["0"])[0] == "1":
                    restore_defaults()
                elif "toggle" in q:
                    set_toggle(q["toggle"][0], q.get("on", ["0"])[0] == "1")
                self._send("ok", "text/plain"); return
            self._send(PAGE); return
        except Exception as e:
            self._send(json.dumps({"error": str(e)}), "application/json")

class TS(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

if __name__ == "__main__":
    print("[fwpanel] Firewall Control Console on :8090", flush=True)
    TS(("0.0.0.0", 8090), H).serve_forever()
