import { useMemo, useState } from 'react';
import type { RefData } from '../lib/api';
import {
  addDays, approvalRate, approved, avgResponse, fmtDays, uniqueDocs, BUCKETS, countBuckets, inRange, isReplied, periodLabel, periodOf, periodsBetween, periodShort,
  returned, riyadhDay, todayDay, type Grain,
} from '../lib/control';
import type { Doc } from '../lib/types';
import { useToast } from './ui';
import { errorText } from '../lib/supabase';

const QUICK = [
  ['all', 'All time'], ['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'], ['lastmonth', 'Last month'],
  ['3m', 'Last 3 months'], ['6m', 'Last 6 months'], ['year', 'This year'], ['lastyear', 'Last year'],
] as const;

function quickRange(k: string, first: string): { from: string; to: string } {
  const t = todayDay();
  const back = (g: Grain, n: number) => { let p = periodOf(g, t); for (let i = 0; i < n; i++) p = periodOf(g, addDays(p.from, -1)); return p; };
  switch (k) {
    case 'week': return periodOf('week', t);
    case 'lastweek': return back('week', 1);
    case 'month': return periodOf('month', t);
    case 'lastmonth': return back('month', 1);
    case '3m': return { from: back('month', 2).from, to: t };
    case '6m': return { from: back('month', 5).from, to: t };
    case 'year': return periodOf('year', t);
    case 'lastyear': return back('year', 1);
    default: return { from: first || t, to: t };
  }
}

