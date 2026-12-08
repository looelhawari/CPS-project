# PowerShield OT — platform backend
# Zone F (security monitoring / response). Has NO network path into the OT zones:
# it receives events pushed to it and acts only on the cyber/identity plane.
FROM python:3.12-slim

ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1

WORKDIR /app

# curl is needed by the healthcheck only.
RUN apt-get update \
 && apt-get install -y --no-install-recommends curl \
 && rm -rf /var/lib/apt/lists/*

COPY requirements.txt /app/requirements.txt
RUN pip install --no-cache-dir -r /app/requirements.txt

COPY app /app/app

# Run unprivileged. The backend never needs root.
RUN useradd --uid 10001 --no-create-home --shell /usr/sbin/nologin psvc \
 && chown -R psvc:psvc /app
USER psvc

EXPOSE 9000

HEALTHCHECK --interval=15s --timeout=5s --start-period=30s --retries=5 \
  CMD curl -fsS http://127.0.0.1:9000/healthz || exit 1

CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "9000", "--no-server-header"]
