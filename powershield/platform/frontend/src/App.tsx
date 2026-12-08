/** PowerShield OT — security operations console (Phase 8 slice: one view).
 *
 * Shows the end-to-end loop on live backend data: process events from the twin,
 * the incidents correlated from them, the detection timeline with its electrical
 * evidence, and every response action with the Safety Guard's ruling on it.
 *
 * Deliberately NOT here yet: the single-line diagram, the network/topology view,
 * identity, analytics and the attack lab. They are listed as pending rather than
 * stubbed, because a panel that looks live but is not is worse than no panel.
 */
import { useEffect, useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import {
  api,
  severityStatus,
  shortDateTime,
  shortTime,
  type ActionRow,
  type Asset,
  type EventRow,
  type Incident,
  type Policy,
} from './api'
import {
  ActionStatusPill,
  Card,
  Empty,
  ErrorNote,
  Pill,
  SeverityPill,
  StatTile,
  VerdictPill,
} from './components/Bits'

const REFETCH = 3000

function useTheme() {
  const [theme, setTheme] = useState<'light' | 'dark'>(
    () => (localStorage.getItem('ps-theme') as 'light' | 'dark' | null) ?? 'dark',
  )
  useEffect(() => {
    document.documentElement.dataset.theme = theme
    localStorage.setItem('ps-theme', theme)
  }, [theme])
  return { theme, toggle: () => setTheme((t) => (t === 'dark' ? 'light' : 'dark')) }
}

// ---------------------------------------------------------------- tiles
function Tiles({
  incidents,
  actions,
  assets,
}: {
  incidents: Incident[]
  actions: ActionRow[]
  assets: Asset[]
}) {
  const open = incidents.filter((i) => i.status === 'open')
  const worst = open.reduce((m, i) => Math.max(m, i.severity), 0)
  const processImpact = open.filter((i) => i.process_impact).length
  const denied = actions.filter((a) => a.status === 'denied').length
  const awaiting = actions.filter((a) => a.status === 'awaiting_approval').length
  const protectedAssets = assets.filter(
    (a) => a.safety_class === 'process' || a.safety_class === 'protection',
  ).length

  return (
    <div className="grid tiles">
      <StatTile
        label="Open incidents"
        value={open.length}
        caption={open.length ? `worst severity ${worst}` : 'nothing open'}
        {...(open.length ? { status: severityStatus(worst) } : { status: 'good' as const })}
      />
      <StatTile
        label="With process impact"
        value={processImpact}
        caption={processImpact ? 'touching process or protection assets' : 'none'}
        status={processImpact ? 'critical' : 'good'}
      />
      <StatTile
        label="Actions denied by Safety Guard"
        value={denied}
        caption={denied ? 'blocked before execution' : 'none attempted'}
        status={denied ? 'critical' : 'good'}
      />
      <StatTile
        label="Awaiting human approval"
        value={awaiting}
        caption={awaiting ? 'tier 3, safety-sensitive' : 'queue clear'}
        status={awaiting ? 'warning' : 'good'}
      />
      <StatTile
        label="Protected assets"
        value={protectedAssets}
        caption="process + protection class"
      />
    </div>
  )
}

// ----------------------------------------------------------- incidents
function Incidents({
  incidents,
  selected,
  onSelect,
}: {
  incidents: Incident[]
  selected: number | null
  onSelect: (id: number) => void
}) {
  if (!incidents.length) {
    return (
      <Card title="Incidents">
        <Empty>
          No incidents. The detection engine is running; nothing has correlated yet.
        </Empty>
      </Card>
    )
  }
  return (
    <Card
      title={`Incidents (${incidents.length})`}
      note="An incident aggregates detections that share a correlation id, or the same asset inside a 30-minute window. Severity rises as a chain advances through more kill-chain stages."
    >
      <table>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Severity</th>
            <th>Title</th>
            <th>Asset</th>
            <th>Stage</th>
            <th className="num">Det.</th>
            <th>Opened</th>
          </tr>
        </thead>
        <tbody>
          {incidents.map((i) => (
            <tr
              key={i.id}
              className="clickable"
              aria-selected={selected === i.id}
              onClick={() => onSelect(i.id)}
            >
              <td className="num">{i.id}</td>
              <td>
                <SeverityPill value={i.severity} />
              </td>
              <td>
                {i.title}
                {i.process_impact ? (
                  <div className="tags">
                    <Pill status="critical">Process impact</Pill>
                  </div>
                ) : null}
              </td>
              <td className="mono">{i.asset_id ?? '—'}</td>
              <td>{i.kill_chain_stage.replace(/_/g, ' ')}</td>
              <td className="num">{i.detection_count}</td>
              <td className="num">{shortTime(i.opened_at)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

// ------------------------------------------------------ incident detail
function Detail({ id }: { id: number }) {
  const q = useQuery({
    queryKey: ['incident', id],
    queryFn: () => api.incident(id),
    refetchInterval: REFETCH,
  })
  if (q.isError) {
    return (
      <Card title="Detection timeline">
        <ErrorNote error={q.error} />
      </Card>
    )
  }
  if (!q.data) {
    return (
      <Card title="Detection timeline">
        <Empty>Loading incident {id}…</Empty>
      </Card>
    )
  }
  const { incident, timeline } = q.data
  return (
    <Card
      title={`Incident ${incident.id} — detection timeline`}
      note="Evidence is the electrical context captured at the moment of the event. That join is what lets the engine distinguish a protection operation from a manipulation."
    >
      <dl className="kv" style={{ marginBottom: 14 }}>
        <dt>Status</dt>
        <dd>{incident.status}</dd>
        <dt>Severity</dt>
        <dd>
          <SeverityPill value={incident.severity} />
        </dd>
        <dt>Asset</dt>
        <dd className="mono">{incident.asset_id ?? '—'}</dd>
        <dt>Stages seen</dt>
        <dd>{incident.stages_seen.join(' → ').replace(/_/g, ' ') || '—'}</dd>
        <dt>Correlation</dt>
        <dd className="mono">{incident.correlation_id ?? '—'}</dd>
        <dt>Opened</dt>
        <dd>{shortDateTime(incident.opened_at)}</dd>
      </dl>

      <ul className="timeline">
        {timeline.map((d, n) => (
          <li key={`${d.rule_id}-${n}`}>
            <div className="when">{shortDateTime(d.ts)}</div>
            <div className="what">
              {d.rule_id} — {d.rule_name}
            </div>
            <div className="why">{d.description}</div>
            <div className="tags">
              <span className="tag">layer: {d.layer.replace(/_/g, '-')}</span>
              <span className="tag">confidence {d.confidence}%</span>
              {(d.labels.mitre_ics as string[] | undefined)?.map((t) => (
                <span className="tag" key={t}>
                  ATT&amp;CK ICS {t}
                </span>
              ))}
              {(d.labels.iec62443 as string[] | undefined)?.map((t) => (
                <span className="tag" key={t}>
                  IEC 62443 {t}
                </span>
              ))}
            </div>
            <Evidence evidence={d.evidence} />
          </li>
        ))}
      </ul>
    </Card>
  )
}

const EVIDENCE_LABELS: Record<string, string> = {
  breaker: 'Breaker',
  claimed_source: 'Command claimed source',
  fault_active_at_event: 'Fault active',
  protection_picked_up: 'Elements picked up',
  protection_tripped: 'Relays tripped',
  seconds_since_trip: 'Seconds since last trip',
  cause_window_s: 'Cause window (s)',
  reason_given: 'Reason given',
  requested_action: 'Requested action',
  relay: 'Relay',
  clear_timeout_s: 'Clear timeout (s)',
}

function Evidence({ evidence }: { evidence: Record<string, unknown> }) {
  const rows = Object.entries(EVIDENCE_LABELS)
    .filter(([k]) => k in evidence)
    .map(([k, label]) => [label, evidence[k]] as const)
  if (!rows.length) return null
  return (
    <dl className="kv" style={{ marginTop: 8 }}>
      {rows.map(([label, value]) => (
        <div key={label} style={{ display: 'contents' }}>
          <dt>{label}</dt>
          <dd>{fmt(value)}</dd>
        </div>
      ))}
    </dl>
  )
}

function fmt(v: unknown): string {
  if (v === null || v === undefined) return '—'
  if (Array.isArray(v)) return v.length ? v.join(', ') : 'none'
  if (typeof v === 'boolean') return v ? 'yes' : 'no'
  return String(v)
}

// -------------------------------------------------------- process state
function ProcessState({ events, assets }: { events: EventRow[]; assets: Asset[] }) {
  // Latest known breaker states, newest event wins.
  const states = new Map<string, boolean>()
  for (const e of [...events].reverse()) {
    const ctx = e.process_context as { breakers?: Record<string, boolean> }
    if (ctx?.breakers) for (const [k, v] of Object.entries(ctx.breakers)) states.set(k, v)
  }
  const breakers = assets.filter((a) => a.kind === 'breaker')

  if (!states.size && !breakers.length) {
    return (
      <Card title="Process state">
        <Empty>
          No process telemetry yet. The electrical twin publishes breaker state and bus
          voltages; this panel fills in once it is running.
        </Empty>
      </Card>
    )
  }

  const known = breakers.length
    ? breakers.map((b) => [b.asset_id, states.get(b.asset_id)] as const)
    : [...states.entries()].map(([k, v]) => [k, v] as const)

  return (
    <Card
      title="Process state"
      note="Read-only. This console cannot operate a breaker: breaker operation is a forbidden action in the Safety Guard, and no control path from here exists."
    >
      <table>
        <thead>
          <tr>
            <th>Breaker</th>
            <th>State</th>
            <th>Zone</th>
          </tr>
        </thead>
        <tbody>
          {known.map(([name, closed]) => {
            const asset = assets.find((a) => a.asset_id === name)
            return (
              <tr key={name}>
                <td className="mono">{name}</td>
                <td>
                  {closed === undefined ? (
                    <Pill status="neutral">Unknown</Pill>
                  ) : closed ? (
                    <Pill status="good">Closed</Pill>
                  ) : (
                    <Pill status="serious">Open</Pill>
                  )}
                </td>
                <td>{asset?.zone ?? '—'}</td>
              </tr>
            )
          })}
        </tbody>
      </table>
    </Card>
  )
}

// -------------------------------------------------------- action feed
function Actions({ actions }: { actions: ActionRow[] }) {
  if (!actions.length) {
    return (
      <Card title="Response actions">
        <Empty>No response actions requested yet.</Empty>
      </Card>
    )
  }
  return (
    <Card
      title="Response actions & Safety Guard rulings"
      note="Every action passes the Safety Guard before it can execute. A 'Failed' row with a not_implemented result is an executor that is registered but not yet wired — recorded as a failure rather than reported as done."
    >
      <table>
        <thead>
          <tr>
            <th className="num">#</th>
            <th>Action</th>
            <th>Target</th>
            <th className="num">Tier</th>
            <th>Verdict</th>
            <th>Status</th>
            <th>At</th>
          </tr>
        </thead>
        <tbody>
          {actions.map((a) => (
            <tr key={a.id}>
              <td className="num">{a.id}</td>
              <td className="mono">{a.action_type}</td>
              <td className="mono">
                {(a.target.asset_id as string) ?? (a.target.ip as string) ?? '—'}
              </td>
              <td className="num">{a.tier || '—'}</td>
              <td>{a.safety ? <VerdictPill verdict={a.safety.verdict} /> : '—'}</td>
              <td>
                <ActionStatusPill status={a.status} />
              </td>
              <td className="num">{shortTime(a.ts)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </Card>
  )
}

// -------------------------------------------------------- safety policy
function SafetyPolicy({ policy }: { policy: Policy }) {
  const byTier = [1, 2, 3].map((t) => ({
    tier: t,
    items: Object.entries(policy.tiers).filter(([, v]) => v.tier === t),
  }))
  return (
    <Card
      title={`Safety Guard policy ${policy.policy_version}`}
      note="Published verbatim from the running backend. An action type absent from every list below is denied by default."
    >
      <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 8px' }}>
        <strong style={{ color: 'var(--text-primary)' }}>Forbidden</strong> — never
        executable, by anyone, with any approval:
      </p>
      <ul className="forbidden-list">
        {policy.forbidden_actions.map((a) => (
          <li key={a}>{a}</li>
        ))}
      </ul>
      {byTier.map(({ tier, items }) => (
        <div key={tier} style={{ marginTop: 14 }}>
          <p style={{ fontSize: 12.5, color: 'var(--text-secondary)', margin: '0 0 6px' }}>
            <strong style={{ color: 'var(--text-primary)' }}>Tier {tier}</strong>{' '}
            {tier === 1
              ? '— automatic, reversible, cyber-plane only'
              : tier === 2
                ? '— automatic but rate-limited and audited'
                : '— human approval always required'}
          </p>
          <div className="tags">
            {items.map(([name, v]) => (
              <span className="tag" key={name} title={v.description}>
                {name}
                {v.executor_implemented ? '' : ' (not wired)'}
              </span>
            ))}
          </div>
        </div>
      ))}
    </Card>
  )
}

// ------------------------------------------------------------------ app
export default function App() {
  const { theme, toggle } = useTheme()
  const [selected, setSelected] = useState<number | null>(null)

  const incidents = useQuery({
    queryKey: ['incidents'],
    queryFn: api.incidents,
    refetchInterval: REFETCH,
  })
  const actions = useQuery({ queryKey: ['actions'], queryFn: api.actions, refetchInterval: REFETCH })
  const assets = useQuery({ queryKey: ['assets'], queryFn: api.assets, refetchInterval: 15000 })
  const policy = useQuery({ queryKey: ['policy'], queryFn: api.policy, staleTime: 60000 })
  const events = useQuery({
    queryKey: ['events'],
    queryFn: () => api.events(60),
    refetchInterval: REFETCH,
  })

  const inc = incidents.data ?? []
  const act = actions.data ?? []
  const ast = assets.data ?? []
  const evt = events.data?.events ?? []

  // Default to the most severe open incident so the view is useful on arrival.
  useEffect(() => {
    if (selected === null && inc.length) {
      const open = inc.filter((i) => i.status === 'open')
      const pick = (open.length ? open : inc).reduce((a, b) =>
        b.severity > a.severity ? b : a,
      )
      setSelected(pick.id)
    }
  }, [inc, selected])

  const anyError = incidents.error ?? actions.error ?? assets.error ?? policy.error

  return (
    <div className="app">
      <header className="topbar">
        <h1>PowerShield OT</h1>
        <span className="sub">Security operations console</span>
        <span className="spacer" />
        <span className="sub">
          {policy.data ? `safety policy ${policy.data.policy_version}` : 'connecting…'}
        </span>
        <button className="btn" onClick={toggle} aria-label="Toggle colour theme">
          {theme === 'dark' ? 'Light' : 'Dark'} mode
        </button>
      </header>

      <p className="principle">
        PowerShield observes and protects. It never operates the electrical process:
        detection reads process state, response acts only on the cyber and identity
        plane, and protection remains an independent loop this platform cannot command.
      </p>

      {anyError ? <ErrorNote error={anyError} /> : null}

      <Tiles incidents={inc} actions={act} assets={ast} />

      <div className="grid cols">
        <div className="grid">
          <Incidents incidents={inc} selected={selected} onSelect={setSelected} />
          {selected !== null ? <Detail id={selected} /> : null}
          <Actions actions={act} />
        </div>
        <div className="grid">
          <ProcessState events={evt} assets={ast} />
          {policy.data ? <SafetyPolicy policy={policy.data} /> : null}
          <Card title="Not built yet">
            <ul style={{ fontSize: 12.5, color: 'var(--text-secondary)', lineHeight: 1.7, paddingLeft: 18, margin: 0 }}>
              <li>Single-line diagram of the substation</li>
              <li>Network &amp; zone topology view</li>
              <li>Identity, PKI and JIT access views</li>
              <li>Baseline and ML analytics</li>
              <li>Attack lab console</li>
            </ul>
            <p className="note">
              Listed rather than stubbed. A panel that looks live but is not would be
              worse than no panel.
            </p>
          </Card>
        </div>
      </div>
    </div>
  )
}
