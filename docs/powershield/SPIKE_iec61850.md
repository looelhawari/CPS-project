# SPIKE — IEC 61850 IEDs as Docker containers, driven from Python

**Date:** 2026-12-08 · **Scope:** de-risking one high-risk dependency of the approved Phase 1 architecture (sections C.2 "Automation (IEDs)" and D "IEC 61850 stack").
**Question:** can we run IEC 61850 IEDs as Docker containers on this laptop, and from Python?
**Answer:** **yes for MMS and GOOSE; no for full-rate Sampled Values.**

Artifacts: `powershield/sim/ied/` (Dockerfile, Dockerfile.sv, 4 Python IED scripts, 1 C benchmark, 4 compose topologies, README).
Nothing outside `powershield/sim/ied/` and this file was changed. Nothing was committed or pushed.

> **Honesty framing (project directive).** Everything below is an **IEC 61850-based
> simulation**. Nothing here is conformance tested and it must never be called
> "IEC 61850 conformant". All traffic stayed inside Docker on this laptop; no real
> device or utility network was contacted, scanned or targeted.

---

## 1. Verdicts

| Capability | Verdict | One-line basis |
|---|---|---|
| **Build libIEC61850 in a container** | **GO** | v1.6.2.1 builds clean in Debian bookworm-slim; 886 s cold, 227 MB runtime image. One upstream bug found and fixed in 2 lines. |
| **MMS (TCP 102) server + client, from Python** | **GO** | Verified: association, GetServerDirectory, read FC=MX and FC=ST, **Operate** a control object, server-side control handler fired, state applied, readback confirmed. Needs **no** extra capabilities. |
| **GOOSE pub/sub (L2 multicast 0x88B8), from Python** | **GO** | Verified on a **plain user-defined Docker bridge** with `cap_drop: ALL` + `cap_add: [NET_RAW]`. Confirmed by subscriber decode *and* independent `tcpdump` hex. No macvlan, no `network_mode: container:`, no `--privileged`. |
| **Python bindings** | **GO-WITH-CAVEATS** | Upstream SWIG bindings work for MMS + GOOSE *after a required patch*, and expose **no SV at all**. The PyPI `pyiec61850` package is stale (1.5.2a1). A third-party wheel (`pyiec61850-ng`) imports cleanly and does expose SV, but is "experimental". |
| **Sampled Values at 4000 Hz** | **NO-GO** (as a measurement path) · GO-WITH-CAVEATS as IDS test traffic | Achieves the *average* rate (3998.7 Hz) but **mean lateness 3.3 ms, max 47 ms, 49.5 % of frames late by >1 sample period** against a 250 µs budget. Costs ~1.2 CPU cores (pub + sub) for one stream. |
| **Resource budget for 5–10 IEDs** | **GO** | One idle Python IED = **10.0 MiB RSS / ~4.8 % of one core**. Ten ≈ 100 MiB. Trivial against the Docker VM's 7.43 GiB. |

**One finding that changes a Phase 1 assumption:** the Docker Desktop WSL2 VM on this
machine has **8 CPUs and 7.43 GiB of RAM**, not 16 GB. Section D's "continuous
footprint ≈ 9–12 GB" **does not fit** in what Docker currently gets. See §8.

---

## 2. Environment (verified)

```
docker version        -> Client 29.4.1 / Server: Docker Desktop 4.71.0 (225177), engine 29.4.1
                         containerd v2.2.3, runc 1.3.5, OS/Arch linux/amd64, context desktop-linux
docker host (WSL2 VM) -> nproc = 8
                         MemTotal:  7790808 kB  (7.43 GiB)
                         MemAvailable: 6478036 kB
```

Two toolchain facts that affect how we write build/compose files:

* **No BuildKit / buildx** — `docker build --progress=plain` fails with `unknown flag: --progress`;
  only the legacy builder is available. So: no `# syntax=` directives, no `--mount=type=cache`.
* **No Compose plugin** — `docker compose` is `unknown command`; only the standalone
  **`docker-compose` v5.1.3** binary exists. Use `docker-compose -f ...`.

---

## 3. Upstream reality check (not from memory — queried today)

