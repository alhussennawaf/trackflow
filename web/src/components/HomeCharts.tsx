import { useState, type ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { byId } from '../lib/api';
import { DONE_STATUSES, fmtDate } from '../lib/labels';
import type { Doc } from '../lib/types';
import { Pill } from './ui';

// ------------------------------------------------------------------ horizontal bars (one series)

export type BarRow = { key: string; label: ReactNode; value: number; to?: string };

// Bars sized against the largest value; the count sits at the end of each bar.
export function BarList({ rows, empty }: { rows: BarRow[]; empty: string }) {
  const max = Math.max(1, ...rows.map((r) => r.value));
  if (!rows.length) return <p className="muted">{empty}</p>;
  return (
    <ul className="bar-list">
      {rows.map((r) => {
        const inner = (
          <>
            <span className="bar-label">{r.label}</span>
            <span className="bar-track"><span className="bar-fill" style={{ width: `${(r.value / max) * 100}%` }} /></span>
            <span className="bar-value">{r.value}</span>
          </>
        );
        return <li key={r.key}>{r.to ? <Link to={r.to} className="bar-row">{inner}</Link> : <div className="bar-row">{inner}</div>}</li>;
      })}
    </ul>
  );
}

// ------------------------------------------------------------------ opened vs closed per week

const DAY = 86_400_000;
const weekStart = (d: Date) => { const x = new Date(d); x.setHours(0, 0, 0, 0); x.setDate(x.getDate() - x.getDay()); return x; }; // weeks start on Sunday

// Items submitted vs items finished (approved, replied, paid, closed or rejected) in each of the last 8 weeks.
export function WeeklyChart({ docs }: { docs: Doc[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const first = weekStart(new Date(Date.now() - 7 * 7 * DAY));
  const weeks = Array.from({ length: 8 }, (_, i) => {
    const from = new Date(first.getTime() + i * 7 * DAY);
    const to = new Date(from.getTime() + 7 * DAY);
    const inWeek = (s: string | null) => !!s && new Date(s) >= from && new Date(s) < to;
    return {
      from,
      opened: docs.filter((d) => inWeek(d.submitted_at)).length,
      closed: docs.filter((d) => DONE_STATUSES.includes(d.status) && inWeek(d.updated_at)).length,
    };
  });
  const max = Math.max(4, ...weeks.flatMap((w) => [w.opened, w.closed]));
  const top = Math.ceil(max / 4) * 4;
  const W = 640, H = 200, left = 28, bottom = 24, plotH = H - bottom - 8, slot = (W - left) / weeks.length, bw = Math.min(18, slot / 3);
  const y = (v: number) => 8 + plotH - (v / top) * plotH;
  // a bar rounded at its data end only, standing on the baseline
  const bar = (x: number, v: number) => {
    if (!v) return '';
    const h = (v / top) * plotH, r = Math.min(4, h, bw / 2), y0 = 8 + plotH;
    return `M${x},${y0} V${y0 - h + r} Q${x},${y0 - h} ${x + r},${y0 - h} H${x + bw - r} Q${x + bw},${y0 - h} ${x + bw},${y0 - h + r} V${y0} Z`;
  };
  const label = (d: Date) => d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' });

  return (
    <div className="week-chart">
      <div className="legend">
        <span><i className="key opened" /> Submitted</span>
        <span><i className="key closed" /> Finished</span>
      </div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Items submitted and finished per week, last 8 weeks">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line className="grid" x1={left} x2={W} y1={y(top * t)} y2={y(top * t)} />
            <text className="axis" x={left - 6} y={y(top * t) + 4} textAnchor="end">{top * t}</text>
          </g>
        ))}
        {weeks.map((w, i) => {
          const x = left + i * slot + slot / 2;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect className={`hit${hover === i ? ' on' : ''}`} x={left + i * slot + 2} y={4} width={slot - 4} height={plotH + 6} />
              <path className="opened" d={bar(x - bw - 1, w.opened)} />
              <path className="closed" d={bar(x + 1, w.closed)} />
              <text className="axis" x={x} y={H - 6} textAnchor="middle">{label(w.from)}</text>
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${((left + hover * slot + slot / 2) / W) * 100}%` }}>
          <strong>Week of {label(weeks[hover].from)}</strong>
          <span><i className="key opened" /> Submitted {weeks[hover].opened}</span>
          <span><i className="key closed" /> Finished {weeks[hover].closed}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>Items submitted and finished per week</caption>
        <thead><tr><th>Week of</th><th>Submitted</th><th>Finished</th></tr></thead>
        <tbody>{weeks.map((w) => <tr key={w.from.toISOString()}><td>{label(w.from)}</td><td>{w.opened}</td><td>{w.closed}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

// ------------------------------------------------------------------ progress reports due

export const PROGRESS_TYPES = [
  { code: 'DPR', name: 'Daily' },
  { code: 'WPR', name: 'Weekly' },
  { code: 'MPR', name: 'Monthly' },
  { code: 'QPR', name: 'Quarterly' },
  { code: 'YPR', name: 'Yearly' },
] as const;

// The last day a report of this kind should have been submitted by.
function dueSince(code: string, now: Date): Date {
  const d = new Date(now); d.setHours(0, 0, 0, 0);
  if (code === 'DPR') { // the previous working day (Friday and Saturday off)
    do d.setDate(d.getDate() - 1); while (d.getDay() === 5 || d.getDay() === 6);
    return d;
  }
  if (code === 'WPR') return new Date(d.getTime() - 7 * DAY);
  if (code === 'MPR') return new Date(d.getFullYear(), d.getMonth() - 1, d.getDate());
  if (code === 'QPR') return new Date(d.getFullYear(), d.getMonth() - 3, d.getDate());
  return new Date(d.getFullYear() - 1, d.getMonth(), d.getDate());
}

type Latest = { project_id: string; company_id: string; doc_type: string; submitted_at: string };
type RefLite = { projects: { id: string; code: string; name: string }[]; companies: { id: string; code: string; name: string; kind: string }[] };

// One row per company working on a project: when each kind of progress report was last submitted.
export function ReportsDue({ latest, pairs, ref }: { latest: Latest[]; pairs: { project_id: string; company_id: string }[]; ref: RefLite }) {
  const now = new Date();
  if (!pairs.length) return <p className="muted">No contractors are working on these projects yet.</p>;
  const last = (p: { project_id: string; company_id: string }, code: string) =>
    latest.find((r) => r.project_id === p.project_id && r.company_id === p.company_id && r.doc_type === code)?.submitted_at;
  return (
    <div className="table-wrap">
      <table className="table reports-due">
        <thead>
          <tr><th>Project</th><th>Company</th>{PROGRESS_TYPES.map((t) => <th key={t.code}>{t.name}</th>)}</tr>
        </thead>
        <tbody>
          {pairs.map((p) => (
            <tr key={`${p.project_id}-${p.company_id}`}>
              <td>{byId(ref.projects, p.project_id)?.code}</td>
              <td>{byId(ref.companies, p.company_id)?.code} · {byId(ref.companies, p.company_id)?.name}</td>
              {PROGRESS_TYPES.map((t) => {
                const at = last(p, t.code);
                const late = !at || new Date(at) < dueSince(t.code, now);
                const to = `/reports?type=${t.code}&project=${p.project_id}&status=current`;
                return (
                  <td key={t.code}>
                    <Link to={to} className="due-cell" title={at ? `Last submitted ${fmtDate(at)}` : 'None submitted yet'}>
                      {!at ? <Pill tone="neutral">None yet</Pill>
                        : late ? <Pill tone="bad">Late · {fmtDate(at)}</Pill>
                        : <Pill tone="good">✓ {fmtDate(at)}</Pill>}
                    </Link>
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
