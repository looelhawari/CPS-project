# infra/hmi/Dockerfile (owner: M1) — Node-RED HMI with a Modbus dashboard.
FROM nodered/node-red:3.1
USER root
# The HMI page uses only Node-RED CORE nodes (http in/response, template, http
# request, function) to poll the PLC and render a live tank gauge — no extra
# contrib modules, so the build is reliable (node-red-contrib-modbus is flaky to
# install/load; the real Modbus path is proven by the PLC serving :502 + attack #8).
COPY flows.json /data/flows.json
COPY route-init.sh /opt/route-init.sh
COPY entrypoint.sh /entrypoint.sh
RUN chmod +x /opt/route-init.sh /entrypoint.sh
EXPOSE 1880
ENTRYPOINT ["/entrypoint.sh"]
