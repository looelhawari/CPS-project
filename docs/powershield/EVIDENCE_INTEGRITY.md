# Evidence integrity log

A running record of places where the project's evidence was weaker than its claims,
how each was found, and what was done. Kept because the directive's hard constraints
require it:

> 9. Do not claim an attack was prevented without evidence.
> 13. Do not fabricate test results.
> 14. Do not hide limitations.
> 15. Do not treat successful container startup as proof of system correctness.

A green result is not the same as a correct result. Each entry below is a case where
the two came apart.

---

## EI-001 — Scenario 07 reported "prevented" for the wrong reason

**Found:** 2026-12-08, while verifying an unrelated fix to the attack console.
**Severity:** high — it affects one of the 11 results in the headline scorecard.
**Status:** fixed and guarded.

### What the scenario claimed

S7 tests just-in-time access control: a vendor presenting a certificate **outside**
their approved window must be refused. The setup mints a deliberately expired
certificate, then attempts a login with it.

### What actually happened

The CA step never ran. Its output was discarded with `>/dev/null 2>&1`, so the
failure was invisible:

```
$COMPOSE -f ca/compose.ca.yaml run --rm ca bash -lc '...'
    -> /bin/bash: /bin/bash: cannot execute binary file
```

The CA image's `ENTRYPOINT` is already `["/bin/bash"]`, so passing `bash -lc` produced
`/bin/bash bash -lc '...'` — bash trying to execute itself as a script. The expired
certificate was therefore never created, and the login attempt ran with **no key file
at all**:

```
Warning: Identity file /ca-keys/vendor1out not accessible: No such file or directory.
vendor1@10.10.2.10: Permission denied (publickey).
```

The scenario then reported:

```
[S7] BLOCKED: login outside the approved window denied (expired cert, no active grant)
```

**The verdict was right; the reason was not.** SSH refused a client that offered no
credential. That demonstrates nothing about certificate validity, JIT windows, or the
CA — the controls the scenario exists to test. Any other gateway, hardened or not,
would also have refused that login.

Worth stating plainly: this is a false *reason*, not a false *result*. The jump host's
configuration was never in doubt, and the other ten scenarios are unaffected. But
"11/11 prevented" was, for this one row, resting on an accident.

### The fix

1. **Correct invocation** — pass only the bash flags, since the entrypoint is bash:
   `run --rm ca -lc '...'`.
2. **A precondition that fails loudly.** The scenario now checks that the expired
   certificate and key actually exist and `exit 2`s if not:

   > Without it this scenario does not exercise certificate validity at all.

   A setup failure can no longer be laundered into a prevention claim.
3. **The certificate is printed as evidence**, so the reader can confirm the control
   under test is validity and nothing else — correct principal, correct signing CA,
   only the window wrong:

   ```
   Key ID: "vendor1-outside"
   Signing CA: ED25519 SHA256:fzWGMUTvZC1nJAgsUWXBafE/DDkSI+NK3ZXQiwhZRxo
   Valid: from 2020-01-01T02:00:00 to 2020-01-01T03:00:00
   Principals:
           vendor1
   ```

After the fix the scenario still reports BLOCKED — now because the jump host rejected
a properly formed certificate from the right CA whose validity window closed in 2020.
That is the control working.

### Why it stayed hidden

Three things had to line up, and all three are general lessons:

* **Output suppression on a setup step.** `>/dev/null 2>&1` on the part that *creates
  the attack conditions* means a broken attack looks like a defeated one.
* **The pass condition was a negative.** The scenario asserts the absence of
  `GOT_IN`. Absence is satisfied by the attack never happening, so a negative
  assertion needs a positive precondition to be meaningful.
* **No one re-read the output.** The warning line was printed on every run; the
  scenario's own `tail -3` was showing it. It read as noise.

### Applied to the rest of the project

* Every scenario whose pass condition is an absence should assert its preconditions.
  **Now audited across all 11 — see EI-006.** EI-001 was not unique: S6 was broken
  the same way, and six more had weaker versions of the gap.