| Thing | Current state (2026-12-08) | Notes |
|---|---|---|
| `mz-automation/libiec61850` git tags | latest release tag **`v1.6.2.1`** (then v1.6.2, v1.6.1, v1.6.0, v1.5.3 …) | Pinned the spike to `v1.6.2.1`, commit `6e7a603c771d6124cd3cafea7ec38b7e0f2e7aaf` |
| Licence | **GPLv3** — repo ships `COPYING` = GNU GPL v3; README: "open-source (GPLv3) implementation … For commercial projects, licenses and support are provided by MZ Automation GmbH" | Matches the audit. Internal-research-only assumption holds; copyleft attaches on distribution. |
| PyPI **`pyiec61850`** (upstream SWIG, packaged) | **`1.5.2a1`** — alpha, built against libiec61850 **1.5.2**, cp36–cp312 manylinux2014 wheels only | **Stale by 4 minor releases.** Do not use. |
| PyPI **`pyiec61850-ng`** | **`1.6.1.10`**, GPLv3, `>=3.9`, cp39–cp314, manylinux_2_28 **and win_amd64** wheels. Repo `github.com/f0rw4rd/pyiec61850-ng`. Its own README opens with *"This library is experimental. Use at your own risk. No warranty of any kind is provided."* | Tracks libiec61850 **1.6.1** (version scheme = `LIBIEC_VERSION.REVISION`). Verified installable + importable, see §5. |
| PyPI **`iec61850`** | **`0.16.0`**, **MIT OR Apache-2.0**, pre-alpha, cp311-abi3 wheels (Linux + Windows). A Python facade over the author's independent Rust `iec61850-*` crates. | **MMS-only by design.** Its own description: *"Out of scope by design: GOOSE (IEC 61850-8-1) and Sampled Values (IEC 61850-9-2) are hard-real-time L2 protocols … Their timing budgets fit Rust + SCHED_FIFO, not a GIL-bound runtime"*. Interesting as a **non-GPL** MMS escape hatch; useless for GOOSE/SV. Not functionally tested in this spike. |

That third row is worth noting independently of this spike: it is a real, OSI-licensed
alternative *for the MMS half only*, and its author's reasoning about Python and
GOOSE/SV timing is independently confirmed by our own SV measurements in §7.

---

## 4. The Dockerfile that worked

Image: `powershield/ied:1.6.2.1`. **Cold build 886 s (14 min 46 s) wall; runtime image 227 MB; build stage 933 MB.** 39 C example binaries built.

```dockerfile
# PowerShield OT — simulated IEC 61850 IED base image
#
# LICENCE NOTE: libIEC61850 is GPLv3 (or commercial from MZ Automation).
# INTERNAL RESEARCH / SIMULATION USE ONLY. Anything linking against
# libiec61850 (including the SWIG bindings and any Python that imports them)
# inherits GPLv3 obligations if ever distributed.
# This is an "IEC 61850-based simulation" image, NOT conformance tested.

# ---------------------------------------------------------------- build stage
ARG DEBIAN_TAG=bookworm-slim
FROM debian:${DEBIAN_TAG} AS build

# Pinned upstream git tag. v1.6.2.1 was the latest release tag at 2026-12-08.
ARG LIBIEC61850_TAG=v1.6.2.1

RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      build-essential cmake git swig python3-dev ca-certificates \
 && rm -rf /var/lib/apt/lists/*

WORKDIR /src
RUN git clone --depth 1 --branch "${LIBIEC61850_TAG}" \
      https://github.com/mz-automation/libiec61850.git . \
 && git rev-parse HEAD > /src/LIBIEC61850_COMMIT

# UPSTREAM BUG WORKAROUND (verified on v1.6.2.1, 2026-12-08).
# goose_publisher.h / goose_receiver.h declare GoosePublisher_createRemote and
# GooseReceiver_createRemote unconditionally, but r_session/*.c is only
# compiled when WITH_MBEDTLS is set, and third_party/mbedtls ships as a README
# only. SWIG therefore wraps two symbols that libiec61850.so never exports and
# `import pyiec61850` dies with:
#     ImportError: _pyiec61850.so: undefined symbol: GoosePublisher_createRemote
# We only need L2 GOOSE, not R-GOOSE, so tell SWIG to skip them.
RUN sed -i '/^%module/a %ignore GoosePublisher_createRemote;\n%ignore GooseReceiver_createRemote;' \
      pyiec61850/iec61850.i \
 && grep -c '%ignore Goose.*_createRemote' pyiec61850/iec61850.i

RUN cmake -S . -B build \
      -DCMAKE_BUILD_TYPE=Release \
      -DBUILD_EXAMPLES=ON \
      -DBUILD_PYTHON_BINDINGS=ON \
      -DCMAKE_INSTALL_PREFIX=/usr/local \
 && cmake --build build -j"$(nproc)" \
 && cmake --install build

# Collect the example binaries into one flat directory.
RUN mkdir -p /opt/iec61850/bin \
 && find build/examples -maxdepth 3 -type f -perm -u+x \
      ! -name '*.cmake' ! -name '*.c' -exec cp -n {} /opt/iec61850/bin/ \; \
 && ls -1 /opt/iec61850/bin | sort > /opt/iec61850/EXAMPLES.txt

# The SWIG module. Copied explicitly rather than trusting the CMake install
# path, because Debian's sysconfig platlib is not on the default sys.path.
RUN mkdir -p /opt/iec61850/python \
 && cp build/pyiec61850/pyiec61850.py build/pyiec61850/_pyiec61850*.so \
       /opt/iec61850/python/

# -------------------------------------------------------------- runtime stage
FROM debian:${DEBIAN_TAG} AS runtime

# python3 = bindings; iproute2 + tcpdump = L2/GOOSE diagnostics in-container.
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 libstdc++6 iproute2 tcpdump \
 && rm -rf /var/lib/apt/lists/*

COPY --from=build /usr/local/lib/libiec61850* /usr/local/lib/
COPY --from=build /usr/local/include/libiec61850 /usr/local/include/libiec61850
COPY --from=build /opt/iec61850 /opt/iec61850
COPY --from=build /src/LIBIEC61850_COMMIT /opt/iec61850/LIBIEC61850_COMMIT

RUN ldconfig

ENV PATH="/opt/iec61850/bin:${PATH}" \
    PYTHONPATH="/opt/iec61850/python" \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY ied/ /app/ied/

CMD ["python3", "-c", "import pyiec61850; print('pyiec61850 import OK')"]
```

