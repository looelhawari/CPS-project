# infra/hmi/Dockerfile (owner: M1) — Node-RED HMI with a Modbus dashboard.
FROM nodered/node-red:3.1
USER root
# Modbus client to poll the PLC + the dashboard UI nodes for the gauge/LED.
RUN npm install --unsafe-perm --no-update-notifier --no-fund \
        node-red-contrib-modbus node-red-dashboard
COPY flows.json /data/flows.json
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh
EXPOSE 1880
ENTRYPOINT ["/entrypoint.sh"]
