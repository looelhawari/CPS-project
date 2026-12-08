#!/usr/bin/env python3
# infra/hmi/server.py (owner: WS3) — OCC web server: static files on :1880 + reverse proxy to the SEC.
#
# WHY THIS EXISTS, AND WHY IT IS SHAPED LIKE THIS
#
# 1. It replaces Node-RED in the existing `hmi` 10.10.3.10:1880 slot (contract §2).
#    Reusing the slot is what keeps fw2.nft and sshd_config byte-identical: the
#    rules jumphost->.10:1880 and guacamole->.10:1880 already exist and keep
#    working, so the railway migration needs no firewall change for the OCC.
#
# 2. The browser may only talk to the OCC. The SEC (10.10.3.20:8080) is NOT
#    reachable from the DMZ-forwarded session, and must never be published to the
#    host. So the OCC proxies /api/* and /stream onward. hmi->plc is INTRA-ZONE
#    (both on ot_net, same Docker bridge): that traffic is switched, never routed
#    through fw2, which is precisely why no new firewall rule is required
#    (contract §2). The proxy is a convenience inside one zone, NOT a security
#    boundary, and is not described as one anywhere.
#
# 3. Python 3.11 stdlib only (contract §3) — http.server + http.client, matching
#    infra/fwpanel/app.py. No Flask, no aiohttp, nothing to install.
#
# 4. http.client, not urllib.request, because of SSE: urllib buffers and gives no
#    partial-read primitive, so `event: state` lines would arrive in clumps. With
#    http.client we can read1() whatever bytes have arrived and flush them
#    straight to the browser, which is what makes a 500 ms tick feel live.
#
# 5. X-OT-Role is set here, from ?role= or the ot_role cookie, defaulting to
#    operator (contract §6). It is an APPLICATION-layer role for the simulation.
#    The real authorisation controls are PermitOpen + nftables + SSH certificates
#    on the gateway; an operator who can reach this port can set any role they
#    like by editing the URL, and the UI says so. We do not overclaim.
#
# 6. The static OCC is read from a mount (default /opt/occ), not baked into the
#    image, because the Docker build context for this service is ./infra/hmi and
#    the UI lives in ./infra/railway/occ — outside it. A read-only bind mount also
#    means a UI edit needs no image rebuild during the lab.
#    => compose (owner WS5) must add to the `hmi` service:
#         volumes: [ "./infra/railway/occ:/opt/occ:ro" ]
#    If the mount is absent the server still starts, still proxies, and serves a
#    plain page saying the UI is not mounted — it does not pretend to be fine.

import http.client
import http.server
import json
import os
import posixpath
import socket
import sys
import threading
import time
import urllib.parse

# ---------------------------------------------------------------- configuration
LISTEN_HOST = os.environ.get("OCC_HOST", "0.0.0.0")
LISTEN_PORT = int(os.environ.get("OCC_PORT", "1880"))
SEC_BASE = os.environ.get("SEC_BASE", "http://10.10.3.20:8080")
DEFAULT_ROLE = os.environ.get("OCC_DEFAULT_ROLE", "operator")
VALID_ROLES = ("operator", "engineer", "viewer")
ROLE_COOKIE = "ot_role"
UPSTREAM_TIMEOUT = float(os.environ.get("OCC_UPSTREAM_TIMEOUT", "10"))

_u = urllib.parse.urlsplit(SEC_BASE)
SEC_HOST = _u.hostname or "10.10.3.20"
SEC_PORT = _u.port or 8080

# Hop-by-hop headers (RFC 7230 §6.1) plus the two we always recompute ourselves.
HOP_BY_HOP = {
    "connection", "keep-alive", "proxy-authenticate", "proxy-authorization",
    "te", "trailers", "transfer-encoding", "upgrade",
    "content-length", "content-encoding",
}

MIME = {
    ".html": "text/html; charset=utf-8",
    ".js": "text/javascript; charset=utf-8",
    ".mjs": "text/javascript; charset=utf-8",
    ".css": "text/css; charset=utf-8",
    ".json": "application/json; charset=utf-8",
    ".svg": "image/svg+xml",
    ".png": "image/png",
    ".ico": "image/x-icon",
    ".woff2": "font/woff2",
    ".txt": "text/plain; charset=utf-8",
    ".map": "application/json; charset=utf-8",
}

START_TS = time.time()
_counters = {"requests": 0, "proxied": 0, "streams": 0, "upstream_errors": 0}
_clock = threading.Lock()