### 4.1 The upstream bug, and how it was found

This is the single biggest trap in the whole spike. The first build **succeeded** and the
image **started** — and the Python module was unusable:

```
$ docker run --rm powershield/ied:1.6.2.1 python3 -c "import pyiec61850"
Traceback (most recent call last):
  File "/opt/iec61850/python/pyiec61850.py", line 12, in <module>
    import _pyiec61850
ImportError: /opt/iec61850/python/_pyiec61850.so: undefined symbol: GoosePublisher_createRemote
```

Diagnosed by diffing the module's undefined symbols against the library's exports:

```
$ nm -u _pyiec61850*.so | awk '{print $2}' | sort -u > need.txt
$ nm -D --defined-only /usr/local/lib/libiec61850.so | awk '{print $3}' | sort -u > have.txt
$ comm -23 need.txt have.txt | grep -E '^(Goose|Ied|Mms|SV|CDC_)'
GoosePublisher_createRemote
GooseReceiver_createRemote
```

Cause: `third_party/mbedtls/` in the repo contains **only a README** (mbedtls must be
downloaded separately), so `WITH_MBEDTLS` is never set, so `src/CMakeLists.txt` never
compiles `r_session/*.c` — but the public headers declare the R-GOOSE constructors
unconditionally, and SWIG wraps every declaration it sees. Exactly two symbols are
affected; `%ignore`-ing them is sufficient and loses nothing we need (R-GOOSE is routable
GOOSE over UDP, which this architecture does not use).

`-DCONFIG_IEC61850_R_GOOSE=OFF` does **not** fix it — the declarations are not guarded.

> **Lesson for the project, stated plainly:** a green `docker build` and a running
> container told us nothing. Only `import` told us. Phase 4 should treat "the IED image
> can import its own bindings and complete one MMS transaction" as the health check.

---

## 5. Python bindings — what actually works

### 5.1 Upstream SWIG bindings, built from source at v1.6.2.1 (**the recommended path**)

After the patch, `import pyiec61850` works and the API surface is:

```
pyiec61850 import OK -> /opt/iec61850/python/pyiec61850.py
  IedConnection_create: True            <- MMS client
  IedServer_create: True                <- MMS server
  IedModel_create: True                 <- dynamic data model
  GoosePublisher_create: True           <- GOOSE publish
  GooseReceiver_create: True            <- GOOSE subscribe
  GooseSubscriberForPython: True        <- GOOSE listener via SWIG director
  ControlSubscriberForPython: True      <- server-side Operate/SBO handlers
  CommParameters_setDstAddress: True
  CDC_SPC_create: True                  <- IEC 61850-7-3 common data classes
  SVPublisher_create: False             <- *** NO SAMPLED VALUES ***
  SVReceiver_create: False              <- *** NO SAMPLED VALUES ***
```

**Hard limitation, verified by reading the SWIG interface file:** `pyiec61850/iec61850.i`
at v1.6.2.1 `%include`s `goose_publisher.h`, `goose_subscriber.h` and `goose_receiver.h`
but **never** `sv_publisher.h` or `sv_subscriber.h`. Sampled Values are not reachable from
the upstream Python bindings at all, at any version. Any SV work must be C (or a different
binding).

Python 3 version matters: the SWIG wrapper's `eventHandler.hpp` calls `PyEval_InitThreads()`,
which was **removed in CPython 3.13**. Debian **bookworm** (Python 3.11.2) compiles it;
a trixie/3.13 base would very likely fail. *This is an inference from the source, not
tested here — but it is a reason to keep the base pinned to `bookworm-slim`.*

### 5.2 `pyiec61850-ng` 1.6.1.10 — works, and has SV

Verified today on `python:3.11-slim` (plain `pip install`, prebuilt wheel, no compiler):

```
$ pip install pyiec61850-ng && python -I check_ng.py
package file: /usr/local/lib/python3.11/site-packages/pyiec61850/__init__.py
version: 1.6.1.10
low-level SWIG module OK
  IedConnection_create: True
  IedServer_create: True
  IedModel_create: True
  GoosePublisher_create: True
  GooseReceiver_create: True
  GooseSubscriber_create: True
  GooseSubscriberForPython: True
  ControlSubscriberForPython: True
  ControlHandlerForPython: True
  SVPublisher_create: True        <- extends the upstream interface
  SVReceiver_create: True         <- extends the upstream interface
  CommParameters_setDstAddress: True
  CDC_SPC_create: True
high-level pyiec61850.mms.MMSClient import OK
```