* The same rule is already built into the new PowerShield code: the detection engine's
  `PS-PROC-003` reports a failure-to-clear rather than treating silence as success, and
  the SOAR records an unimplemented executor as **failed** rather than executed.

---

## EI-002 — `docker build` succeeded and the artifact was unusable

**Found:** 2026-12-08, during the IEC 61850 spike.
**Severity:** medium — no claim had been published yet.
**Status:** fixed; health-check policy changed as a result.

libIEC61850 v1.6.2.1 built cleanly, the image was produced, and the container started.
`import pyiec61850` then failed:

```
ImportError: /opt/iec61850/python/_pyiec61850.so: undefined symbol: GoosePublisher_createRemote
```

The public headers declare the R-GOOSE constructors unconditionally while their
sources only compile when mbedtls is present, so SWIG wrapped two symbols the library
never exports. A two-line `%ignore` patch fixed it.

**Consequence adopted:** an IED's health check is *"imports its bindings and completes
one MMS transaction"*, never *"the container is running"*. This is hard constraint 15
in its most literal form — the build was green, the container was up, and the thing
did not work.

---

## EI-004 — The detector called a textbook protection operation an attack

**Found:** 2026-12-08, on the first live physics test of the full loop.
**Severity:** high — it was the detection engine's core premise that was wrong.
**Status:** fixed, and the fix is verified in both directions.

### What happened

A 3-phase fault was injected at `BUS_F1`. The protection worked perfectly: feeder
current rose from 0.119 kA to 6.178 kA (×51.9), `IED_F1_PROT`'s ANSI 50 element
tripped, `CB_F1` opened, the faulted feeder was isolated, the other three stayed
energised and the busbar recovered to 1.0117 pu.

