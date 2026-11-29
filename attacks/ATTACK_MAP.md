# MITRE ATT&CK for ICS — scenario mapping (owner: M3)

Verify every T-code against the current matrix (attack.mitre.org/matrices/ics) before the
viva — MITRE renumbers.

| # | Scenario | ATT&CK for ICS technique(s) |
|---|----------|------------------------------|
| 1 | Direct corp→OT bypass | T0846 Remote System Discovery · T0840 Network Connection Enumeration |
| 2 | SSH password brute force | T0859 Valid Accounts · T0812 Default Credentials |
| 3 | TOTP replay / guess | T0859 Valid Accounts |
| 4 | SOCKS pivot to OT | T0886 Remote Services · T0846 Remote System Discovery |
| 5 | SSH agent hijack | T0859 Valid Accounts · T0866 Exploitation of Remote Services |
| 6 | Stolen key / expired cert | T0859 Valid Accounts |
| 7 | Vendor outside JIT window | T0859 Valid Accounts · T0886 Remote Services |
| 8 | Modbus from jump host | T0855 Unauthorized Command Message · T0869 Standard Application Layer Protocol |
| 9 | Log deletion | T0872 Indicator Removal on Host |
| 10 | Guacamole brute force | T0822 External Remote Services · T0859 Valid Accounts |
| 11 | Tunnel after window | T0886 Remote Services |

Tactics covered: Initial Access, Discovery, Lateral Movement, Execution, Evasion, Impair
Process Control (attempted, blocked).