So it is strictly a **larger** API than upstream, plus a friendlier `pyiec61850.mms`
wrapper, and it needs no build toolchain (saves ~15 min and ~700 MB per image).

**Unverified:** I confirmed install + import + symbol presence only. I did **not** run MMS
or GOOSE traffic through it. It is third-party, self-described as experimental, and pinned
to libiec61850 **1.6.1** (one patch release behind what we build).

### 5.3 Recommendation (binding choice)

**Build from source at a pinned tag (§4) as the primary path**, because it pins the exact
C library version the C-side protection/monitoring code also links, and the required patch
is 2 lines and fully explained. Keep `pyiec61850-ng` as the documented fallback and as the
only Python route to SV if SV from Python is ever wanted. `ctypes`/`cffi` was **not**
needed and is not recommended — the callback-heavy parts (control handlers, GOOSE
listeners) rely on the SWIG director machinery, which would have to be rewritten by hand.

---

## 6. Proofs (real captured output)

### 6.1 MMS — read + control, Python client against Python IED server

`docker-compose -f docker-compose.spike-mms.yml up --abort-on-container-exit`, two
containers on a plain bridge, `cap_drop: ALL` (server additionally `NET_BIND_SERVICE` to
bind TCP 102):

```
pshld-ied-prot-01  | [PSHLD] MMS server listening on TCP 102
pshld-ied-prot-01  | [PSHLD] refs: PSHLDPROT/MMXU1.TotW.mag.f (MX), PSHLDPROT/CSWI1.Pos (CO/ST)
pshld-mms-client   | PASS step1  MMS association established to ied-prot-01:102
pshld-mms-client   | PASS step2a GetServerDirectory -> logical devices: ['PSHLDPROT']
pshld-mms-client   | PASS step2b GetLogicalDeviceDirectory(PSHLDPROT) -> ['CSWI1', 'LLN0', 'MMXU1', 'PTOC1']
pshld-mms-client   | PASS step3  read PSHLDPROT/MMXU1.TotW.mag.f (FC=MX) = 12.9000
pshld-mms-client   | PASS step4  read PSHLDPROT/CSWI1.Pos.stVal (FC=ST) = True
pshld-ied-prot-01  | [PSHLD] CONTROL: Operate CSWI1.Pos ctlVal=False test=False
pshld-ied-prot-01  | triggerControlHandler::triggerControlHandler() end
pshld-mms-client   | PASS step5  Operate PSHLDPROT/CSWI1.Pos ctlVal=False -> accepted=True (lastApplError=0)
pshld-mms-client   | PASS step6  PSHLDPROT/CSWI1.Pos.stVal = False (server applied the Operate)
pshld-mms-client   |
pshld-mms-client   | RESULT: PASS (MMS read + control verified)
pshld-mms-client exited with code 0
```

That is the full loop the architecture needs: a Python IED builds a dynamic model
(`IedModel_create` → `LogicalDevice_create` → `LogicalNode_create` → `CDC_MV_create` /
`CDC_SPC_create` / `CDC_SPS_create`), serves it over MMS, a Python client discovers it,
reads measurement and status, issues a direct-with-normal-security **Operate**, the
server-side Python control handler runs and mutates simulated plant state, and the client
sees the change. No capability beyond `NET_BIND_SERVICE` was granted.

### 6.2 GOOSE — plain user-defined Docker bridge, `NET_RAW` only

**This was the riskiest item and it passed on the first network type tried.**

Topology: `docker-compose -f docker-compose.spike-goose-bridge.yml`, `driver: bridge`,
every IED `cap_drop: ALL` + `cap_add: [NET_RAW]` + `no-new-privileges`.

Python subscriber (the pass/fail oracle — exits non-zero unless it decodes N frames):

```
pshld-goose-pub  | GOOSE publisher up: iface=eth0 appId=1000 dst=01:0c:cd:01:00:01 goCbRef=PSHLDPROT/LLN0$GO$gcbTrip
pshld-goose-sub  | GOOSE subscriber up: iface=eth0 appId=1000 goCbRef=PSHLDPROT/LLN0$GO$gcbTrip waiting up to 25.0s for >=5 frames
pshld-goose-sub  | GOOSE RX #1: goCbRef=PSHLDPROT/LLN0$GO$gcbTrip stNum=1 sqNum=0 confRev=1 ttl=1200ms valid=True ndsCom=False dataset=[boolean=False, integer=0]
pshld-goose-sub  | GOOSE RX #2: ... stNum=1 sqNum=1 ... dataset=[boolean=False, integer=1]
pshld-goose-sub  | GOOSE RX #3: ... stNum=1 sqNum=2 ... dataset=[boolean=False, integer=2]
pshld-goose-sub  | GOOSE RX #4: ... stNum=1 sqNum=3 ... dataset=[boolean=False, integer=3]
pshld-goose-sub  | GOOSE RX #5: ... stNum=1 sqNum=4 ... dataset=[boolean=False, integer=4]
pshld-goose-pub  | state change -> trip=True (stNum incremented)
pshld-goose-sub  | GOOSE RX #6: ... stNum=2 sqNum=0 ... dataset=[boolean=True, integer=5]
pshld-goose-sub  | GOOSE RX #7: ... stNum=2 sqNum=1 ... dataset=[boolean=True, integer=6]
pshld-goose-sub  | GOOSE RX #8: ... stNum=2 sqNum=2 ... dataset=[boolean=True, integer=7]
pshld-goose-sub  |
pshld-goose-sub  | RESULT: PASS  received 8 GOOSE frames on eth0
exits: goose-sub=0 goose-pub=0
```

