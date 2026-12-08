#!/usr/bin/env python3
# attacks/console/server_host.py (owner: M3) — Attack Range Console (6th dashboard).
#
# Runs HOST-SIDE (not in a container) because the CA-based scenarios (07, 11) and
# the reset spin up new CA containers with a host bind mount, which cannot be
# launched correctly from inside a container. This serves the console page, lists
# the 11 scenarios, shows each one's real commands, runs it through Git Bash exactly
# like run_all.sh / demo.sh, streams the output, and reports PREVENTED / SUCCEEDED.
# Lists all 18 scenarios (1-11 gateway/identity, 12-18 railway OT).
#
# Started by integration/view.sh (pythonw, hidden) and opened at http://127.0.0.1:8095.
import json, os, re, subprocess, threading, http.server, socketserver
from urllib.parse import urlparse, parse_qs

HERE = os.path.dirname(os.path.abspath(__file__))
REPO = os.path.abspath(os.path.join(HERE, "..", ".."))
if not os.path.exists(os.path.join(REPO, "compose.yaml")) and os.path.exists(r"D:\CPS\compose.yaml"):
    REPO = r"D:\CPS"
BREPO = REPO.replace("\\", "/")
LOCK = threading.Lock()

def find_bash():
    for c in (r"C:\Program Files\Git\bin\bash.exe",
              r"D:\Program Files\Git\bin\bash.exe",
              r"C:\Program Files (x86)\Git\bin\bash.exe"):
        if os.path.exists(c):
            return c
    return "bash"
BASH = find_bash()

# Every scenario runs from the repo root with COMPOSE='docker compose' (no -f), so
# compose auto-discovers compose.yaml and the scenarios' own `-f ca/compose.ca.yaml`
# overrides work — identical to the host-side grader path.
def bashify(inner):
    return [BASH, "-lc",
            "cd '%s' && export MSYS_NO_PATHCONV=1 MSYS2_ARG_CONV_EXCL='*' && "
            "COMPOSE='docker compose' && %s" % (BREPO, inner)]

