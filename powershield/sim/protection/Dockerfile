# PowerShield OT — protection service (Zone E)
#
# Standard library only, on purpose: the protection loop must have the smallest
# possible dependency and attack surface, and must not share a dependency tree
# with the security platform.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

COPY relays.py service.py /app/

RUN useradd --uid 10002 --no-create-home --shell /usr/sbin/nologin psprot \
 && chown -R psprot:psprot /app
USER psprot

EXPOSE 9102

HEALTHCHECK --interval=15s --timeout=5s --start-period=20s --retries=5 \
  CMD curl -fsS http://127.0.0.1:9102/healthz || exit 1

CMD ["python", "-u", "service.py"]