Independent confirmation from `tcpdump` in a third container on the same bridge, filtering
on the ethertype, printing the raw frame:

```
$ tcpdump -i eth0 -e -nn -c 5 -XX 'ether proto 0x88b8'
listening on eth0, link-type EN10MB (Ethernet), snapshot length 262144 bytes
10:07:57.578048 7a:47:41:df:88:85 > 01:0c:cd:01:00:01, ethertype 802.1Q (0x8100), length 150: vlan 0, p 4, ethertype Unknown (0x88b8),
	0x0000:  010c cd01 0001 7a47 41df 8885 8100 8000  ......zGA.......
	0x0010:  88b8 03e8 0084 0000 0000 617a 8019 5053  ..........az..PS
	0x0020:  484c 4450 524f 542f 4c4c 4e30 2447 4f24  HLDPROT/LLN0$GO$
	0x0030:  6763 6254 7269 7081 0205 dc82 1a50 5348  gcbTrip......PSH
	0x0040:  4c44 5052 4f54 2f4c 4c4e 3024 5472 6970  LDPROT/LLN0$Trip
	0x0050:  4461 7461 5365 7483 1950 5348 4c44 5052  DataSet..PSHLDPR
	0x0060:  4f54 2f4c 4c4e 3024 474f 2467 6362 5472  OT/LLN0$GO$gcbTr
	0x0070:  6970 8408 6b17 d6fc 92f1 a90a 8501 0186  ip..k...........
	0x0080:  0102 8701 0088 0101 8901 008a 0102 ab06  ................
	0x0090:  8301 0085 0102                           ......
[... 4 more frames, APPID 0x03e8, dst 01:0c:cd:01:00:01 ...]
5 packets captured
6 packets received by filter
0 packets dropped by kernel
```

The same test also passed with the **C** examples (`goose_publisher_example` /
`goose_subscriber_example`), so the result is a property of the network, not of the
bindings:

```
GOOSE event:
  stNum: 1 sqNum: 0
  timeToLive: 500
  timestamp: 1796724249.587
  message is valid
  allData: {1234,19840101000000.000Z,5678}
```

### 6.3 Negative control — `NET_RAW` is genuinely required

Same images, same scripts, `--cap-drop=ALL` and **no** `NET_RAW`:

```
$ docker run --rm --cap-drop=ALL ... goose_pub.py --iface=eth0
FAIL: GoosePublisher_create on 'eth0' returned NULL (missing CAP_NET_RAW, or interface does not exist)
exit=1

$ docker run --rm --cap-drop=ALL ... goose_sub.py --iface=eth0
FAIL: GooseReceiver could not start on 'eth0'. Raw AF_PACKET socket denied -- CAP_NET_RAW missing, or the interface does not exist.
exit=1
```

So `NET_RAW` is **necessary**, and `NET_RAW` alone is **sufficient**. `NET_ADMIN` was
never needed and `--privileged` was never used anywhere in this spike.

### 6.4 Negative control — GOOSE does **not** cross between Docker bridges

Positive and negative arm in one run: publisher on bridge `iso_a`; one subscriber on
`iso_a`, an identical one on bridge `iso_b`.

```
===== SAME bridge (iso_a) subscriber -- expected PASS =====
GOOSE RX #1: ... stNum=1 sqNum=0 ... dataset=[boolean=False, integer=0]
GOOSE RX #2: ... stNum=1 sqNum=1 ... dataset=[boolean=False, integer=1]
GOOSE RX #3: ... stNum=1 sqNum=2 ... dataset=[boolean=False, integer=2]
RESULT: PASS  received 3 GOOSE frames on eth0
exit=0

===== DIFFERENT bridge (iso_b) subscriber -- expected FAIL =====
GOOSE subscriber up: iface=eth0 appId=1000 goCbRef=PSHLDPROT/LLN0$GO$gcbTrip waiting up to 20.0s for >=3 frames
RESULT: FAIL  received 0 GOOSE frames on eth0 (needed 3) -- L2 multicast did not reach this container on this network type
exit=1
```

**One Docker bridge network = exactly one L2 broadcast domain.** That is the segmentation
primitive the architecture's zones D (station bus) and E (process bus) need, and it comes
for free — no VLANs, no macvlan, no nftables rule required to contain GOOSE. Note the
corollary: because containment is by bridge membership and not by a firewall rule, fw1/fw2
cannot filter GOOSE. Process-bus containment is a *topology* control, and the network
matrix should say so explicitly.

