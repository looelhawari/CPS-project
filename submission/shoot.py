import sys, time
from playwright.sync_api import sync_playwright

# shoot.py <prefix>  -> screenshots the 4 web apps into submission/screenshots/<prefix>_*.png
prefix = sys.argv[1] if len(sys.argv) > 1 else "shot"
targets = [
    ("kibana",    "http://127.0.0.1:5601/app/dashboards#/view/otgw-dashboard?_g=(time:(from:now-24h,to:now))", 11000),
    ("hmi",       "http://127.0.0.1:1880/tank",            6000),
    ("plc",       "http://127.0.0.1:8088/",               1500),
    ("guacamole", "http://127.0.0.1:8081/guacamole/",     4000),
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
            print(f"OK   {name:10s} -> {out}")
        except Exception as e:
            print(f"FAIL {name:10s} {type(e).__name__}: {str(e)[:80]}")
    b.close()
