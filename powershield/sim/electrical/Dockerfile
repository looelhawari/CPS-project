# PowerShield OT -- electrical simulation service (the digital twin)
#
# SIMULATION ONLY. This container models a synthetic 110/20 kV substation with
# pandapower. It has no connection to, and makes no reference to, any real
# electrical installation, and it contains no cybersecurity logic.
#
# The image is a few hundred MB because pandapower pulls numpy, pandas, scipy
# and pandera. That is expected and is not worked around with tricks that would
# break the solver. numba is deliberately not installed (benchmarked: no useful
# speed-up on this model, ~70 MB of extra image).

# ---- build stage: compile wheels into a venv -------------------------------
FROM python:3.12-slim AS build

ENV PIP_DISABLE_PIP_VERSION_CHECK=1 \
    PIP_NO_CACHE_DIR=1 \
    PYTHONDONTWRITEBYTECODE=1

WORKDIR /build
COPY requirements.txt .
RUN python -m venv /opt/venv \
 && /opt/venv/bin/pip install --no-cache-dir -r requirements.txt \
 && find /opt/venv -name '__pycache__' -type d -prune -exec rm -rf {} + \
 && find /opt/venv -name 'tests' -type d -prune -exec rm -rf {} +

# ---- runtime stage --------------------------------------------------------
FROM python:3.12-slim AS runtime

LABEL org.opencontainers.image.title="powershield-electrical" \
      org.opencontainers.image.description="Quasi-static pandapower digital twin of a 110/20 kV substation (simulation only)" \
      org.opencontainers.image.licenses="BSD-3-Clause" \
      io.powershield.simulation-only="true" \
      io.powershield.contains-security-logic="false"

ENV PATH="/opt/venv/bin:$PATH" \
    PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PYTHONHASHSEED=0 \
    # --- service configuration (override at run time; no secrets here) ---
    PS_HTTP_HOST=0.0.0.0 \
    PS_PORT=8080 \
    PS_TICK_HZ=2.0 \
    PS_SOURCE_ID=ps-electrical \
    PS_BACKEND_URL=http://ps-backend:9000/api/v1/events \
    PS_EVENTS_ENABLED=1 \
    PS_EVENT_TIMEOUT_S=1.0 \
    PS_FAULT_R_FACTOR=0.6 \
    PS_FAULT_MAX_DURATION_S=60.0 \
    PS_LOG_LEVEL=INFO \
    # pandapower/numpy are single-threaded here on purpose: this container
    # shares a 16 GB laptop with ~17 others and the model is tiny, so BLAS
    # thread pools only add RAM and context switching.
    OMP_NUM_THREADS=1 \
    OPENBLAS_NUM_THREADS=1 \
    MKL_NUM_THREADS=1 \
    NUMEXPR_NUM_THREADS=1

COPY --from=build /opt/venv /opt/venv

WORKDIR /app
COPY model.py service.py events.py verify.py ./

# Non-root, no shell, no home: the service only needs to read /app.
RUN groupadd --system --gid 10001 powershield \
 && useradd --system --uid 10001 --gid 10001 --no-create-home \
            --shell /usr/sbin/nologin powershield \
 && chown -R root:root /app && chmod -R a=rX /app
USER 10001:10001

EXPOSE 8080

# Uses the interpreter already in the image rather than adding curl/wget.
HEALTHCHECK --interval=15s --timeout=5s --start-period=45s --retries=3 \
  CMD ["python", "-c", "import json,os,urllib.request,sys;\
r=json.load(urllib.request.urlopen('http://127.0.0.1:'+os.environ.get('PS_PORT','8080')+'/healthz',timeout=4));\
sys.exit(0 if r.get('status')=='ok' else 1)"]

ENTRYPOINT ["python", "-u", "service.py"]