### 6.5 Networking mode required for GOOSE — conclusion

| Mode | Needed? | Status |
|---|---|---|
| **plain user-defined bridge** (`driver: bridge`) | **This is the answer.** | **VERIFIED WORKING** — §6.2, §6.4 |
| `macvlan` | not needed | **NOT TESTED.** Compose file kept (`docker-compose.spike-goose-macvlan.yml`) but **unverified**. Also *undesirable*: it puts the simulated process bus on the same L2 segment as the WSL2 VM's uplink, so frames could leave the laptop — which conflicts with "everything stays inside Docker". |
| `network_mode: "container:<name>"` | not needed | **NOT TESTED.** Compose file kept but **unverified**. Would in any case be a weaker result: a shared-netns subscriber sees the publisher's frames as locally *outgoing* packets, not as switched traffic, and it breaks "one IED = one container with its own identity/IP/ports". |

Why the bridge works, for the record: a Linux bridge floods frames whose destination MAC
it has not learned, and IGMP snooping does not apply to GOOSE/SV because they are not IP —
ethertype 0x88B8/0x88BA carry no IP header at all. `br_netfilter` and Docker's
`DOCKER-ISOLATION` chains operate on IP and never see these frames.

### 6.6 Two protocol details worth carrying into Phase 4/6

1. **libIEC61850 emits GOOSE inside an 802.1Q tag by default** (`vlanPriority = 4`,
   `vlanId = 0`), visible above as `ethertype 802.1Q (0x8100) ... vlan 0, p 4, ethertype
   Unknown (0x88b8)`. Capture filters and the protocol-monitoring decoder must handle the
   VLAN-tagged form, not just bare 0x88B8. (Our bare `ether proto 0x88b8` filter did match
   here, which is consistent with the kernel stripping the VLAN tag before BPF on
   `AF_PACKET` and tcpdump re-printing it from aux data — but do not rely on that; write
   the filter to accept both.)

2. **`stNum` is the application's job, not the library's.** `GoosePublisher_publish()`
   only increments `sqNum`. Our first run published a changed trip boolean while `stNum`
   stayed at 1 — wire-level wrong. The fix is an explicit
   `GoosePublisher_increaseStNum()` on every dataset state change (which also resets
   `sqNum` to 0), giving the correct `stNum=1,sqNum=0..4` → `stNum=2,sqNum=0..2` pattern
   shown in §6.2. This matters twice over: the IED sim must be right, **and** `stNum`/`sqNum`
   monotonicity is precisely what the planned GOOSE spoof/replay detector keys on, so a
   sloppy publisher would manufacture false positives in our own detection evaluation.

---

## 7. Sampled Values — measured, and the numbers are bad

SV is not reachable from the upstream Python bindings at all (§5.1), and the stock
`sv_publisher_example` runs at **20 Hz**, which measures nothing. So I wrote a C publisher
(`sv/sv_pub_4k.c`) with an IEC 61850-9-2LE-shaped payload (8 × INT32 + quality +
timestamp, one ASDU) on an absolute-deadline `clock_nanosleep(CLOCK_MONOTONIC,
TIMER_ABSTIME)` loop that reports achieved rate and lateness. Publisher and
`sv_subscriber_example` in separate containers on a plain bridge, `NET_RAW` only.

```
################ SV publisher at 4000 Hz, 20 s ################
  stats sample 1: sv_pub cpu=57.77% mem=468KiB   sv_sub cpu=56.13% mem=440KiB
  stats sample 2: sv_pub cpu=34.53% mem=468KiB   sv_sub cpu=63.24% mem=440KiB
SV publisher: iface=eth0 rate=4000 Hz duration=20s payload=9-2LE-like (8 INT32 + quality + timestamp)
---- SV publisher result ----
frames_sent        : 80000
elapsed_s          : 20.006
achieved_rate_hz   : 3998.7  (target 4000)
mean_lateness_us   : 3293.0
max_lateness_us    : 47229.7
frames_late_gt_1T  : 39602 (49.50%)
frames_late_gt_10T : 27074 (33.84%)

################ SV publisher at 1000 Hz, 20 s ################
  stats sample 1: sv_pub cpu=23.15%   sv_sub cpu=31.95%
  stats sample 2: sv_pub cpu=17.55%   sv_sub cpu=21.69%
---- SV publisher result ----
frames_sent        : 20000
elapsed_s          : 20.000
achieved_rate_hz   : 1000.0  (target 1000)
mean_lateness_us   : 1565.1
max_lateness_us    : 34786.6
frames_late_gt_1T  : 3906 (19.53%)
frames_late_gt_10T : 999 (5.00%)
```

Reading this honestly:

* **Throughput is fine; timing is not.** The 4 kHz stream does deliver ~4000 frames/s on
  average, so "we cannot generate the traffic" is false. But the sample period is 250 µs
  and the **mean** lateness is **3.3 ms — about 13 sample periods** — with excursions to
  **47 ms**. Half the frames miss their slot by more than a full period. A 9-2LE consumer
  expects 250 µs cadence with sub-millisecond jitter; this is two orders of magnitude off.
