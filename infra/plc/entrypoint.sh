#!/bin/bash
# infra/plc/entrypoint.sh (owner: M1)
set -e

. /opt/route-init.sh          # OT host: route DMZ via fw2, no default route (no internet)
echo "[plc] routes:"; ip route || true

cd /opt/openplc/webserver

# --- First-boot: make the tank program the active, compiled runtime and turn on
#     the Modbus TCP server (:502) so the HMI can poll and attack #8 has a target.
#     OpenPLC keeps state in webserver/openplc.db (sqlite). We seed it once.
if [ ! -f /opt/openplc/.tank_loaded ]; then
    echo "[plc] first boot: compiling tank.st and enabling Modbus server"
    # Compile the ST into the OpenPLC runtime core (generates ./core/openplc).
    if [ -x ./scripts/compile_program.sh ]; then
        ./scripts/compile_program.sh tank.st || echo "[plc] WARN compile script returned non-zero"
    fi
    # Enable the Modbus TCP server on 502 and mark the program active.
    python3 - <<'PY' || echo "[plc] WARN db seed skipped"
import sqlite3, os, time
db = "openplc.db"
if os.path.exists(db):
    c = sqlite3.connect(db); cur = c.cursor()
    # Settings table stores runtime toggles; set Modbus enabled on 502.
    try:
        cur.execute("UPDATE Settings SET Value=? WHERE Key=?", ("true","Modbus_enabled"))
        cur.execute("UPDATE Settings SET Value=? WHERE Key=?", ("502","Modbus_port"))
    except Exception as e:
        print("settings:", e)
    # Register the program so the UI shows it as loaded.
    try:
        cur.execute("INSERT INTO Programs (Name, Description, File, Date_upload) VALUES (?,?,?,?)",
                    ("tank", "Safe water-tank sim (clamped 0-100%)", "tank.st", int(time.time())))
    except Exception as e:
        print("programs:", e)
    c.commit(); c.close()
PY
    touch /opt/openplc/.tank_loaded
fi

# Start the Flask web UI (:8080). The runtime (Modbus :502) is started from the
# UI's "Start PLC" button, or auto-resumes if it was running. For a fully
# headless start, the compiled ./core/openplc is launched in the background.
if [ -x /opt/openplc/webserver/core/openplc ]; then
    echo "[plc] starting runtime core (Modbus :502)"
    (/opt/openplc/webserver/core/openplc >/var/log/openplc-core.log 2>&1 &) || true
fi

echo "[plc] starting web UI on :8080"
exec python3 webserver.py
