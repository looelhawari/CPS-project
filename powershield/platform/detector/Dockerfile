# PowerShield OT — detection engine (Zone F)
# Standard library only. It reads events and writes detections; it has no
# ability to act on the process, and any response it asks for is gated by the
# backend's Safety Guard.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app
COPY detector.py /app/detector.py

RUN useradd --uid 10004 --no-create-home --shell /usr/sbin/nologin psdet \
 && mkdir -p /state && chown -R psdet:psdet /app /state
USER psdet

CMD ["python", "-u", "detector.py"]