META = [
 {"id":"01","title":"Direct corp \u2192 OT bypass",
  "what":"nmap + curl from the corporate attacker straight at the HMI/PLC, skipping the gateway.",
  "control":"fw1 + fw2 default-deny \u2014 there is no route from corp into OT.",
  "detection":"FW-DROP, src=10.10.1.66 \u2192 OT (firewall drop counter + log line).",
  "mitre":["T0846","T0840"]},
 {"id":"02","title":"SSH password brute force",
  "what":"hydra throws a password list at the jump host's SSH service.",
  "control":"No passwords accepted (publickey + TOTP only); fail2ban bans the source.",
  "detection":"Repeated auth failures \u2192 fail2ban ban.",
  "mitre":["T0859","T0812"]},
 {"id":"03","title":"TOTP replay / guess",
  "what":"Capture one valid TOTP code and reuse it for a second login in the same 30 s window.",
  "control":"DISALLOW_REUSE + rate limit \u2014 a reused code is rejected.",
  "detection":"keyboard-interactive failure; the second tunnel never opens.",
  "mitre":["T0859"]},
 {"id":"04","title":"SOCKS pivot into OT",
  "what":"ssh -D dynamic forwarding, to pivot from the gateway down into OT.",
  "control":"AllowTcpForwarding local + per-user PermitOpen \u2014 dynamic forwarding refused.",
  "detection":"forwarding denied; fw2 drops any OT attempt.",
  "mitre":["T0886","T0846"]},
 {"id":"05","title":"SSH agent-forwarding hijack",
  "what":"Hunt for a forwarded SSH-agent socket on the jump host to steal and reuse.",
  "control":"AllowAgentForwarding no \u2014 no agent socket is ever created, nothing to steal.",
  "detection":"auditd /tmp watch (-k sshsock; inotify fallback on WSL2) fires on the hunt itself.",
  "mitre":["T0859","T0866"]},
 {"id":"06","title":"Stolen key after cert expiry",
  "what":"Reuse a stolen private key whose signed certificate has already expired.",
  "control":"Certificates are valid only for the approved window \u2014 expired cert rejected.",
  "detection":"cert-invalid / auth failure.",
  "mitre":["T0859"]},
 {"id":"07","title":"Vendor outside the JIT window",
  "what":"A vendor tries to log in outside the approved just-in-time access window.",
  "control":"JIT signing issues a cert valid only during the window; outside it the cert is expired.",
  "detection":"auth denied; no JIT-GRANT issued.",
  "mitre":["T0859","T0886"]},
 {"id":"08","title":"Modbus 502 from the jump host",
  "what":"Post-compromise: a raw TCP connect to the PLC's Modbus 502 from a shell on the gateway.",
  "control":"fw2 allows only 1880/8080 from the jump host \u2014 502 never crosses; no tools on the host.",
  "detection":"FW2-DROP with DPT=502.",
  "mitre":["T0855","T0869"]},
 {"id":"09","title":"Log deletion / tampering",
  "what":"Delete the jump host auth log to destroy evidence of the intrusion.",
  "control":"Logs are shipped to the SIEM within seconds (read-only copy); silence raises a heartbeat.",
  "detection":"Evidence survives in Elasticsearch; heartbeat flatline if a source goes quiet.",
  "mitre":["T0872"]},
 {"id":"10","title":"Guacamole web brute force",
  "what":"hydra brute-forces the Guacamole browser-gateway login endpoint.",
  "control":"Guacamole TOTP second factor \u2014 no auth token is ever issued.",
  "detection":"Login failures from 10.10.1.66.",
  "mitre":["T0822","T0859"]},
 {"id":"11","title":"Tunnel left open after the window",
  "what":"A vendor opens a JIT tunnel and idles past its expiry. (Takes ~2\u20133 min: it waits out the window.)",
  "control":"A session reaper tears the tunnel down within ~60 s of expiry.",
  "detection":"JIT-REVOKE \u2026 reason=window_ended.",
  "mitre":["T0886"]},
 {"id":"12","title":"Unauthorised signal command",
  "what":"POST /api/v1/signals/{id}/aspect — from corp, and as a role that may not command.",
  "control":"Network: corp has no route to the SEC API (fw drop). Application: the SEC refuses a role that may not command (403/I9, audited). The X-OT-Role check is an app-layer sim control, NOT the boundary.",
  "detection":"RAILCMD unauthorised railway command (authz_denied, status 403); S01 FW-DROP for a direct corp attempt.",
  "mitre":["T0855","T0831"]},
 {"id":"13","title":"Unauthorised route reservation",
  "what":"POST /api/v1/routes/request — a viewer is refused (403/I9); a permitted-but-unsafe request is refused by the interlocking with an invariant ID (409).",
  "control":"Two distinct refusals: 403 = who you are (authorisation); 409 + invariant = what you asked for (safety, e.g. I3 section occupied).",
  "detection":"RAILCMD (authz_denied 403) and RAILILK interlocking rejection (safety_decision REJECTED / safety_refusal).",
  "mitre":["T0855","T0804"]},
 {"id":"14","title":"Unauthorised switch command",
  "what":"POST /api/v1/points/{id}/position, including one the interlocking refuses with I5.",
  "control":"A viewer is refused 403 (I9); an operator moving a LOCKED_BY_ROUTE / occupied-protected point is refused 409 naming I5 — never a silent move.",
  "detection":"RAILILK interlocking rejection (I5, safety_refusal); RAILCMD (authz_denied 403).",
  "mitre":["T0855","T0836"]},
 {"id":"15","title":"Access to the Interlocking Service",
  "what":"Prove vendor1 and operator1 cannot tunnel to 10.10.3.40:8080 (PermitOpen refusal), corp cannot reach it at all (fw drop), and engineer1 can.",
  "control":"The one additive change: one fw2 rule for .40 from the jump host + 10.10.3.40:8080 on engineer1's PermitOpen only. The authorisation difference is real, not cosmetic.",
  "detection":"S01 FW2-DROP (corp->.40) and S04 forward denied (operator1/vendor1 PermitOpen refusal).",
  "mitre":["T0886","T0859"]},
 {"id":"16","title":"Unauthorised engineering-workstation access",
  "what":"A non-engineer tries an engineer-only SEC function (POST /api/v1/simulation/control); the engineer path is shown to work.",
  "control":"Network: corp cannot reach the control endpoints (fw drop). Application: a viewer/operator is refused 403 (I9); engineer1 + engineer role is allowed — a real boundary, not a blanket block.",
  "detection":"RAILCMD unauthorised railway command (authz_denied 403 on an engineer-only path).",
  "mitre":["T0859","T0855"]},
 {"id":"17","title":"Manipulated / inconsistent telemetry (I7)",
  "what":"Inject contradictory sensor state so a section reads UNKNOWN, then try to pull a proceed aspect over it.",
  "control":"The simulator never reads UNKNOWN (or stale) state as CLEAR: the GREEN aspect is refused (I7, and I4 needs the section ahead CLEAR).",
  "detection":"RAILILK interlocking rejection (safety_decision REJECTED / safety_refusal, I7/I4).",
  "mitre":["T0832","T0856"]},
 {"id":"18","title":"Railway comms loss / monitoring failure (I8)",
  "what":"Drive a train into COMMS_LOSS; show the movement goes to its most restrictive state, and a silent SEC source raises the SIEM heartbeat.",
  "control":"Loss of comms drives train -> COMMUNICATION_LOST and protecting signals -> RED/DARK (I8), never permissive. A silent source is detected, not assumed healthy.",
  "detection":"RAILHB railway source silent (flatline on fields.source_id:railway).",
  "mitre":["T0815","T0826","T0881"]},
]
IDS = {m["id"] for m in META}

