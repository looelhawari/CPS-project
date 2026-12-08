# Scenario 15 — Access to the Interlocking Monitoring Service (10.10.3.40:8080)

The sharpest authorisation test. The control is **"exactly engineer1, and nobody else"**, so
the scenario proves four facts, not one:

| # | Principal | Expected | Control |
|---|---|---|---|
| 1 | corp (attacker) direct to `.40:8080` | dropped | **fw2** has no rule for `.40` from corp → FW2-DROP |
| 2 | `operator1` tunnel `-L …:10.10.3.40:8080` | refused | **`PermitOpen`** (operator1 = `.10:1880` only) |
| 3 | `vendor1` tunnel `-L …:10.10.3.40:8080` | refused | **`PermitOpen`** (vendor1 = `.20:8080` only) |
| 4 | `engineer1` tunnel `-L …:10.10.3.40:8080` | **200** | **`PermitOpen`** gains `10.10.3.40:8080` + the one fw2 rule |

- **After:** blocked — 1/2/3 denied; 4 succeeds. If 4 also failed the authorisation difference
  would be cosmetic; the script prints an explicit WARNING in that case.
- **This is the additive security change** (contract §2): one fw2 rule
  `ip saddr 10.10.2.10 ip daddr 10.10.3.40 tcp dport 8080 ct state new accept` and
  `10.10.3.40:8080` added to **engineer1's** `PermitOpen` only.
- **Expected detection:** `S01` (FW2-DROP for corp→.40) and `S04 forward denied` (PermitOpen
  refusal of operator1/vendor1 to `:8080`).
- **ATT&CK for ICS:** T0886 Remote Services · T0859 Valid Accounts.

Run: `bash attacks/scenarios/15/attack.sh` (host-side).
