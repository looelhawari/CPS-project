# submission/screenshots/ — caption manifest (owner: WS6 submission)

Use these captions verbatim wherever an image from this folder appears in the
deck or the report. The point of this file is that two of these captures show a
process the project no longer runs, and nothing here may be presented as the
railway environment.

As of **8 December 2026** the railway signalling environment is under
construction and has never run, so **no railway screenshot exists or can exist.**
Do not re-label, crop or mock up any image below to stand in for one.

| File | Status | Caption to use |
|---|---|---|
| `01_HMI_live_tank.png` | **PREVIOUS ENVIRONMENT** | Previous/legacy environment: the Node-RED water-tank dashboard (retired December 2026). |
| `02_PLC_status.png` | **PREVIOUS ENVIRONMENT** | Previous/legacy environment: the water-tank simulator status page (retired December 2026). |
| `03_Guacamole_login.png` | Current | Apache Guacamole login with TOTP — unaffected by the change of protected environment. |
| `04_Kibana_before_attacks.png` | Current | SIEM dashboard before the attack run (measured on the water-tank environment). |
| `05_Kibana_after_attacks_detections.png` | Current | SIEM dashboard with the attack detections (measured on the water-tank environment). |

## Pending — not supplied, deliberately

No placeholder image is provided for any of these. They are listed so that a
reader can see what is missing rather than being shown something invented.

- **[PENDING]** Railway OCC overview screen.
- **[PENDING]** The OCC schematic line diagram.
- **[PENDING]** An interlocking refusal showing the invariant that produced it.

`shoot.py` is the tool that will capture them. It has **not** been run against
the railway environment — the services do not exist yet.
