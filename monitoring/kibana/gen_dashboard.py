#!/usr/bin/env python3
# monitoring/kibana/gen_dashboard.py (owner: M4) — generate otgw-dashboard.ndjson
# (a self-contained Kibana saved-objects export: data view + visualizations +
# dashboard) that setup_dashboard.sh imports. Legacy visualization type is used
# because its JSON is stable across 8.x and imports reliably.
import json, sys

DV = "otgw-dataview"          # fixed data-view id so references resolve on import

def idx_ref():
    return [{"name": "kibanaSavedObjectMeta.searchSourceJSON.index",
             "type": "index-pattern", "id": DV}]

def search_source(query):
    return json.dumps({"query": {"query": query, "language": "kuery"},
                       "filter": [],
                       "indexRefName": "kibanaSavedObjectMeta.searchSourceJSON.index"})

def viz(vid, title, visstate, query):
    return {"type": "visualization", "id": vid,
            "attributes": {"title": title, "visState": json.dumps(visstate),
                           "uiStateJSON": "{}", "description": "",
                           "version": 1,
                           "kibanaSavedObjectMeta": {"searchSourceJSON": search_source(query)}},
            "references": idx_ref(), "coreMigrationVersion": "8.14.3"}

def count_metric(vid, title, query):
    vs = {"title": title, "type": "metric",
          "aggs": [{"id": "1", "enabled": True, "type": "count", "schema": "metric", "params": {}}],
          "params": {"metric": {"percentageMode": False,
                                "metricColorMode": "None", "labels": {"show": True}}}}
    return viz(vid, title, vs, query)

def terms_table(vid, title, query, field, size=10):
    vs = {"title": title, "type": "table",
          "aggs": [{"id": "1", "enabled": True, "type": "count", "schema": "metric", "params": {}},
                   {"id": "2", "enabled": True, "type": "terms", "schema": "bucket",
                    "params": {"field": field, "size": size, "order": "desc", "orderBy": "1"}}],
          "params": {"perPage": 10, "showTotal": True}}
    return viz(vid, title, vs, query)

def date_hist(vid, title, query, split_field=None):
    aggs = [{"id": "1", "enabled": True, "type": "count", "schema": "metric", "params": {}},
            {"id": "2", "enabled": True, "type": "date_histogram", "schema": "segment",
             "params": {"field": "@timestamp", "interval": "auto", "min_doc_count": 1}}]
    if split_field:
        aggs.append({"id": "3", "enabled": True, "type": "terms", "schema": "group",
                     "params": {"field": split_field, "size": 5, "order": "desc", "orderBy": "1"}})
    vs = {"title": title, "type": "histogram", "aggs": aggs,
          "params": {"addLegend": True, "addTimeMarker": False}}
    return viz(vid, title, vs, query)

objects = []

# 1) the data view
objects.append({"type": "index-pattern", "id": DV,
                "attributes": {"title": "otgw-*", "name": "OT Gateway",
                               "timeFieldName": "@timestamp"},
                "references": [], "coreMigrationVersion": "8.14.3"})

# 2) visualizations (one per contract dashboard panel)
objects.append(date_hist("otgw-login-failures", "Login failures over time",
                         "event_type:auth_fail", "src_ip.keyword"))
objects.append(terms_table("otgw-fw-drops", "Firewall drops by destination",
                           "event_type:fw_drop", "dst_ip.keyword"))
objects.append(count_metric("otgw-cert-invalid", "Cert-invalid attempts", "event_type:cert_invalid"))
objects.append(terms_table("otgw-jit", "JIT grants vs revokes",
                           "event_type:jit_grant or event_type:jit_revoke", "event_type.keyword"))
objects.append(terms_table("otgw-source-health", "Source health (docs per source)",
                           "*", "fields.source_id.keyword"))
objects.append(count_metric("otgw-totp-abuse", "TOTP failures", "event_type:totp"))

# 3) the dashboard tying them together
panels = []
layout = [("otgw-login-failures", 0, 0, 24, 15), ("otgw-fw-drops", 24, 0, 24, 15),
          ("otgw-cert-invalid", 0, 15, 12, 10), ("otgw-totp-abuse", 12, 15, 12, 10),
          ("otgw-jit", 24, 15, 12, 10), ("otgw-source-health", 36, 15, 12, 10)]
refs = []
for i, (vid, x, y, w, h) in enumerate(layout):
    pid = f"panel_{i}"
    panels.append({"version": "8.14.3", "type": "visualization",
                   "gridData": {"x": x, "y": y, "w": w, "h": h, "i": pid},
                   "panelIndex": pid, "embeddableConfig": {}, "panelRefName": f"panel_{pid}"})
    refs.append({"name": f"{pid}:panel_{pid}", "type": "visualization", "id": vid})

objects.append({"type": "dashboard", "id": "otgw-dashboard",
                "attributes": {"title": "OT Gateway — Security Monitoring",
                               "description": "Login failures, firewall drops, JIT, cert-invalid, source health",
                               "panelsJSON": json.dumps(panels),
                               "optionsJSON": json.dumps({"useMargins": True, "hidePanelTitles": False}),
                               "timeRestore": False, "version": 1,
                               "kibanaSavedObjectMeta": {"searchSourceJSON": json.dumps({"query": {"query": "", "language": "kuery"}, "filter": []})}},
                "references": refs, "coreMigrationVersion": "8.14.3"})

out = sys.argv[1] if len(sys.argv) > 1 else "otgw-dashboard.ndjson"
with open(out, "w") as f:
    for o in objects:
        f.write(json.dumps(o) + "\n")
print(f"wrote {out} ({len(objects)} objects)")