def bump(key, n=1):
    with _clock:
        _counters[key] = _counters.get(key, 0) + n


def find_occ_root():
    """An explicit OCC_ROOT is obeyed even when it is empty -- silently serving some other
    directory would turn a mount mistake into a mystery. Without OCC_ROOT we search the
    container path, then the repo checkout (so the server runs straight from a clone)."""
    if os.environ.get("OCC_ROOT"):
        return os.path.abspath(os.environ["OCC_ROOT"])
    here = os.path.dirname(os.path.abspath(__file__))
    cands = ["/opt/occ", os.path.join(here, "..", "railway", "occ")]
    for c in cands:
        if os.path.isfile(os.path.join(c, "index.html")):
            return os.path.abspath(c)
    return os.path.abspath(cands[0])


OCC_ROOT = find_occ_root()

NO_UI_PAGE = (
    "<!DOCTYPE html><html lang=\"en\"><head><meta charset=\"utf-8\">"
    "<title>OCC — UI not mounted</title>"
    "<style>body{background:#0e1419;color:#dbe4ea;font:15px/1.6 system-ui,sans-serif;"
    "margin:0;padding:3rem;max-width:46rem}code{background:#1b242c;padding:.1em .4em;"
    "border-radius:3px;color:#8fd3ff}h1{font-size:1.3rem;color:#ffb648}</style></head><body>"
    "<h1>OCC static UI is not mounted</h1>"
    "<p>The server is running and the <code>/api/*</code> and <code>/stream</code> proxy to "
    "the SEC is active, but no <code>index.html</code> was found under "
    "<code>{root}</code>.</p>"
    "<p>Mount the UI read-only into the <code>hmi</code> service:<br>"
    "<code>volumes: [ \"./infra/railway/occ:/opt/occ:ro\" ]</code></p>"
    "<p>Server health: <code>/occ-health</code></p></body></html>"
)


