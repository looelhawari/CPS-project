# infra/railway/api/validate.py (owner: WS2) — request validation + the SEC error vocabulary.
#
# WHY every command is parsed here before the engine sees it: the engine is the
# safety authority and must only ever be asked well-formed questions. A missing
# field, a wrong type, a 9 MiB body or a misspelt enum is an operator-interface
# fault, not a signalling decision, and it must NOT consume an interlocking
# request id or show up in the safety log as a rejection. So this module turns
# all of that into an ApiError long before engine code runs, and the server
# audits it as invariant I9 ("malformed ... command is rejected and audited").
#
# WHY the enum tuples are repeated here rather than imported from the engine:
# RAILWAY_CONTRACT.md section 4 is the source of truth for the wire format, and
# the API must reject a bad enum with 422 even if the engine is unavailable.
# If the engine ever disagrees with this list, the contract decides, not us.
import json

# 64 KiB. Every legitimate command in section 6 is under 200 bytes; the cap is
# there so an unauthenticated OT client cannot make us buffer a large body.
BODY_LIMIT = 64 * 1024

SIGNAL_ASPECTS = ("RED", "YELLOW", "GREEN", "DARK", "FAULT")
# PointPosition has four values, but only two are *commandable*: TRANSITIONING
# is a state the machine passes through and UNKNOWN is a detection failure.
# Asking for either is a bad enum value (422), not a safety decision.
POINT_POSITIONS_COMMANDABLE = ("NORMAL", "REVERSE")
TRAIN_COMMANDS = ("PAUSE", "RESUME", "STOP", "EMERGENCY_STOP", "COMMS_LOSS", "COMMS_RESTORE")
# COMMS_LOSS / COMMS_RESTORE are fault injection -> engineer only (section 6).
TRAIN_COMMANDS_INJECTION = ("COMMS_LOSS", "COMMS_RESTORE")
SIM_ACTIONS = ("START", "PAUSE", "RESUME", "RESET", "SPEED")
ALARM_SEVERITIES = ("CRITICAL", "HIGH", "MEDIUM", "LOW", "INFORMATIONAL")
ALARM_STATUSES = ("ACTIVE", "ACKNOWLEDGED", "CLEARED")
ALARM_CATEGORIES = ("SIGNAL_FAILURE", "TRACK_OCCUPANCY_FAULT", "SWITCH_FAILURE",
                    "COMMUNICATION_LOSS", "ROUTE_CONFLICT", "SENSOR_FAILURE",
                    "INTERLOCKING_REJECTION", "TRAIN_DELAY", "SIMULATOR_FAULT")
SPEED_MIN = 0.1
SPEED_MAX = 50.0


class ApiError(Exception):
    """A refusal we can describe to the caller. Never a 5xx, never a verdict."""

    def __init__(self, status, code, message, **detail):
        Exception.__init__(self, message)
        self.status = int(status)
        self.code = code
        self.message = message
        self.detail = detail or None


def bad_request(message, **d):
    return ApiError(400, "BAD_REQUEST", message, **d)


def forbidden(message, **d):
    return ApiError(403, "ROLE_NOT_PERMITTED", message, **d)


def not_found(message, **d):
    return ApiError(404, "NOT_FOUND", message, **d)


def method_not_allowed(message, **d):
    return ApiError(405, "METHOD_NOT_ALLOWED", message, **d)


def too_large(message, **d):
    # 413 and not 400: the body may be perfectly well-formed JSON. Saying
    # "malformed" would be a lie, and the operator needs to know it was size.
    return ApiError(413, "BODY_TOO_LARGE", message, **d)


def unprocessable(message, **d):
    return ApiError(422, "BAD_ENUM_VALUE", message, **d)


def out_of_range(message, **d):
    # Also 422 ("bad enum value" in contract section 6 terms: the value is of
    # the right type but not an acceptable one), with its own code so a client
    # can tell "not a legal aspect" from "speed 9999 is off the scale".
    return ApiError(422, "VALUE_OUT_OF_RANGE", message, **d)


def engine_error(message, **d):
    return ApiError(500, "ENGINE_ERROR", message, **d)


# ---- body parsing -------------------------------------------------------

def parse_json_object(raw):
    """Bytes -> dict. An empty body is {} (POSTs with no parameters are legal)."""
    if not raw or not raw.strip():
        return {}
    try:
        text = raw.decode("utf-8")
    except UnicodeDecodeError:
        raise bad_request("request body is not valid UTF-8")
    try:
        value = json.loads(text)
    except ValueError as exc:
        raise bad_request("request body is not valid JSON: %s" % exc)
    if not isinstance(value, dict):
        raise bad_request("request body must be a JSON object, got %s"
                          % type(value).__name__)
    return value


def req_str(body, field, maxlen=128):
    if field not in body:
        raise bad_request("missing required field '%s'" % field, field=field)
    value = body[field]
    if not isinstance(value, str):
        raise bad_request("field '%s' must be a string, got %s"
                          % (field, type(value).__name__), field=field)
    value = value.strip()
    if not value:
        raise bad_request("field '%s' must not be empty" % field, field=field)
    if len(value) > maxlen:
        raise bad_request("field '%s' is longer than %d characters" % (field, maxlen),
                          field=field)
    return value


def opt_str(body, field, maxlen=128):
    if field not in body or body[field] is None:
        return None
    return req_str(body, field, maxlen)


def req_enum(body, field, allowed):
    value = req_str(body, field, 64).upper()
    if value not in allowed:
        raise unprocessable("field '%s' must be one of: %s" % (field, ", ".join(allowed)),
                            field=field, value=value, allowed=list(allowed))
    return value


def req_number(body, field, lo, hi):
    if field not in body:
        raise bad_request("missing required field '%s'" % field, field=field)
    value = body[field]
    # bool is an int subclass in Python; True is not a speed.
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise bad_request("field '%s' must be a number, got %s"
                          % (field, type(value).__name__), field=field)
    value = float(value)
    if not (lo <= value <= hi):
        raise out_of_range("field '%s' must be between %s and %s" % (field, lo, hi),
                           field=field, value=value, min=lo, max=hi)
    return value


# ---- query string parsing ----------------------------------------------

def query_enum(query, key, allowed):
    raw = query.get(key)
    if raw is None or str(raw).strip() == "":
        return None
    value = str(raw).strip().upper()
    if value not in allowed:
        raise unprocessable("query parameter '%s' must be one of: %s"
                            % (key, ", ".join(allowed)),
                            param=key, value=value, allowed=list(allowed))
    return value


def query_int(query, key, default=None, lo=1, hi=5000):
    raw = query.get(key)
    if raw is None or str(raw).strip() == "":
        return default
    try:
        n = int(str(raw).strip())
    except ValueError:
        raise bad_request("query parameter '%s' must be an integer" % key,
                          param=key, value=str(raw)[:64])
    # Clamped rather than refused: a UI asking for limit=100000 should get the
    # ceiling, not an error, and the ceiling protects the event ring buffer.
    return max(lo, min(hi, n))


def query_str(query, key, maxlen=128):
    raw = query.get(key)
    if raw is None:
        return None
    value = str(raw).strip()
    if not value:
        return None
    if len(value) > maxlen:
        raise bad_request("query parameter '%s' is longer than %d characters"
                          % (key, maxlen), param=key)
    return value