// How many documents were submitted, and how many of those were answered, per day, week or month.
// Counts use the date submitted and include every revision.
export function ControlHistory({ docs }: { docs: Doc[]; ref: RefData }) {
  const toast = useToast();
  const [grain, setGrain] = useState<Exclude<Grain, 'year'>>('month');
  const [quick, setQuick] = useState('6m');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const first = useMemo(() => docs.reduce((m, d) => { const s = riyadhDay(d.submitted_at); return s && (!m || s < m) ? s : m; }, ''), [docs]);
  const q = quickRange(quick, first);
  const range = { from: from || q.from, to: to || q.to };

  const inside = useMemo(() => docs.filter((d) => inRange(riyadhDay(d.submitted_at), range)), [docs, range.from, range.to]);
  const rows = useMemo(() => periodsBetween(grain, range.from, range.to).map((p) => {
    const list = inside.filter((d) => inRange(riyadhDay(d.submitted_at), p));
    const c = countBuckets(list);
    return { p, submitted: list.length, replied: list.filter(isReplied).length, approved: approved(c), returned: returned(c), pending: c.pending };
  }), [inside, grain, range.from, range.to]);
  const c = countBuckets(inside);
  const replied = inside.filter(isReplied).length;
  const rate = approvalRate(c);

  const saveExcel = async () => {
    try {
      const { downloadXlsx } = await import('../lib/xlsx');
      downloadXlsx(`flowTracker history ${range.from} to ${range.to}`, 'History',
        ['Period', 'From', 'To', 'Submitted', 'Replied (of these)', 'Approved A, AB, B', 'Resubmit or rejected C, D', 'Still pending'],
        rows.map((r) => [periodLabel(grain, r.p), r.p.from, r.p.to, r.submitted, r.replied, r.approved, r.returned, r.pending]));
    } catch (e) { toast(errorText(e), 'bad'); }
  };

  return (
    <div className="control">
      <div className="filters no-print">
        <div className="segmented" role="group" aria-label="View">
          {(['month', 'week', 'day'] as const).map((g) => (
            <button key={g} className={grain === g ? 'on' : ''} onClick={() => setGrain(g)}>{{ month: 'Monthly', week: 'Weekly', day: 'Daily' }[g]}</button>
          ))}
        </div>
        <select aria-label="Quick period" value={quick} onChange={(e) => { setQuick(e.target.value); setFrom(''); setTo(''); }}>
          {QUICK.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        <label className="inline-field">From <input type="date" value={from || q.from} onChange={(e) => setFrom(e.target.value)} /></label>
        <label className="inline-field">To <input type="date" value={to || q.to} onChange={(e) => setTo(e.target.value)} /></label>
        <button className="btn" disabled={!rows.length} onClick={saveExcel}>Save as Excel</button>
        <button className="btn" onClick={() => window.print()}>Print / PDF</button>
      </div>
      <p className="muted small">Counts use the date submitted and include every revision. From and To override the quick period.</p>

      <div className="kpis">
        <Kpi label="Submitted" value={inside.length} note="including revisions" />
        <Kpi label="Unique documents" value={uniqueDocs(inside)} note="different numbers" />
        <Kpi label="Replied, of these" value={replied} />
        <Kpi label="Approved A, AB, B" value={approved(c)} />
        <Kpi label="Resubmit or rejected" value={returned(c)} />
        <Kpi label="Approval rate" value={rate === null ? '—' : `${rate}%`} note="A, AB, B of A to D" />
        <Kpi label="Avg. response" value={fmtDays(avgResponse(inside))} note="submitted to replied" />
      </div>

      <div className="chart-grid">
        <section className="card chart-card">
          <h2>Status in this range</h2>
          <StatusBars counts={c} />
        </section>
        <section className="card chart-card">
          <h2>Submitted and replied per {grain === 'day' ? 'day' : grain}</h2>
          <PeriodBars rows={rows.map((r) => ({ label: periodLabel(grain, r.p), short: periodShort(grain, r.p), a: r.submitted, b: r.replied }))} />
        </section>
      </div>

      <section className="card">
        <h2 className="card-title">Totals by period</h2>
        <div className="table-wrap">
          <table className="table register">
            <thead><tr><th>Period</th><th>Submitted</th><th>Replied (of these)</th><th>Approved A, AB, B</th><th>Resubmit or rejected</th><th>Still pending</th></tr></thead>
            <tbody>
              {[...rows].reverse().map((r) => (
                <tr key={r.p.from}><td>{periodLabel(grain, r.p)}</td><td>{r.submitted}</td><td>{r.replied}</td><td>{r.approved}</td><td>{r.returned}</td><td>{r.pending}</td></tr>
              ))}
              <tr className="total"><td>Total</td><td>{inside.length}</td><td>{replied}</td><td>{approved(c)}</td><td>{returned(c)}</td><td>{c.pending}</td></tr>
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}

export function Kpi({ label, value, note }: { label: string; value: number | string; note?: string }) {
  return (
    <div className="kpi card">
      <span className="kpi-value">{value}</span>
      <span className="kpi-label">{label}</span>
      {note && <span className="kpi-note">{note}</span>}
    </div>
  );
}

// One bar per review code, with its count; codes with nothing are left out.
export function StatusBars({ counts }: { counts: Record<string, number> }) {
  const shown = BUCKETS.filter((b) => counts[b.key]);
  const max = Math.max(1, ...shown.map((b) => counts[b.key]));
  if (!shown.length) return <p className="muted">Nothing in this range.</p>;
  return (
    <ul className="bar-list">
      {shown.map((b) => (
        <li key={b.key}>
          <div className="bar-row">
            <span className="bar-label"><i className="key" style={{ background: b.color }} /> {b.label}</span>
            <span className="bar-track"><span className="bar-fill" style={{ width: `${(counts[b.key] / max) * 100}%`, background: b.color }} /></span>
            <span className="bar-value">{counts[b.key]}</span>
          </div>
        </li>
      ))}
    </ul>
  );
}

// Two bars per period (submitted, replied), newest on the right. Shows at most the last 24 periods.
export function PeriodBars({ rows: all }: { rows: { label: string; short: string; a: number; b: number }[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const rows = all.slice(-24);
  if (!rows.length) return <p className="muted">Nothing in this range.</p>;
  const top = Math.ceil(Math.max(4, ...rows.flatMap((r) => [r.a, r.b])) / 4) * 4;
  const W = 640, H = 210, left = 30, bottom = 34, plotH = H - bottom - 8, slot = (W - left) / rows.length, bw = Math.max(3, Math.min(16, slot / 3));
  const y = (v: number) => 8 + plotH - (v / top) * plotH;
  const bar = (x: number, v: number) => {
    if (!v) return '';
    const h = (v / top) * plotH, r = Math.min(4, h, bw / 2), y0 = 8 + plotH;
    return `M${x},${y0} V${y0 - h + r} Q${x},${y0 - h} ${x + r},${y0 - h} H${x + bw - r} Q${x + bw},${y0 - h} ${x + bw},${y0 - h + r} V${y0} Z`;
  };
  const every = Math.ceil(rows.length / 8);
  return (
    <div className="week-chart">
      <div className="legend"><span><i className="key opened" /> Submitted</span><span><i className="key closed" /> Replied (of these)</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Submitted and replied per period">
        {[0, 0.25, 0.5, 0.75, 1].map((t) => (
          <g key={t}>
            <line className="grid" x1={left} x2={W} y1={y(top * t)} y2={y(top * t)} />
            <text className="axis" x={left - 6} y={y(top * t) + 4} textAnchor="end">{top * t}</text>
          </g>
        ))}
        {rows.map((r, i) => {
          const x = left + i * slot + slot / 2;
          return (
            <g key={i} onMouseEnter={() => setHover(i)} onMouseLeave={() => setHover(null)}>
              <rect className={`hit${hover === i ? ' on' : ''}`} x={left + i * slot + 1} y={4} width={slot - 2} height={plotH + 6} />
              <path className="opened" d={bar(x - bw - 1, r.a)} />
              <path className="closed" d={bar(x + 1, r.b)} />
              {i % every === 0 && <text className="axis" x={x} y={H - 18} textAnchor="middle">{r.short}</text>}
            </g>
          );
        })}
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${((left + hover * slot + slot / 2) / W) * 100}%` }}>
          <strong>{rows[hover].label}</strong>
          <span><i className="key opened" /> Submitted {rows[hover].a}</span>
          <span><i className="key closed" /> Replied {rows[hover].b}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>Submitted and replied per period</caption>
        <thead><tr><th>Period</th><th>Submitted</th><th>Replied</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.label}><td>{r.label}</td><td>{r.a}</td><td>{r.b}</td></tr>)}</tbody>
      </table>
    </div>
  );
}
