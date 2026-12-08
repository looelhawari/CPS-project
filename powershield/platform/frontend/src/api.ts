/** Typed client for the PowerShield platform API.
 *
 * Everything this console shows comes from these endpoints. There is no mocked
 * or placeholder data anywhere in the UI: if the backend has nothing, the panel
 * says so rather than inventing a plausible-looking chart.
 */

const BASE = '/api/v1'

export type Severity = number

export interface Incident {
  id: number
  opened_at: string
  updated_at: string
  closed_at: string | null
  status: string
  severity: Severity
  title: string
  summary: string
  kill_chain_stage: string
  stages_seen: string[]
  asset_id: string | null
  correlation_id: string | null
  process_impact: boolean
  detection_count: number
}

export interface DetectionRow {
  ts: string
  rule_id: string
  rule_name: string
  layer: 'atomic' | 'baseline' | 'process_aware' | 'ml'
  severity: Severity
  confidence: number
  asset_id: string | null
  description: string
  evidence: Record<string, unknown>
  labels: Record<string, unknown>
}

export interface IncidentDetail {
  incident: Omit<Incident, 'detection_count'>
  timeline: DetectionRow[]
}

export interface SafetyVerdict {
  verdict: 'allow' | 'require_approval' | 'deny'
  tier: number
  reasons: string[]
  policy_version: string
  action_type: string
  decision_id: number | null
}

export interface ActionRow {
  id: number
  ts: string
  action_type: string
  target: Record<string, unknown>
  tier: number
  status: string
  playbook: string | null
  incident_id: number | null
  requested_by: string
  safety: SafetyVerdict | null
  result: Record<string, unknown>
  rollback: Record<string, unknown>
}

export interface Asset {
  asset_id: string
  name: string
  kind: string
  zone: string
  safety_class: 'process' | 'protection' | 'automation' | 'it' | 'security'
  criticality: number
  ip: string | null
  protocols: string[]
  role: string | null
  attributes: Record<string, unknown>
  first_seen: string
  last_seen: string
}

export interface EventRow {
  id: number
  event_uid: string
  ts: string
  source_type: string
  source_id: string
  category: string
  action: string
  outcome: string
  severity: Severity
  zone: string | null
  asset_id: string | null
  process_context: Record<string, unknown>
  detail: Record<string, unknown>
}

export interface Policy {
  policy_version: string
  forbidden_actions: string[]
  tiers: Record<
    string,
    {
      tier: number
      reversible: boolean
      cyber_only: boolean
      description: string
      executor_implemented: boolean
    }
  >
  sensitive: {
    safety_classes: string[]
    zones: string[]
    protocols: string[]
    networks: string[]
  }
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(BASE + path, { headers: { Accept: 'application/json' } })
  if (!res.ok) throw new Error(`${path} returned HTTP ${res.status}`)
  return (await res.json()) as T
}

export const api = {
  incidents: () => get<Incident[]>('/incidents?limit=100'),
  incident: (id: number) => get<IncidentDetail>(`/incidents/${id}`),
  actions: () => get<ActionRow[]>('/actions?limit=60'),
  assets: () => get<Asset[]>('/assets'),
  policy: () => get<Policy>('/actions/policy'),
  events: (limit = 40) =>
    get<{ count: number; cursor: number; events: EventRow[] }>(
      `/events?limit=${limit}&category=process`,
    ),
}

/** Severity -> status role. Paired with an icon and a word everywhere it is used. */
export function severityStatus(s: Severity): 'good' | 'warning' | 'serious' | 'critical' {
  if (s >= 85) return 'critical'
  if (s >= 70) return 'serious'
  if (s >= 40) return 'warning'
  return 'good'
}

export function severityWord(s: Severity): string {
  return { good: 'Low', warning: 'Elevated', serious: 'High', critical: 'Critical' }[
    severityStatus(s)
  ]
}

export function shortTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(11, 19) + 'Z'
}

export function shortDateTime(iso: string): string {
  const d = new Date(iso)
  return Number.isNaN(d.getTime()) ? iso : d.toISOString().slice(0, 19).replace('T', ' ') + 'Z'
}
