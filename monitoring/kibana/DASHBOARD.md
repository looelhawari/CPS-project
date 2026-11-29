# Kibana dashboard — panel spec (owner: M4)

Data view: `otgw-*`, time field `@timestamp`. Run `setup_dashboard.sh` to create the data
view, then build these panels (or import `otgw-dashboard.ndjson` if present).

| Panel | Type | Query / metric |
|-------|------|----------------|
| Login failures over time | bar (date histogram) | `event_type:auth_fail`, split by `src_ip.keyword` |
| Active remote sessions | metric | `event_type:login_ok` minus matching session-close events |
| Firewall drops by dst | data table | `event_type:fw_drop`, group by `dst_ip.keyword`, `dpt` |
| JIT grants vs revokes | bar | `event_type:(jit_grant OR jit_revoke)` |
| Cert-invalid attempts | metric | `event_type:cert_invalid` |
| Source health | heatmap / last-seen | last `@timestamp` per `fields.source_id.keyword` (flatline input) |
| Time-to-alert (MTTD) | scripted / table | per scenario: `alert.@timestamp − attack_marker.@timestamp` |

MTTD = mean over scenarios of (alert_time − marker_time). The run harness stamps each
scenario start as `event_type:attack_marker scenario:NN` into `otgw-manual`; compute
`alert_time − marker_time` per scenario and average. `integration/run_all.sh` records the
wall-clock `ttd_seconds` into `results.csv` directly.