* **Cost:** ~0.35–0.58 core for the publisher plus ~0.56–0.63 core for one subscriber,
  i.e. roughly **1.2 of the 8 available cores for a single stream**, before any of the
  defence plane runs. (`docker stats` CPU%: 100 % = one core.)
* **Dropping to 1 kHz helps but does not fix it** (still 1.6 ms mean lateness, 19.5 % late).
* **Root cause is environmental, not fixable by tuning our code:** WSL2 has no PREEMPT_RT,
  we are not using `SCHED_FIFO`, and the Hyper-V clocksource plus Docker Desktop's VM add
  scheduling noise. This independently corroborates the `iec61850` package author's
  statement quoted in §3.

**Verdict: confirm the architecture's existing fallback — synthesize SV from phasors.**
Section D already allowed for this ("SV is CPU-heavy → 1–2 streams/synthesize") and the
measurements support the pessimistic branch. Concretely:

* Do **not** put any 4 kHz SV stream in a default deployment profile.
* Treat real SV only as *adversary-simulation / IDS test traffic*: at most **one** stream,
  on demand, at a reduced rate, and described as "reduced-rate SV traffic for protocol
  monitoring", never as a measurement input to protection.
* Protection logic must read the pandapower phasor state, never an SV stream.
* If SV is ever needed from Python, the only route is `pyiec61850-ng` (§5.2) — and the
  timing above says that would be worse, not better.

**Bonus verified fact:** SV (ethertype **0x88BA**) also traverses the plain Docker bridge —
the C subscriber decoded our publisher's ASDUs with an incrementing `smpCnt`:

```
Set interface id: eth0
svUpdateListener called
  svID=(PSHLD_MU01)
  smpCnt: 1
  confRev: 1
   DATA[0]: 0.000000
```

(`DATA[0]: 0.000000` is expected and not a defect: `sv_subscriber_example` decodes the
dataset as FLOAT while our publisher sends INT32. The point of this run was frame arrival
and `smpCnt` progression, both of which are confirmed.)

---

## 8. Resource budget (measured)

Three containers, left to settle 40 s, no client traffic, `docker stats --no-stream` ×3
(stable across all three samples):

| Container | Workload | CPU (100 % = 1 core) | RSS | PIDs |
|---|---|---|---|---|
| `r_py` | **Python** IED server, MMS on 102, 0.5 s measurement update loop | 4.66 – 4.90 % | **10.01 MiB** | 3 |
| `r_c` | **C** IED server (`server_example_basic_io`, MMS + GOOSE) | 4.64 – 5.47 % | **664 KiB** | 2 |
| `r_goose` | Python GOOSE publisher, 2 Hz | 0.04 – 0.39 % | 9.82 MiB | 1 |

Host (WSL2 VM): `nproc = 8`, `MemTotal 7.43 GiB`, `MemAvailable 6.18 GiB` at measurement time.
Images: `powershield/ied:1.6.2.1` **227 MB**, `powershield/ied-sv:1.6.2.1` 142 MB,
build stage `powershield/ied-build:1.6.2.1` 933 MB (never deployed).

Extrapolation for 10 IEDs: **~100 MiB RSS and ~0.5 core total** — about **1.3 %** of the
VM's RAM. The IED fleet is not the constraint. A Python IED costs ~15× the RAM of a C one,
and 10 MiB each is cheap enough that the developer-productivity win of Python is clearly
worth it.

### 8.1 The one thing that needs an owner decision

Phase 0 section D says *"continuous footprint ≈ 9–12 GB"* against a 16 GB laptop. **Docker
Desktop's VM on this machine has 7.43 GiB.** The IED fleet is irrelevant to this, but ELK
is not. Either:

* raise the WSL2 allocation in `%UserProfile%\.wslconfig` (e.g. `memory=12GB`) and accept
  less headroom for Windows, **or**
* re-scope the continuous footprint to fit ~7 GiB (cap the ES heap at 1 GB, keep Kibana /
  Zeek / ML training / attack range strictly on-demand).

This should be settled before Phase 3, because it decides what "Full Security Platform"
can mean. *This is a recommendation, not a verified measurement of the full platform.*

---

## 9. Recommended structure for the 5–10 IED containers

*Recommendation, informed by the verified results above — not itself verified end to end.*

**One image, many identities.** All IEDs run `powershield/ied:<libiec61850-tag>`; they
differ only by command/env (`--ied-name`, model profile, GOOSE `appId` / `goCbRef` /
dataset, MMS port). Ten containers then share one 227 MB layer. Do not build an image per
IED.

**Two bridge networks, matching zones D and E.**

| Network | Driver | Members | Carries |
|---|---|---|---|
| `station_bus` | `bridge` | measurement IEDs, bay controllers, protection relays, SCADA master/HMI, engineering WS | MMS / TCP 102 |
| `process_bus` | `bridge` | protection relays, bay controllers, the monitoring tap | GOOSE 0x88B8 (and reduced-rate SV 0x88BA if ever enabled) |

