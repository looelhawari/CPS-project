# MITRE ATT&CK for ICS — scenario mapping (owner: M3)

Verify every T-code against the current matrix (attack.mitre.org/matrices/ics) before the
viva — MITRE renumbers.

| # | Scenario | ATT&CK for ICS technique(s) |
|---|----------|------------------------------|
| 1 | Direct corp→OT bypass (OCC/SEC) | T0846 Remote System Discovery · T0840 Network Connection Enumeration |
| 2 | SSH password brute force | T0859 Valid Accounts · T0812 Default Credentials |
| 3 | TOTP replay / guess | T0859 Valid Accounts |
| 4 | SOCKS pivot to OT | T0886 Remote Services · T0846 Remote System Discovery |
| 5 | SSH agent hijack | T0859 Valid Accounts · T0866 Exploitation of Remote Services |
| 6 | Stolen key / expired cert | T0859 Valid Accounts |
| 7 | Vendor outside JIT window | T0859 Valid Accounts · T0886 Remote Services |
| 8 | Modbus 502 from jump host (absent in railway OT) | T0855 Unauthorized Command Message · T0869 Standard Application Layer Protocol |
| 9 | Log deletion | T0872 Indicator Removal on Host |
| 10 | Guacamole brute force | T0822 External Remote Services · T0859 Valid Accounts |
| 11 | Tunnel after window | T0886 Remote Services |
| 12 | Unauthorised signal command | T0855 Unauthorized Command Message · T0831 Manipulation of Control |
| 13 | Unauthorised route reservation | T0855 Unauthorized Command Message · T0804 Block Reporting Message |
| 14 | Unauthorised switch command | T0855 Unauthorized Command Message · T0836 Modify Parameter |
| 15 | Access to the Interlocking Service | T0886 Remote Services · T0859 Valid Accounts |
| 16 | Unauthorised engineering-workstation access | T0859 Valid Accounts · T0855 Unauthorized Command Message |
| 17 | Manipulated / inconsistent telemetry (I7) | T0832 Manipulation of View · T0856 Spoof Reporting Message |
| 18 | Railway comms loss / monitoring failure (I8) | T0815 Denial of View · T0826 Loss of Availability · T0881 Service Stop |

Tactics covered: Initial Access, Discovery, Lateral Movement, Execution, Evasion, Impair
Process Control (attempted, blocked). Scenarios 12-18 add railway-OT command/manipulation
techniques; each is refused at the gateway (network/identity) and/or by the interlocking
engine (safety invariant), reported as two separate layers.
