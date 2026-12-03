# infra/fwpanel/Dockerfile (owner: M1) — Firewall Control Console (admin plane).
# Out-of-band management tool: drives nftables in fw1/fw2 via the Docker API
# (mounted docker.sock). No lab-network connectivity; publishes 127.0.0.1:8090.
FROM python:3.12-slim
RUN pip install --no-cache-dir "docker>=7,<8"
COPY app.py /app/app.py
EXPOSE 8090
CMD ["python", "/app/app.py"]
