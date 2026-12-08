# submission/shoot.py (owner: WS6 submission) — capture the lab's web UIs for the deck/report.
#
# The railway targets below are captured from the RUNNING lab. Bring it up first
# (`docker compose up -d fw2 plc hmi rail-ilk`) and open the local ends with
# `bash integration/view.sh start`, which relays 1880/8088/8089 to 127.0.0.1.
# If a target is not up this prints FAIL and writes nothing — that is the correct
# outcome. Never substitute an invented or re-labelled image. See CAPTIONS.md.
#
# No OT service is published to the host (a frozen security guarantee), so the
# 127.0.0.1 ports below are LOCAL ENDS OF SSH TUNNELS opened through the jump
# host, not direct container ports. Open them first, e.g.:
#   ssh -L 1880:10.10.3.10:1880 operator1@<jumphost>      # OCC
#   ssh -L 8088:10.10.3.20:8080 engineer1@<jumphost>      # SEC API
#   ssh -L 8089:10.10.3.40:8080 engineer1@<jumphost>      # interlocking (engineer1 only)
# The local port numbers are this script's own convention; change them to match
# whatever you forwarded.

import sys, time
from playwright.sync_api import sync_playwright

# shoot.py <prefix>  -> screenshots the web apps into submission/screenshots/<prefix>_*.png
prefix = sys.argv[1] if len(sys.argv) > 1 else "shot"
targets = [
    # name                url                                                                  settle_ms
    ("kibana",            "http://127.0.0.1:5601/app/dashboards#/view/otgw-dashboard?_g=(time:(from:now-24h,to:now))", 11000),
    ("guacamole",         "http://127.0.0.1:8081/guacamole/",                                    4000),
    ("fwpanel",           "http://127.0.0.1:8090/",                                              3000),
    ("attack_console",    "http://127.0.0.1:8095/",                                              3000),
    # --- Railway OCC: every page. ?role=engineer where the page needs it, so the
    #     capture shows the real authorised view rather than a 403 panel.
    ("occ_overview",      "http://127.0.0.1:1880/#/overview",                                    6000),
    ("occ_network",       "http://127.0.0.1:1880/#/network",                                     6000),
    ("occ_trains",        "http://127.0.0.1:1880/#/trains",                                      5000),
    ("occ_stations",      "http://127.0.0.1:1880/#/stations",                                    5000),
    ("occ_signals",       "http://127.0.0.1:1880/#/signals",                                     5000),
    ("occ_tracks",        "http://127.0.0.1:1880/#/tracks",                                      5000),
    ("occ_routes",        "http://127.0.0.1:1880/#/routes",                                      6000),
    ("occ_alarms",        "http://127.0.0.1:1880/#/alarms",                                      5000),
    ("occ_timeline",      "http://127.0.0.1:1880/#/timeline",                                    5000),
    ("occ_simulation",    "http://127.0.0.1:1880/?role=engineer#/simulation",                    5000),
    ("occ_security",      "http://127.0.0.1:1880/?role=engineer#/security",                      5000),
    # --- the services behind it ---
    ("sec_health",        "http://127.0.0.1:8088/healthz",                                       1500),
    ("sec_state",         "http://127.0.0.1:8088/api/v1/state",                                  2000),
    ("ilk_invariants",    "http://127.0.0.1:8089/ilk/invariants",                                2000),
]
import os
outdir = os.path.join(os.path.dirname(__file__), "screenshots")
os.makedirs(outdir, exist_ok=True)

with sync_playwright() as pw:
    import os as _os
    chrome = _os.path.expandvars(r"%LOCALAPPDATA%\ms-playwright\chromium-1148\chrome-win\chrome.exe")
    b = pw.chromium.launch(headless=True, executable_path=chrome, args=["--ignore-certificate-errors","--no-sandbox"])
    pg = b.new_page(viewport={"width":1440,"height":900}, ignore_https_errors=True)
    for name, url, settle in targets:
        try:
            pg.goto(url, wait_until="domcontentloaded", timeout=30000)
            pg.wait_for_timeout(settle)   # let JS dashboards render
            out = os.path.join(outdir, f"{prefix}_{name}.png")
            pg.screenshot(path=out, full_page=False)
            print(f"OK   {name:14s} -> {out}")
        except Exception as e:
            print(f"FAIL {name:14s} {type(e).__name__}: {str(e)[:80]}")
    b.close()
