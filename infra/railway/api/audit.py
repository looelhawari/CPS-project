# infra/railway/api/audit.py (owner: WS2) — append-only JSONL audit trail for the SIEM.
#
# WHY a file and not a network sink: Phase 0 guarantee 6 and RAILWAY_CONTRACT.md
# section 1 — logs leave the security zones by READ-ONLY VOLUME, never over the
# network, and FW2-DROP-EGRESS means OT may not initiate outbound traffic at
# all. So the SEC writes one JSON object per line to /var/log/railway and the
# SIEM mounts it. There is deliberately no syslog, no HTTP shipper, no socket.
#
# WHY one object per line and flushed on every write: ElastAlert2/Filebeat tail
# the file, so a half-written record is a parse error upstream. Flushing per
# record costs nothing at this volume (a few records per second at most) and
# means an attack that kills the container still leaves its own audit trail.
#
# WHY a degraded mode instead of an exception: if /var/log/railway is not
# writable the SEC must still run the railway. We print the reason loudly to
# stderr once and mirror every record there, so the operator sees that the
# audit trail is degraded rather than silently losing it.
import json
import os
import sys
import threading
from datetime import datetime, timezone

DEFAULT_PATH = "/var/log/railway/railway.jsonl"


def utc_now_z():
    """Wall-clock UTC, ISO-8601 with a literal Z. Used for the audit record's
    own timestamp; simulated-clock time is carried separately as sim_time."""
    return datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ")


class AuditLog:
    def __init__(self, path=None, service="sec"):
        self.path = path or os.environ.get("RAILWAY_LOG") or DEFAULT_PATH
        self.service = service
        self.degraded_reason = None
        self.written = 0
        self._lock = threading.Lock()
        self._fh = None
        self._open()

    def _open(self):
        try:
            directory = os.path.dirname(self.path)
            if directory:
                os.makedirs(directory, exist_ok=True)
            self._fh = open(self.path, "a", encoding="utf-8")
        except OSError as exc:
            self._fh = None
            self.degraded_reason = "%s: %s" % (type(exc).__name__, exc)
            print("[%s] AUDIT DEGRADED: cannot open %s (%s) — records go to stderr only"
                  % (self.service, self.path, self.degraded_reason),
                  file=sys.stderr, flush=True)

    def write(self, record):
        rec = dict(record)
        rec.setdefault("ts", utc_now_z())
        rec.setdefault("service", self.service)
        line = json.dumps(rec, separators=(",", ":"), default=str)
        with self._lock:
            if self._fh is not None:
                try:
                    self._fh.write(line + "\n")
                    self._fh.flush()
                    self.written += 1
                    return rec
                except OSError as exc:
                    self.degraded_reason = "%s: %s" % (type(exc).__name__, exc)
                    self._fh = None
                    print("[%s] AUDIT DEGRADED mid-run: %s" % (self.service, self.degraded_reason),
                          file=sys.stderr, flush=True)
            print("[%s-audit] %s" % (self.service, line), file=sys.stderr, flush=True)
        return rec

    def close(self):
        with self._lock:
            if self._fh is not None:
                try:
                    self._fh.flush()
                    self._fh.close()
                except OSError:
                    pass
                self._fh = None