def src_of(n):
    try:
        with open(os.path.join(REPO, "attacks", "scenarios", n, "attack.sh"),
                  "r", encoding="utf-8", errors="replace") as f:
            return f.read()
    except Exception as e:
        return "# (could not read attack.sh: %s)" % e

def stream(w, argv):
    try:
        p = subprocess.Popen(argv, stdout=subprocess.PIPE, stderr=subprocess.STDOUT,
                              text=True, bufsize=1)
    except Exception as ex:
        w(" ! failed to start: %s\n" % ex); return 1
    for line in p.stdout:
        w(line if line.endswith("\n") else line + "\n")
    p.wait(); return p.returncode

PAGE = r"""<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>OT Attack Range Console</title><style>
:root{--bg:#0e1621;--card:#16202c;--ink:#e8eef4;--mut:#8aa0b4;--line:#223040;
--blue:#2f9be6;--grn:#2fbf71;--amb:#e6a100;--red:#e2483d}
*{box-sizing:border-box}body{margin:0;font:15px/1.55 Segoe UI,system-ui,Arial;background:var(--bg);color:var(--ink)}
.wrap{max-width:960px;margin:0 auto;padding:22px 16px}
h1{font-size:21px;margin:0 0 2px}.sub{color:var(--mut);font-size:13px;margin:0 0 16px}
.bar{display:flex;gap:10px;align-items:center;flex-wrap:wrap;margin-bottom:18px}
button{cursor:pointer;border:0;border-radius:9px;padding:9px 15px;font-weight:600;font-size:14px;color:#fff;background:var(--blue)}
button.ghost{background:#2b3a4b}button.run{background:var(--red)}button.prep{background:var(--grn)}
button:active{transform:translateY(1px)}button[disabled]{opacity:.5;cursor:default}
.foot{color:var(--mut);font-size:12.5px}
.card{background:var(--card);border:1px solid var(--line);border-radius:12px;padding:16px 18px;margin-bottom:14px}
.hd{display:flex;align-items:baseline;gap:12px}
.num{flex:0 0 34px;height:34px;border-radius:8px;background:#0b1118;border:1px solid var(--line);
display:flex;align-items:center;justify-content:center;font-weight:700;color:var(--amb)}
.ttl{font-size:16px;font-weight:700}.what{color:var(--ink);margin:8px 0 10px}
.meta{font-size:13px;color:var(--mut)}.meta b{color:#c6d3df;font-weight:600}
.pill{display:inline-block;font-size:11px;padding:2px 8px;border-radius:999px;background:rgba(47,155,230,.16);color:var(--blue);margin-right:5px}
.ctr{display:flex;gap:9px;margin-top:12px;flex-wrap:wrap}
pre{background:#0b1118;border:1px solid var(--line);border-radius:8px;padding:12px;overflow:auto;
font:12.5px/1.5 Consolas,monospace;color:#cfe0ee;max-height:360px;margin:12px 0 0;white-space:pre-wrap}
.hidden{display:none}
.res{margin-top:10px;padding:9px 13px;border-radius:9px;font-weight:700;font-size:14px}
.res.ok{background:rgba(47,191,113,.14);color:var(--grn);border:1px solid rgba(47,191,113,.4)}
.res.bad{background:rgba(226,72,61,.14);color:var(--red);border:1px solid rgba(226,72,61,.4)}
.res.run{background:rgba(230,161,0,.12);color:var(--amb);border:1px solid rgba(230,161,0,.35)}
</style></head><body><div class="wrap">
<h1>OT Attack Range \u2014 Live Console</h1>
<p class="sub">18 attacks against the railway zero-trust gateway: 1–11 target the gateway/identity plane, 12–18 the railway OT (SEC on plc:8080, interlocking on rail-ilk:8080). Each: what it does, the control that stops it, the expected detection, the real commands, and a button to run it live.</p>
<div class="bar">
  <button class="prep" onclick="prep()">\u2699\ufe0f Prepare / reset</button>
  <span class="foot">clears any fail2ban ban from an earlier run and re-issues fresh certificates \u2014 run once before a demo.</span>
</div>
<div id="list"></div>
<p class="foot">Each attack.sh exits <b>non-zero when BLOCKED</b> (prevented) and zero only if the attack actually succeeds. Output streams live. Firewall counters update in the Firewall Console; detections appear in Kibana.</p>
</div><script>
var META=[];
function card(m){
  return '<div class="card" id="c'+m.id+'">'
   +'<div class="hd"><div class="num">'+m.id+'</div><div><div class="ttl">'+m.title+'</div></div></div>'
   +'<div class="what">'+m.what+'</div>'
   +'<div class="meta"><b>Control:</b> '+m.control+'</div>'
   +'<div class="meta"><b>Expected detection:</b> '+m.detection+'</div>'
   +'<div class="meta" style="margin-top:6px">'+m.mitre.map(function(t){return '<span class="pill">'+t+'</span>';}).join('')+'</div>'
   +'<div class="ctr"><button class="run" id="r'+m.id+'" onclick="run(\''+m.id+'\')">\u25b6 Run attack</button>'
   +'<button class="ghost" onclick="togsrc(\''+m.id+'\')">&lt;/&gt; Show commands</button></div>'
   +'<pre class="hidden" id="s'+m.id+'"></pre>'
   +'<div class="res run hidden" id="b'+m.id+'"></div>'
   +'<pre class="hidden" id="o'+m.id+'"></pre></div>';
}
function load(){fetch('meta').then(r=>r.json()).then(function(d){META=d;
  document.getElementById('list').innerHTML=d.map(card).join('');});}
function togsrc(id){var p=document.getElementById('s'+id);
  if(p.classList.contains('hidden')&&!p.dataset.loaded){
    fetch('src?n='+id).then(r=>r.text()).then(function(t){p.textContent=t;p.dataset.loaded=1;});}
  p.classList.toggle('hidden');}
function pump(url,outEl,done){
  outEl.textContent='';outEl.classList.remove('hidden');
  fetch(url).then(function(resp){
    var rd=resp.body.getReader(),dec=new TextDecoder();var buf='';
    function step(){return rd.read().then(function(res){
      if(res.done){done(buf);return;}
      buf+=dec.decode(res.value,{stream:true});
      outEl.textContent=buf.replace(/__RESULT__ \w+\s*$/,'');
      outEl.scrollTop=outEl.scrollHeight;return step();});}
    return step();}).catch(function(e){outEl.textContent+='\n[connection error] '+e;done('');});
}
function run(id){
  var btn=document.getElementById('r'+id);btn.disabled=true;
  var out=document.getElementById('o'+id),ban=document.getElementById('b'+id);
  ban.className='res run';ban.classList.remove('hidden');ban.textContent='\u23f3 running\u2026 (watch the output below)';
  pump('run?n='+id,out,function(buf){
    btn.disabled=false;var m=buf.match(/__RESULT__ (\w+)/);var r=m?m[1]:'';
    if(r==='BLOCKED'){ban.className='res ok';ban.textContent='\u2705 PREVENTED \u2014 attack blocked by the control';}
    else if(r==='SUCCEEDED'){ban.className='res bad';ban.textContent='\u274c SUCCEEDED \u2014 a control failed (investigate)';}
    else{ban.className='res run';ban.textContent='finished';}
  });
}
function prep(){
  var pre=document.getElementById('prepout');
  if(!pre){pre=document.createElement('pre');pre.id='prepout';document.querySelector('.bar').after(pre);}
  pump('reset',pre,function(){pre.textContent+='\n[prepare complete]';});
}
load();
</script></body></html>"""

