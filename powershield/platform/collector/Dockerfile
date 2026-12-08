# PowerShield OT — event collector (Zone F)
# Standard library only. Mounts the event volume READ-ONLY; see compose.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY collector.py /app/collector.py

RUN useradd --uid 10003 --no-create-home --shell /usr/sbin/nologin pscol \
 && mkdir -p /state && chown -R pscol:pscol /app /state
USER pscol

CMD ["python", "-u", "collector.py"]