Protection relays attach to **both**. §6.4 proves the two buses are L2-isolated from each
other with no extra configuration — and §6.4's corollary is that this isolation is
topological, so it belongs in the network matrix as a topology control rather than an
nftables rule.

**Capabilities — the narrowest set that works, all verified:**

```yaml
# measurement IED / SCADA-facing IED (MMS only)
cap_drop: ["ALL"]
cap_add:  ["NET_BIND_SERVICE"]        # only to bind TCP 102; drop it if you use >1024
security_opt: ["no-new-privileges:true"]

# protection relay / bay controller / process-bus monitor (GOOSE or SV)
cap_drop: ["ALL"]
cap_add:  ["NET_RAW"]                  # necessary AND sufficient (§6.3)
security_opt: ["no-new-privileges:true"]
```

**No security debt incurred.** `--privileged` was never used; `NET_ADMIN` turned out to be
unnecessary and should be dropped from the Phase 1 architecture text (section C.1 zone E
currently says "`NET_RAW`/macvlan" — macvlan is not needed either). The only extra grant
anywhere in this spike was `SETUID` + `SETGID` on the **tcpdump diagnostic container**,
because tcpdump unconditionally drops privileges to its own user and cannot do so with an
empty capability bounding set. That container is a debugging tool, not a simulated asset;
the production protocol-monitoring service should use the libIEC61850 subscriber (which
needs only `NET_RAW`) rather than shelling out to tcpdump.

**Identity and model.** Keep the IED data model data-driven (SCL/ICD or a declarative
Python spec) rather than hard-coded per IED, so the asset inventory, the GOOSE publisher
allow-list and the IED containers can all be generated from one source of truth. The spike
used `IedModel_create` + `CDC_*_create` dynamic modelling, which is the right primitive for
this; libIEC61850 also ships `iec61850_config_file_parser.h` (already wrapped by SWIG) if
we prefer config files.

**Health check.** `python3 -c "import pyiec61850"` plus one self-directed MMS read. As §4.1
shows, container startup proves nothing.

**Protection independence.** The protection module should be its own container that reads
the electrical sim and *publishes GOOSE* on `process_bus`; the defence plane subscribes
read-only. The spike shows a publisher and a subscriber coexisting on one bridge with no
path from subscriber to publisher, which supports the section C.4 principle directly.

---

## 10. Separation of verified facts from recommendations

**Verified in this session (real commands, real output, reproducible from the artifacts):**

* libIEC61850 **v1.6.2.1** (commit `6e7a603c771d6124cd3cafea7ec38b7e0f2e7aaf`) builds in
  `debian:bookworm-slim`; 886 s cold; 227 MB runtime image; 39 example binaries.
* The upstream SWIG bindings are **broken out of the box** at that tag
  (`undefined symbol: GoosePublisher_createRemote`); the 2-line `%ignore` patch fixes it.
* Upstream SWIG bindings expose MMS client/server, dynamic model, control handlers and
  GOOSE pub/sub, and **expose no SV**.
* MMS read (FC=MX, FC=ST) + **Operate** on a control object works Python→Python over TCP 102,
  with `cap_drop: ALL` (+`NET_BIND_SERVICE`).
* **GOOSE (0x88B8) traverses a plain user-defined Docker bridge**, proven by subscriber
  decode, by `tcpdump` hex, and in both C and Python.
* `NET_RAW` is necessary and sufficient for GOOSE; `NET_ADMIN` and `--privileged` are not needed.
* GOOSE does **not** cross between two Docker bridge networks.
* SV (0x88BA) also traverses a plain bridge.
* SV at 4000 Hz: 3998.7 Hz achieved, 3.3 ms mean / 47 ms max lateness, 49.5 % frames late
  >1 period, ~1.2 cores for publisher + subscriber.
* Idle Python IED: 10.01 MiB RSS, ~4.8 % of one core. C IED: 664 KiB.
* Docker VM: 8 CPUs, 7.43 GiB RAM. No buildx; only standalone `docker-compose` v5.1.3.
* `pyiec61850-ng` **1.6.1.10** installs from PyPI as a wheel on `python:3.11-slim` and
  imports, exposing SV symbols as well.
* PyPI `pyiec61850` is **1.5.2a1** (stale). PyPI `iec61850` is **0.16.0**, MIT/Apache-2.0,
  MMS-only by design. libIEC61850 is GPLv3 per its own `COPYING` and README.

**Recommended but NOT verified:**

* That `pyiec61850-ng` carries real MMS/GOOSE traffic correctly (only install + import +
  symbol presence were checked).
* That a Python 3.13 base image fails to build the upstream bindings (inferred from
  `PyEval_InitThreads()` removal; not tested — stay on bookworm).
* The macvlan and shared-netns compose files (kept for completeness, never executed,
  because the bridge worked).
* The whole-platform memory re-scoping in §8.1.
* The 5–10 IED structure in §9 (composed from verified primitives, but not run at 10-IED scale).
* Anything about conformance. We did not test conformance and must not claim it.
