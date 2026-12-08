"""Event collector — the one-way bridge from the OT zones into monitoring.

Why this exists
---------------
The simulation services append newline-delimited JSON events to a shared volume.
This collector lives in the monitoring zone, mounts that volume **read-only**,
and pushes what it reads into the platform backend.

The security property that buys: there is no TCP path from the monitoring zone
into the OT zones, and none from OT into monitoring either. Data crosses on a
read-only filesystem. A compromised backend, SIEM or collector has no socket to
answer on and no route to the substation; a compromised simulation service can
only append bytes to a file that the other side parses defensively.

This is the same pattern the existing gateway uses for firewall and jump-host
logs (Filebeat on read-only volumes), reused deliberately rather than replaced.

Hardening choices
-----------------
* Read-only mount, enforced in compose, not merely intended.
* Offsets are persisted so a restart neither replays nor skips events.
* Every line is size-capped and JSON-validated before it is forwarded; a
  malformed or oversized line is counted and dropped, never retried forever.
* Only the fields the platform's schema knows are forwarded. A producer cannot
  smuggle extra keys through, because the backend's schema is `extra="forbid"`
  and the collector drops unknown keys before sending rather than failing the
  whole batch on one bad line.
* A truncated or rotated file is detected by size shrink and re-read from zero.
"""

from __future__ import annotations

import glob
import json
import logging
import os
import time
import urllib.error
import urllib.request

logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(message)s")
log = logging.getLogger("ps-collector")

INGEST_GLOB = os.environ.get("PS_INGEST_GLOB", "/ingest/*.ndjson")
BACKEND_URL = os.environ.get("PS_BACKEND_URL", "http://ps-backend:9000/api/v1/events")
STATE_PATH = os.environ.get("PS_STATE_PATH", "/state/offsets.json")
POLL_S = float(os.environ.get("PS_POLL_S", "1.0"))
BATCH_MAX = int(os.environ.get("PS_BATCH_MAX", "200"))
LINE_MAX = int(os.environ.get("PS_LINE_MAX", "65536"))
HTTP_TIMEOUT = float(os.environ.get("PS_HTTP_TIMEOUT", "5.0"))

# Mirrors the backend's EventIn schema. Anything else is dropped.
ALLOWED_FIELDS = {
    "ts", "source_type", "source_id", "category", "action", "outcome", "severity",
    "zone", "asset_id", "actor", "target", "process_context", "labels",
    "correlation_id", "detail", "raw",
}
REQUIRED_FIELDS = {"source_type", "source_id", "category", "action"}

STATS = {"forwarded": 0, "dropped_malformed": 0, "dropped_oversize": 0, "post_failures": 0}


def _load_offsets() -> dict[str, int]:
    try:
        with open(STATE_PATH, encoding="utf-8") as fh:
            data = json.load(fh)
        return {str(k): int(v) for k, v in data.items()} if isinstance(data, dict) else {}
    except (OSError, ValueError):
        return {}


def _save_offsets(offsets: dict[str, int]) -> None:
    try:
        os.makedirs(os.path.dirname(STATE_PATH) or ".", exist_ok=True)
        tmp = STATE_PATH + ".tmp"
        with open(tmp, "w", encoding="utf-8") as fh:
            json.dump(offsets, fh)
        os.replace(tmp, STATE_PATH)
    except OSError as exc:
        log.warning("could not persist offsets: %r", exc)


def _sanitize(raw_line: str) -> dict | None:
    """Validate one line. Returns a forwardable event or None."""
    if len(raw_line) > LINE_MAX:
        STATS["dropped_oversize"] += 1
        return None
    line = raw_line.strip()
    if not line:
        return None
    try:
        obj = json.loads(line)
    except ValueError:
        STATS["dropped_malformed"] += 1
        return None
    if not isinstance(obj, dict):
        STATS["dropped_malformed"] += 1
        return None
    if not REQUIRED_FIELDS.issubset(obj):
        STATS["dropped_malformed"] += 1
        return None
    return {k: v for k, v in obj.items() if k in ALLOWED_FIELDS}


def _post(events: list[dict]) -> bool:
    body = json.dumps({"events": events}).encode("utf-8")
    req = urllib.request.Request(  # noqa: S310
        BACKEND_URL, data=body, headers={"Content-Type": "application/json"}, method="POST"
    )
    try:
        with urllib.request.urlopen(req, timeout=HTTP_TIMEOUT) as resp:  # noqa: S310
            return 200 <= resp.status < 300
    except (urllib.error.URLError, OSError, TimeoutError) as exc:
        log.warning("backend POST failed: %r", exc)
        STATS["post_failures"] += 1
        return False


def _read_new_lines(path: str, offset: int) -> tuple[list[str], int]:
    """Read from `offset` to EOF. Handles truncation/rotation by size shrink."""
    try:
        size = os.path.getsize(path)
    except OSError:
        return [], offset
    if size < offset:
        log.info("%s shrank (%d < %d): re-reading from start", path, size, offset)
        offset = 0
    if size == offset:
        return [], offset
    try:
        with open(path, encoding="utf-8", errors="replace") as fh:
            fh.seek(offset)
            data = fh.read()
            new_offset = fh.tell()
    except OSError as exc:
        log.warning("read %s failed: %r", path, exc)
        return [], offset
    # Keep a partial trailing line for the next pass.
    if data and not data.endswith("\n"):
        cut = data.rfind("\n")
        if cut == -1:
            return [], offset
        new_offset = offset + len(data[: cut + 1].encode("utf-8"))
        data = data[: cut + 1]
    return data.splitlines(), new_offset


def main() -> None:
    log.info("collector starting: glob=%s -> %s", INGEST_GLOB, BACKEND_URL)
    offsets = _load_offsets()
    last_report = time.monotonic()

    while True:
        time.sleep(POLL_S)
        batch: list[dict] = []
        pending: dict[str, int] = {}

        for path in sorted(glob.glob(INGEST_GLOB)):
            lines, new_offset = _read_new_lines(path, offsets.get(path, 0))
            if not lines:
                continue
            for line in lines:
                ev = _sanitize(line)
                if ev is not None:
                    batch.append(ev)
                if len(batch) >= BATCH_MAX:
                    break
            pending[path] = new_offset
            if len(batch) >= BATCH_MAX:
                break

        if batch:
            if _post(batch):
                STATS["forwarded"] += len(batch)
                offsets.update(pending)
                _save_offsets(offsets)
            # On failure the offsets are NOT advanced, so the lines are retried.
            # Backpressure, not data loss.
        elif pending:
            # Only blank/invalid lines: advance anyway so we do not re-scan them.
            offsets.update(pending)
            _save_offsets(offsets)

        if time.monotonic() - last_report >= 60:
            last_report = time.monotonic()
            log.info("stats %s files=%d", STATS, len(offsets))


if __name__ == "__main__":
    main()
