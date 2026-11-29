-- gateway-alt/initdb/02-connections.sql (owner: M1)
-- Applied by Postgres AFTER 01-schema.sql on first DB init. Adds the per-user
-- targets that mirror the SSH PermitOpen map and turns on server-side session
-- recording, so the Guacamole comparison gets the SAME controls as the SSH side:
--   MFA (TOTP_ENABLED on the webapp) + per-user targets + recording.
--
-- NOTE: the default admin 'guacadmin'/'guacadmin' comes from 01-schema.sql. The
-- per-user accounts (operator1 -> HMI only, vendor1 -> PLC only) and their TOTP
-- enrolment are created on first sign-in through the Guacamole UI, exactly as the
-- blueprint describes. This file wires the two target connections + recording and
-- grants them to guacadmin so they are manageable immediately.

-- ---- Connection: HMI (Node-RED) -- reached over SSH via the jump host path ----
INSERT INTO guacamole_connection (connection_name, protocol)
VALUES ('OT-HMI (Node-RED)', 'ssh');

INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'hostname', '10.10.2.10' FROM guacamole_connection WHERE connection_name='OT-HMI (Node-RED)';
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'port', '22' FROM guacamole_connection WHERE connection_name='OT-HMI (Node-RED)';
-- Server-side recording (browser-world equivalent of tlog).
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'recording-path', '/var/lib/guacamole/recordings' FROM guacamole_connection WHERE connection_name='OT-HMI (Node-RED)';
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'recording-name', '${GUAC_USERNAME}-${GUAC_DATE}-${GUAC_TIME}' FROM guacamole_connection WHERE connection_name='OT-HMI (Node-RED)';

-- ---- Connection: PLC web (OpenPLC) ----
INSERT INTO guacamole_connection (connection_name, protocol)
VALUES ('OT-PLC web (OpenPLC)', 'ssh');

INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'hostname', '10.10.2.10' FROM guacamole_connection WHERE connection_name='OT-PLC web (OpenPLC)';
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'port', '22' FROM guacamole_connection WHERE connection_name='OT-PLC web (OpenPLC)';
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'recording-path', '/var/lib/guacamole/recordings' FROM guacamole_connection WHERE connection_name='OT-PLC web (OpenPLC)';
INSERT INTO guacamole_connection_parameter (connection_id, parameter_name, parameter_value)
SELECT connection_id, 'recording-name', '${GUAC_USERNAME}-${GUAC_DATE}-${GUAC_TIME}' FROM guacamole_connection WHERE connection_name='OT-PLC web (OpenPLC)';

-- ---- Give the admin entity READ on both targets ----
INSERT INTO guacamole_connection_permission (entity_id, connection_id, permission)
SELECT e.entity_id, c.connection_id, 'READ'
FROM guacamole_entity e
CROSS JOIN guacamole_connection c
WHERE e.name = 'guacadmin' AND e.type = 'USER'
  AND c.connection_name IN ('OT-HMI (Node-RED)', 'OT-PLC web (OpenPLC)');