class OccHandler(http.server.BaseHTTPRequestHandler):
    server_version = "OCC/1.0"
    protocol_version = "HTTP/1.1"
    disable_nagle_algorithm = True   # SSE: do not sit on a 90-byte event

    # ------------------------------------------------------------ small helpers
    def log_message(self, fmt, *args):
        sys.stdout.write("[occ] %s %s\n" % (self.address_string(), fmt % args))
        sys.stdout.flush()

    def log_line(self, msg):
        sys.stdout.write("[occ] %s\n" % msg)
        sys.stdout.flush()

    def cookie_value(self, name):
        raw = self.headers.get("Cookie") or ""
        for part in raw.split(";"):
            k, _, v = part.strip().partition("=")
            if k == name:
                return urllib.parse.unquote(v)
        return None

    def resolve_role(self, query):
        """?role= wins, then the ot_role cookie, then the default. Unknown -> default."""
        asked = urllib.parse.parse_qs(query).get("role", [None])[0]
        if asked:
            role = asked.strip().lower()
            if role in VALID_ROLES:
                return role, True
            self.log_line("rejected unknown role %r -> %s" % (asked[:32], DEFAULT_ROLE))
            return DEFAULT_ROLE, False
        cookie = (self.cookie_value(ROLE_COOKIE) or "").strip().lower()
        if cookie in VALID_ROLES:
            return cookie, False
        return DEFAULT_ROLE, False

    def send_bytes(self, status, ctype, payload, extra=None, cache="no-store"):
        self.send_response(status)
        self.send_header("Content-Type", ctype)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", cache)
        self.send_header("X-Content-Type-Options", "nosniff")
        for k, v in (extra or {}).items():
            self.send_header(k, v)
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)

    def send_json(self, status, obj, extra=None):
        self.send_bytes(status, "application/json; charset=utf-8",
                        json.dumps(obj).encode("utf-8"), extra)

    # --------------------------------------------------------------- dispatching
    def do_GET(self):
        self.handle_any("GET")

    def do_HEAD(self):
        self.handle_any("HEAD")

    def do_POST(self):
        self.handle_any("POST")

    def handle_any(self, method):
        bump("requests")
        split = urllib.parse.urlsplit(self.path)
        path = urllib.parse.unquote(split.path)
        role, set_cookie = self.resolve_role(split.query)

        if path == "/occ-health":
            self.health(role)
            return

        # /healthz is proxied too (contract §6 puts SEC liveness there, not under
        # /api/v1). The OCC's own liveness is /occ-health, handled above, so the two
        # never shadow each other and the container HEALTHCHECK never depends on the SEC.
        if (path == "/api" or path.startswith("/api/")
                or path == "/stream" or path.startswith("/stream")
                or path == "/healthz"):
            self.proxy(method, split, role)
            return

        if method == "POST":
            self.send_json(405, {"error": "method_not_allowed",
                                 "detail": "POST is only proxied to the SEC under /api/*"})
            return

        self.static(path, set_cookie, role)

    # ------------------------------------------------------------------- health
    def health(self, role):
        present = os.path.isfile(os.path.join(OCC_ROOT, "index.html"))
        with _clock:
            counters = dict(_counters)
        self.send_json(200, {
            "ok": True,
            "service": "occ",
            "uptime_s": int(time.time() - START_TS),
            "listen": "%s:%d" % (LISTEN_HOST, LISTEN_PORT),
            "occ_root": OCC_ROOT,
            "ui_mounted": present,
            "sec_base": SEC_BASE,
            "role_for_this_request": role,
            "counters": counters,
        })

    # ------------------------------------------------------------ static serving
    def static(self, path, set_cookie, role):
        if path in ("/", "/index.html", ""):
            rel = "index.html"
        else:
            rel = posixpath.normpath(path).lstrip("/")
        if rel.startswith("..") or "\x00" in rel:
            self.send_bytes(403, "text/plain; charset=utf-8", b"forbidden\n")
            return

        full = os.path.join(OCC_ROOT, *rel.split("/"))
        real_root = os.path.realpath(OCC_ROOT)
        real_full = os.path.realpath(full)
        if real_full != real_root and not real_full.startswith(real_root + os.sep):
            self.send_bytes(403, "text/plain; charset=utf-8", b"forbidden\n")
            return

        if rel == "index.html" and not os.path.isfile(real_full):
            page = NO_UI_PAGE.replace("{root}", OCC_ROOT).encode("utf-8")
            self.send_bytes(503, "text/html; charset=utf-8", page)
            return

        if not os.path.isfile(real_full):
            self.send_bytes(404, "text/plain; charset=utf-8",
                            ("not found: /%s\n" % rel).encode("utf-8"))
            return

        try:
            with open(real_full, "rb") as fh:
                payload = fh.read()
        except OSError as exc:
            self.send_bytes(500, "text/plain; charset=utf-8",
                            ("read error: %s\n" % exc).encode("utf-8"))
            return

        ext = os.path.splitext(real_full)[1].lower()
        extra = {}
        if set_cookie:
            # Carries the role onto the browser's own /api/* XHRs, which cannot
            # repeat the page's ?role= themselves. Lab-local, so no Secure flag.
            extra["Set-Cookie"] = "%s=%s; Path=/; SameSite=Strict" % (ROLE_COOKIE, role)
        # no-store everywhere: this is a lab UI edited live through a bind mount.
        self.send_bytes(200, MIME.get(ext, "application/octet-stream"), payload, extra)

    # -------------------------------------------------------------------- proxy
    def proxy(self, method, split, role):
        bump("proxied")
        target = split.path
        if split.query:
            target += "?" + split.query
        is_stream = split.path.rstrip("/").endswith("/stream")

        body = b""
        if method == "POST":
            try:
                length = int(self.headers.get("Content-Length") or 0)
            except ValueError:
                self.send_json(400, {"error": "bad_content_length"})
                return
            if length > 1 << 20:
                self.send_json(413, {"error": "body_too_large"})
                return
            body = self.rfile.read(length) if length > 0 else b""

        out = {
            "Host": "%s:%d" % (SEC_HOST, SEC_PORT),
            "X-OT-Role": role,
            "Accept": self.headers.get("Accept", "*/*"),
            "X-Forwarded-For": self.client_address[0],
            "X-Forwarded-Proto": "http",
            "X-Forwarded-Host": self.headers.get("Host", ""),
            "User-Agent": (self.headers.get("User-Agent") or "occ-proxy")[:200],
            "Connection": "keep-alive" if not is_stream else "close",
        }
        if self.headers.get("Last-Event-ID"):          # lets the SSE client resume
            out["Last-Event-ID"] = self.headers["Last-Event-ID"][:128]
        if method == "POST":
            out["Content-Type"] = self.headers.get("Content-Type", "application/json")
            out["Content-Length"] = str(len(body))
        # Deliberately NOT forwarding Accept-Encoding: an identity body means we
        # never have to re-encode, and SSE must not be compressed/buffered.

        conn = None
        try:
            conn = http.client.HTTPConnection(
                SEC_HOST, SEC_PORT, timeout=None if is_stream else UPSTREAM_TIMEOUT)
            conn.request(method if method != "HEAD" else "GET", target,
                         body=body if method == "POST" else None, headers=out)
            resp = conn.getresponse()
        except (OSError, socket.timeout, http.client.HTTPException) as exc:
            bump("upstream_errors")
            if conn is not None:
                try:
                    conn.close()
                except Exception:
                    pass
            self.log_line("upstream FAIL %s %s -> %s: %s" % (method, target, SEC_BASE, exc))
            self.send_json(502, {
                "error": "upstream_unreachable",
                "detail": str(exc),
                "upstream": SEC_BASE,
                "path": target,
                "hint": "the SEC (plc:8080) is not answering; the OCC itself is up",
            })
            return

        ctype = resp.getheader("Content-Type") or ""
        if "text/event-stream" in ctype.lower():
            bump("streams")
            self.pump_stream(resp, conn, target)
            return

        try:
            payload = resp.read()
        except (OSError, http.client.HTTPException) as exc:
            bump("upstream_errors")
            self.send_json(502, {"error": "upstream_read_failed", "detail": str(exc)})
            try:
                conn.close()
            except Exception:
                pass
            return

        self.send_response(resp.status)
        for k, v in resp.getheaders():
            if k.lower() in HOP_BY_HOP:
                continue
            self.send_header(k, v)
        self.send_header("Content-Length", str(len(payload)))
        self.send_header("Cache-Control", "no-store")
        self.end_headers()
        if self.command != "HEAD":
            self.wfile.write(payload)
        try:
            conn.close()
        except Exception:
            pass
        self.log_line("proxy %s %s role=%s -> %s %dB" % (method, target, role, resp.status, len(payload)))

    def pump_stream(self, resp, conn, target):
        """Forward SSE byte-for-byte, flushing every arrival. No Content-Length:
        an identity body closed by the server is a valid HTTP/1.1 response and is
        simpler (and less lossy) than re-chunking."""
        self.send_response(resp.status)
        self.send_header("Content-Type", resp.getheader("Content-Type"))
        self.send_header("Cache-Control", "no-cache, no-store, no-transform")
        self.send_header("X-Accel-Buffering", "no")
        self.send_header("Connection", "close")
        self.end_headers()
        self.close_connection = True
        self.log_line("stream OPEN %s" % target)
        sent = 0
        try:
            while True:
                chunk = resp.read1(4096)
                if not chunk:
                    break
                self.wfile.write(chunk)
                self.wfile.flush()
                sent += len(chunk)
        except (BrokenPipeError, ConnectionResetError, ConnectionAbortedError):
            pass                                   # operator closed the tab
        except (OSError, http.client.HTTPException) as exc:
            self.log_line("stream ERROR %s: %s" % (target, exc))
        finally:
            self.log_line("stream CLOSE %s (%d bytes)" % (target, sent))
            for closeable in (resp, conn):
                try:
                    closeable.close()
                except Exception:
                    pass


class OccServer(http.server.ThreadingHTTPServer):
    daemon_threads = True
    allow_reuse_address = True


def main():
    present = os.path.isfile(os.path.join(OCC_ROOT, "index.html"))
    sys.stdout.write(
        "[occ] OCC server starting\n"
        "[occ]   listen      : %s:%d\n"
        "[occ]   static root : %s (index.html %s)\n"
        "[occ]   proxy       : /api/* and /stream -> %s\n"
        "[occ]   default role: %s (X-OT-Role; app-layer only, not a security boundary)\n"
        % (LISTEN_HOST, LISTEN_PORT, OCC_ROOT,
           "present" if present else "MISSING", SEC_BASE, DEFAULT_ROLE))
    if not present:
        sys.stdout.write(
            "[occ] WARNING: no index.html under %s - the API proxy works but there is\n"
            "[occ]          no UI. Mount ./infra/railway/occ at /opt/occ (read-only).\n"
            % OCC_ROOT)
    sys.stdout.flush()
    OccServer((LISTEN_HOST, LISTEN_PORT), OccHandler).serve_forever()


if __name__ == "__main__":
    main()