The detector raised **two detections** on it — `PS-PROC-002` ("breaker command
forged as protection-originated", severity 95) and `PS-PROC-003` ("protection
tripped but breaker did not open", severity 100).

Both were false. This is worse than a missed detection: a platform that cries
attack every time protection does its job will be switched off by the first
operator who sees it, and then it catches nothing at all.

### The actual defect

The detector assumed events arrive in causal order. They do not. The collector
reads the two NDJSON evidence files in a fixed order — `electrical.ndjson` before
`protection.ndjson` — so within one collection cycle the breaker-open is ingested
*before* the relay trip that caused it. The detector therefore saw:

1. an open claiming `source=protection` with no trip in memory → **forged** (002);
2. the trip arriving afterwards, with the open already consumed and not credited
   to it → **no clearance observed** → after the timeout, **failure to trip** (003).

One ordering assumption, two contradictory verdicts on the same correct operation.

### The fix

Four changes, all in [`detector.py`](../../powershield/platform/detector/detector.py):

| Change | Why |
|---|---|
| **Deferred judgement.** An open is parked in a `PENDING` queue with a `due` time and judged only after `PS_JUDGE_DELAY_S` (20 s). | A verdict is only sound once the corroborating window has actually elapsed. Judging on arrival judges on partial information. |
| **Symmetric memory.** `record_trip` now reconciles against an open already seen within `CAUSE_WINDOW_S` and withdraws the pending `awaiting_clear`. | Causality has to be matchable from whichever side arrives first. |
| **Batch ordering** by `(ts, id)` before evaluation. | Removes the collector's file-read order as a variable. |
| **`PS_CLEAR_TIMEOUT_S` 6 s → 20 s**, with a startup warning if it is ever set at or below `CAUSE_WINDOW_S`. | A clearance timeout shorter than the causality window can only produce false positives. The two are not independent knobs and the code now says so. |

### Verified in both directions

Fixing a false positive by blunting the rule is not a fix. All five cases were
re-run against the live loop:

| # | Stimulus | Expected | Observed |
|---|---|---|---|
| A | Legitimate 3ph fault at `BUS_F2`, relay trips, breaker clears | no detection | `CB_F2 opened and is explained (relay=IED_F2_PROT, 0.35s ago)` — **0 detections** |
| B | `CB_F3` opened with `source=hmi`, no fault, no trip | PS-PROC-001 | fired, severity 90, incident 7 |
| C | `CB_F4` opened with `source=protection`, no trip | PS-PROC-002 | fired, severity 95, incident 8 |
| D | Real fault at `BUS_F3` with `CB_F3`'s mechanism failed | PS-PROC-003 | fired 25 s after the trip, severity 85 |
| E | PS-PROC-001 then PS-PROC-002 on the same breaker | one incident, headline = worse rule | incident 9, title escalated 90 → 95 |

### Why it stayed hidden

* **The unit tests fed the detector events in causal order**, because that is the
  order a human writes them in. The defect lived entirely in the ingest path's
  ordering, which no unit test touched. Tests written from the same mental model
  as the code cannot falsify that model.
* **There had been no legitimate operation to get wrong.** Every earlier test was
  an attack, so every detection was a true positive and the rule looked sound.
  A detection engine is only half-tested until the benign case is tested too.
* **Both false positives were high severity.** Severity 95 and 100 read as
  confirmation, not as a signal to check the premise.

### Case D needed a new capability, and that is the honest part

`PS-PROC-003` had never once fired correctly — only as this false positive. To test
it without faking data, the twin gained the ability to model a breaker that
acknowledges a command and does not move (`POST /breaker_mechanism`), which is a
real plant condition and the reason ANSI 50BF breaker-failure protection exists.
The detector deliberately does **not** key the rule on the twin's
`breaker_failed_to_operate` event: a trip command blocked on the wire by an
attacker produces no such event at all, and the rule has to catch that case too.

Observed, with `CB_F3`'s mechanism failed and a real 1.401 kA fault on `BUS_F3`:

```
TRIP IED_F3_PROT -> open CB_F3: 51 inverse-time overcurrent
     (IEC-SI, TMS=0.1): 0.916 kA at 2.04x pickup, characteristic time 0.98 s
breaker CB_F3 FAILED TO OPERATE (commanded OPEN, source=protection) tick=711
DETECTION PS-PROC-003 -> incident 7 (severity 95, stage impair_process_control)
```

**A limitation this exposed, not solved:** upstream backup protection did not clear
the fault either. At 0.916 kA the transformer relay's graded 51 element needs tens
of seconds, so the fault was still on the system when it expired by duration. The
grading is correct for a close-in fault and too slow for this one; dedicated
breaker-failure protection is not implemented. Recorded, not fixed.

---

## EI-005 — `.git/info/exclude` silently hid every new PowerShield file

**Found:** 2026-12-08, immediately before committing the EI-004 fix.
**Severity:** high, as an evidence risk — zero impact, because it was caught first.
**Status:** removed, with a note left in the file explaining why.

A bare `powershield/` line had been added to `.git/info/exclude`. As a gitignore
pattern without a leading slash it matches a directory of that name at **any**
depth, so it hid both `powershield/**` and `docs/powershield/**` — the electrical
twin, the collector, the protection module, the IEC 61850 spike and this file.

Files already committed stayed visible as `M`, so `git status` looked entirely
normal:

```
 M powershield/platform/backend/app/db.py
 M powershield/platform/detector/detector.py
```

while `git check-ignore -v` told the real story:

```
.git/info/exclude:7:powershield/    docs/powershield/EVIDENCE_INTEGRITY.md
.git/info/exclude:7:powershield/    powershield/sim/electrical/service.py
```

**Why this belongs in an evidence log.** `git add -A && git commit` would have
reported success and captured only the six already-tracked files. The repository
would then document a verified fix whose code was not in it — a claim with no
artefact behind it, which is exactly what constraints 9 and 13 forbid. The failure
mode is silent by construction: the thing that would have told you is the file that
is doing the hiding.

**Consequence adopted:** project-wide ignores belong in the tracked `.gitignore`,
which is reviewable and travels with a clone. `.git/info/exclude` is local-only and
invisible to review; it now carries a comment saying so. Before any commit that is
cited as evidence, confirm the new files are actually staged rather than assuming a
clean `git status` means what it appears to mean.

---

## EI-006 — Precondition audit of all 11 attack scenarios

**Found:** 2026-12-08, as the follow-up EI-001 recorded as an open item.
**Severity:** high — it concerns the headline "11/11 prevented" scorecard.
**Status:** all 11 audited; 8 strengthened and each re-verified in isolation.

EI-001 established the failure mode: a scenario whose pass condition is *the attack
did not succeed* is also satisfied when the attack was **never mounted**. This audit
applied that test to every scenario. EI-001 was not unique.

### The one that was already broken, like S7

**S6 (expired cert reuse)** depended on `/ca-keys/operator1exp{,-cert.pub}`, which a
comment claimed the CA bench "pre-issues". It did not — the files never existed:

```
$ ssh-keygen -L -f /ca-keys/operator1exp-cert.pub
operator1exp-cert.pub MISSING
```

So the login failed for having **no key at all**, and the scenario reported "expired
certificate rejected". Identical to EI-001 on S7, and confirmed live. Fixed exactly
as S7 was: mint the expired cert inline (`-V 20200101000000:20200101010000`), assert
it exists or `exit 2`, and print it as evidence. After the fix the block is earned —
a correctly-formed cert from the right CA, principal `operator1`, window closed in
2020, rejected at publickey.

### Six more with weaker versions of the gap

| Scenario | Pass was | Added positive anchor |
|---|---|---|
| **S3** TOTP replay | replay rejected | assert the **first** use returned 200 — a rejected replay proves reuse-prevention only if the first use worked |
| **S4** SOCKS pivot | `-D` refused | inspect the session's own log for an auth failure; the block counts only if the SSH session authenticated and solely the channel was refused (`administratively prohibited`) |
| **S11** JIT reaper | no session after expiry | assert a session **existed** before expiry (`up_before>0`); otherwise the reaper tore down nothing |
| **S1** corp→OT | OT unreachable from corp | prove the same endpoints are **UP from the jump host** (the allowed path), so filtering is distinguished from a dead host |
| **S8** Modbus from jump host | 502 blocked | prove the **allowed** port 8080 is UP from the jump host, so fw2 is shown filtering *selectively* |
| **S2** SSH brute force | no valid password | require hydra to have **reached sshd** — `does not support password authentication (method reply 4)` is the control enforced, not a network block |
| **S10** Guacamole brute force | no token | require the login endpoint **probe** to return a real status (403), not `000` |

Each now fails loudly (`exit 2`, "SETUP FAILED") when its own precondition is unmet,
instead of banking an unearned prevention. **S5, S7 and S9 needed no change**: S5
reads the live `sshd -T` policy as a positive anchor, S7 was fixed under EI-001, and
S9's pass is already positive (the marker must survive in the SIEM).

### Verified, each in isolation

All 11 were re-run one at a time (isolation matters — see EI-007) with the ban
cleared and fresh TOTP windows. Every one now prevents **for the right reason**:
S1 `UP UP` from the jump host while corp is filtered; S2 `method reply 4`; S3
first-use 200 / replay 000; S4 `channel open failed: administratively prohibited`;
S6 and S7 expired cert rejected at publickey; S8 `502 BLOCKED` while `8080 UP`; S10
probe 403 then 0 found; S11 `up_before=1 up_after=0`.

### A mistake I made during this audit, kept as its own lesson

My first S4 anchor used `pgrep -u operator1 sshd` on the jump host to prove auth
succeeded. It matched a **stale session from S3** (both use `operator1`) and passed
on the wrong login. And my first S2 anchor demanded hydra print "target completed",
which it never does when the server refuses the password method outright — so it
mislabelled the *control working* as a setup failure. Both are the same error in
miniature: **an anchor that is not tightly bound to the specific fact it claims to
prove is itself a false signal.** The fixes bind to the right fact — S4 inspects the
session's own log, S2 treats "does not support password authentication" as the proof.

---

## EI-007 — fail2ban could silently contaminate the back half of the suite

**Found:** 2026-12-08, during the EI-006 re-runs, when manual back-to-back runs
produced a `Connection refused` that I almost banked as a prevention.
**Severity:** medium — latent; it depended on timing and had not been shown to fire
in a real run, but the whole back half of the scorecard was resting on luck.
**Status:** removed at the source in the harness.

fail2ban on the jump host has **bantime 900 s** (findtime 60 s, maxretry 5). The
`run_all.sh` inter-scenario gap is the detection poll — **at most ~150 s**. Once the
attacker IP is banned, the ban outlives the gap by a factor of six, so every later
scenario that connects from the attacker (**S3, S4, S6, S7, S11**) would get its TCP
connection refused by the ban and report "prevented" — because of the ban, not its
own control. That is EI-001 replicated across five rows at once.

It had not been proven to fire in a clean run (the legitimate scenarios mostly
authenticate with valid certs, which does not count toward the ban, and S2's failures
land at the very end of its own run). But "mostly" and "had not been shown to" are
not evidence of correctness — the suite's integrity was resting on the ban window
and the poll gap never crossing, which nothing enforced.

**Fix:** `run_all.sh` now clears the attacker's ban (`fail2ban-client set sshd
unbanip 10.10.1.66`) before every scenario. S2 is still expected to *leave* a ban —
that is S2 working — but it no longer leaks into S3+. Each prevention is now
attributable to the scenario's own control. The EI-006 anchors are the backstop: even
if a ban slipped through, S3/S4 would now report SETUP FAILED rather than a false
block, because a refused connection is no longer mistaken for an enforced control.

---

## EI-003 — Known soft spots, not yet resolved

Listed so they are not mistaken for solved problems.

| # | Issue | Why it matters |
|---|---|---|
| 1 | **Scenario 05 detects on a decoy.** The detection fires on a socket the attack script itself creates, so what is measured is partly the harness, not the control. | Inflates the detection result for that row. Needs re-instrumentation against a real artefact. |
| 2 | **All ElastAlert rules are `alert: [debug]`.** "Detected" means a rule matched and wrote to the writeback index — no response, no notification. | "11/11 detected" must be read as "11/11 matched a rule", which is a weaker statement than it sounds. |
| 3 | **auditd falls back to inotify under WSL2.** | Host-level detections rest on a weaker mechanism than the rule names imply. |
| 4 | ~~The other 10 scenarios' preconditions are unaudited.~~ **Resolved — see EI-006 and EI-007.** All 11 audited; S6 was broken like S7, six more hardened, fail2ban contamination removed at the source. **Re-scored through `run_all.sh`: 11/11 prevented, 11/11 detected, MTTD 41.2 s** (tag `postaudit_2ce4aa9`), so the hardened anchors and the per-scenario unban hold end to end. The absolute MTTD still carries the ELK-settling caveat (soft spot 5). | — |
| 5 | **Detection latency measured while ELK is settling is invalid.** ES alone drew 418 % CPU at startup; see [`RESOURCE_BUDGET.md`](RESOURCE_BUDGET.md) §4.1. | Any MTTD taken under CPU starvation measures the laptop. Such numbers must be discarded, not reported. |
| 6 | **No gateway container has a `mem_limit`.** | Not an evidence problem directly, but a leak can kill the VM mid-run and produce a spurious "attack succeeded". |
| 7 | **No dedicated breaker-failure (ANSI 50BF) protection.** Surfaced by EI-004 case D: with a failed mechanism, graded upstream backup was far too slow to clear a 0.916 kA fault. | The twin can now create the condition and the detector reports it, but the *electrical* response to it is absent. Do not describe the protection scheme as complete. |
| 8 | **The backend has no schema migration system.** `create_all` plus a small list of additive `ADD COLUMN IF NOT EXISTS` statements in [`db.py`](../../powershield/platform/backend/app/db.py). | Handles added columns only. A rename or retype would need Alembic and would currently fail silently against an existing lab database holding evidence. |
| 9 | **Incident correlation on an explicit `correlation_id` has no time bound** — any non-closed incident with a matching id absorbs a later detection regardless of age. | Deliberate, so a slow campaign stays one incident. Harmless while ids are minted per-event at second resolution, but a stable id plus an incident nobody closes would merge unrelated activity. |

---

## How to add an entry

When a result turns out to be right for the wrong reason, or an artefact passes a
check it should have failed: record what was claimed, what actually happened, the fix,
**and why it stayed hidden**. The last part is the useful one — it is what stops the
next instance.