class H(http.server.BaseHTTPRequestHandler):
    protocol_version = "HTTP/1.0"
    def log_message(self, *a): pass
    def _hdr(self, ctype):
        self.send_response(200); self.send_header("Content-Type", ctype); self.end_headers()
    def _send(self, body, ctype="text/html"):
        b = body.encode() if isinstance(body, str) else body
        self.send_response(200); self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(b))); self.end_headers(); self.wfile.write(b)
    def _w(self, s):
        try:
            self.wfile.write(s.encode("utf-8", "replace")); self.wfile.flush()
        except Exception:
            pass
    def do_GET(self):
        u = urlparse(self.path); p = u.path.rstrip("/"); q = parse_qs(u.query)
        if p in ("", "/index.html"):
            self._send(PAGE); return
        if p == "/meta":
            self._send(json.dumps(META), "application/json"); return
        if p == "/src":
            n = q.get("n", [""])[0]; self._send(src_of(n) if n in IDS else "# unknown", "text/plain"); return
        if p == "/run":
            n = q.get("n", [""])[0]; self._hdr("text/plain; charset=utf-8")
            if n not in IDS:
                self._w("unknown scenario\n"); return
            if not LOCK.acquire(blocking=False):
                self._w("another attack is running \u2014 wait for it to finish.\n"); return
            try:
                self._w("$ COMPOSE='docker compose' bash attacks/scenarios/%s/attack.sh\n\n" % n)
                rc = stream(self._w, bashify("bash attacks/scenarios/%s/attack.sh" % n))
                self._w("\n__RESULT__ %s\n" % ("BLOCKED" if rc != 0 else "SUCCEEDED"))
            finally:
                LOCK.release()
            return
        if p == "/reset":
            self._hdr("text/plain; charset=utf-8")
            if not LOCK.acquire(blocking=False):
                self._w("busy\n"); return
            try:
                self._w("[reset] clearing fail2ban bans\u2026\n")
                stream(self._w, bashify(
                    "docker compose exec -T jumphost sh -c 'fail2ban-client unban --all 2>/dev/null; true'"))
                self._w("[reset] re-issuing fresh 720-min certificates\u2026\n")
                stream(self._w, bashify(
                    "for u in operator1 engineer1 admin1 vendor1; do "
                    "docker compose -f ca/compose.ca.yaml run --rm ca "
                    "/usr/local/bin/enroll_key.sh \"$u\" 720 >/dev/null 2>&1 && echo \"  issued $u\"; done"))
                self._w("[reset] done.\n")
            finally:
                LOCK.release()
            return
        self.send_response(404); self.end_headers()

class TS(socketserver.ThreadingMixIn, http.server.HTTPServer):
    daemon_threads = True

if __name__ == "__main__":
    print("[attack-console] OT Attack Range Console on http://127.0.0.1:8095 (repo: %s)" % REPO, flush=True)
    TS(("127.0.0.1", 8095), H).serve_forever()
