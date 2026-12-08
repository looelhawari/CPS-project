/** Small shared presentational pieces.
 *
 * Accessibility rule applied throughout: a status colour never carries meaning
 * on its own. Every pill renders an icon glyph and a word, so the UI is readable
 * in greyscale, under colour-vision deficiency, and in forced-colors mode.
 */
import type { ReactNode } from 'react'
import { severityStatus, severityWord } from '../api'

type StatusRole = 'good' | 'warning' | 'serious' | 'critical' | 'neutral'

const ICON: Record<StatusRole, string> = {
  good: '●',
  warning: '▲',
  serious: '◆',
  critical: '■',
  neutral: '○',
}

export function Pill({ status, children }: { status: StatusRole; children: ReactNode }) {
  return (
    <span className="pill" data-status={status}>
      <span className="ico" aria-hidden="true">
        {ICON[status]}
      </span>
      {children}
    </span>
  )
}

export function SeverityPill({ value }: { value: number }) {
  const role = severityStatus(value)
  return (
    <Pill status={role}>
      {severityWord(value)} {value}
    </Pill>
  )
}

export function StatTile({
  label,
  value,
  caption,
  status,
}: {
  label: string
  value: ReactNode
  caption?: string
  status?: StatusRole
}) {
  return (
    <div className="card tile">
      <div className="label">{label}</div>
      <div className="value">{value}</div>
      {/* A status pill is only rendered when there is a word to go with it.
          Colour must never be the sole carrier of meaning, so a pill with an
          empty label is not an option — it falls back to plain text. */}
      {status && caption ? (
        <div className="caption">
          <Pill status={status}>{caption}</Pill>
        </div>
      ) : caption ? (
        <div className="caption">{caption}</div>
      ) : null}
    </div>
  )
}

export function Card({
  title,
  children,
  note,
}: {
  title: string
  children: ReactNode
  note?: ReactNode
}) {
  return (
    <section className="card">
      <h2>{title}</h2>
      {children}
      {note ? <p className="note">{note}</p> : null}
    </section>
  )
}

export function Empty({ children }: { children: ReactNode }) {
  return <p className="empty">{children}</p>
}

export function ErrorNote({ error }: { error: unknown }) {
  const msg = error instanceof Error ? error.message : String(error)
  return (
    <p className="err" role="alert">
      Could not load this panel: {msg}. The platform API is expected at{' '}
      <code>127.0.0.1:9000</code>.
    </p>
  )
}

/** Verdict -> status role. Deny is critical because a denial means something
 *  tried to reach the process; it is good news about the guard and bad news
 *  about the request. */
export function VerdictPill({ verdict }: { verdict: string }) {
  if (verdict === 'deny') return <Pill status="critical">Denied</Pill>
  if (verdict === 'require_approval') return <Pill status="warning">Needs approval</Pill>
  return <Pill status="good">Allowed</Pill>
}

export function ActionStatusPill({ status }: { status: string }) {
  switch (status) {
    case 'executed':
      return <Pill status="good">Executed</Pill>
    case 'denied':
      return <Pill status="critical">Denied</Pill>
    case 'awaiting_approval':
      return <Pill status="warning">Awaiting approval</Pill>
    case 'failed':
      return <Pill status="serious">Failed</Pill>
    default:
      return <Pill status="neutral">{status}</Pill>
  }
}
