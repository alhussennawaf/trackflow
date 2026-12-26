import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import { byId, type RefData } from '../lib/api';
import {
  approvalRate, approved, avgResponse, fmtDays, periodShort, uniqueDocs, BUCKETS, countBuckets, inRange, isReplied, nextPeriod, periodLabel, periodOf, previousPeriod,
  returned, riyadhDay, todayDay, type Bucket, type Grain,
} from '../lib/control';
import { fmtDate, OPEN_STATUSES, STATUS } from '../lib/labels';
import { daysBetween } from '../lib/period';
import type { Doc } from '../lib/types';
import { docTypeName } from '../lib/workflow';
import { Kpi, PeriodBars, StatusBars } from './ControlHistory';
import { Pill } from './ui';

const GRAINS: [Grain, string][] = [['day', 'Daily'], ['week', 'Weekly'], ['month', 'Monthly'], ['year', 'Annual']];

// A daily, weekly, monthly or annual document control report, compared with the period before. Prints as a PDF.
export function ControlReport({ docs, ref, projectId, companyId }: { docs: Doc[]; ref: RefData; projectId: string; companyId: string }) {
  const [grain, setGrain] = useState<Grain>('week');
  const [day, setDay] = useState(todayDay());
  const p = periodOf(grain, day);
  const prev = previousPeriod(grain, p);
  const today = todayDay();

  const r = useMemo(() => {
    const sub = (x: { from: string; to: string }) => docs.filter((d) => inRange(riyadhDay(d.submitted_at), x));
    const now = sub(p), before = sub(prev);
    const open = docs.filter((d) => OPEN_STATUSES.includes(d.status)).sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''));
    // the last 8 periods, ending with this one
    const last: { from: string; to: string }[] = [p];
    while (last.length < 8) last.unshift(previousPeriod(grain, last[0]));
    const trend = last.map((x) => { const l = sub(x); return { label: periodLabel(grain, x), short: periodShort(grain, x), a: l.length, b: l.filter(isReplied).length }; });
    return { now, before, c: countBuckets(now), cb: countBuckets(before), open, trend };
  }, [docs, grain, p.from, p.to, prev.from, prev.to]);

  const project = byId(ref.projects, projectId);
  const company = byId(ref.companies, companyId);
  const title = `${GRAINS.find((g) => g[0] === grain)![1]} document control report`;
  const rate = approvalRate(r.c), rateB = approvalRate(r.cb);

  return (
    <div className="control">
      <div className="filters no-print">
        <select aria-label="Report type" value={grain} onChange={(e) => setGrain(e.target.value as Grain)}>
          {GRAINS.map(([g, l]) => <option key={g} value={g}>{l}</option>)}
        </select>
        <label className="inline-field">Any date in the period <input type="date" value={day} onChange={(e) => e.target.value && setDay(e.target.value)} /></label>
        <button className="btn" onClick={() => setDay(prev.from)}>Previous</button>
        <button className="btn" onClick={() => setDay(nextPeriod(grain, p).from)} disabled={p.to >= today}>Next</button>
        <button className="btn" onClick={() => setDay(today)}>Today</button>
        <button className="btn primary" onClick={() => window.print()}>Print / PDF</button>
      </div>

      <section className="card report-head">
        <h2>{title}</h2>
        <p>{project ? `${project.code} · ${project.name}` : 'All projects'}{company ? `, ${company.name}` : ''}</p>
        <p><strong>{periodLabel(grain, p)}</strong>{p.to >= today ? ' (in progress)' : ''}</p>
        <p className="small">Based on the date submitted, compared with {periodLabel(grain, prev)}. Report date {fmtDate(today)}.</p>
      </section>

      <div className="kpis">
        <Kpi label="Submitted" value={r.now.length} note={`previous ${r.before.length}`} />
        <Kpi label="Unique documents" value={uniqueDocs(r.now)} note={`previous ${uniqueDocs(r.before)}`} />
        <Kpi label="Replied, of these" value={r.now.filter(isReplied).length} note={`previous ${r.before.filter(isReplied).length}`} />
        <Kpi label="Approved A, AB, B" value={approved(r.c)} note={`previous ${approved(r.cb)}`} />
        <Kpi label="Resubmit or rejected" value={returned(r.c)} note={`previous ${returned(r.cb)}`} />
        <Kpi label="Approval rate" value={rate === null ? '—' : `${rate}%`} note={`previous ${rateB === null ? '—' : `${rateB}%`}`} />
        <Kpi label="Avg. response" value={fmtDays(avgResponse(r.now))} note={`previous ${fmtDays(avgResponse(r.before))}`} />
        <Kpi label="Awaiting reply today" value={r.open.length} />
      </div>

      <section className="card">
        <h2 className="card-title">Last 8 periods</h2>
        <PeriodBars rows={r.trend} />
      </section>

      {r.now.length > 0 && (
        <>
          <section className="card"><h2 className="card-title">Status in this period</h2><StatusBars counts={r.c} /></section>
          <section className="card">
            <h2 className="card-title">By discipline</h2>
            <Breakdown docs={r.now} keyOf={(d) => d.trade_code ?? '—'} nameOf={(k) => ref.trades.find((t) => t.code === k)?.name ?? ''} head="Discipline" />
          </section>
        </>
      )}

      {r.now.length > 0 && (
        <section className="card">
          <h2 className="card-title">By document type</h2>
          <Breakdown docs={r.now} keyOf={(d) => d.doc_type} nameOf={(k) => docTypeName(ref, k)} head="Type" />
        </section>
      )}

      <section className="card">
        <h2 className="card-title">Awaiting reply today, oldest first ({r.open.length})</h2>
        <DocList docs={r.open} ref={ref} waiting />
      </section>

      <section className="card">
        <h2 className="card-title">Submitted in this period ({r.now.length})</h2>
        <DocList docs={[...r.now].sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''))} ref={ref} />
      </section>
    </div>
  );
}

const SHOWN: Bucket[] = ['A', 'AB', 'B', 'E', 'C', 'D', 'done', 'pending'];

function Breakdown({ docs, keyOf, nameOf, head }: { docs: Doc[]; keyOf: (d: Doc) => string; nameOf: (k: string) => string; head: string }) {
  const groups = new Map<string, Doc[]>();
  for (const d of docs) groups.set(keyOf(d), [...(groups.get(keyOf(d)) ?? []), d]);
  const rows = [...groups.entries()].sort((a, b) => b[1].length - a[1].length);
  const cols = SHOWN.filter((k) => docs.some((d) => countBuckets([d])[k]));
  return (
    <div className="table-wrap">
      <table className="table register">
        <thead><tr><th>{head}</th><th>Total</th>{cols.map((k) => <th key={k} title={BUCKETS.find((b) => b.key === k)!.label}>{k === 'done' ? 'Replied' : k === 'pending' ? 'Pending' : k}</th>)}</tr></thead>
        <tbody>
          {rows.map(([k, list]) => {
            const c = countBuckets(list);
            return <tr key={k}><td><span className="mono">{k}</span> {nameOf(k)}</td><td>{list.length}</td>{cols.map((b) => <td key={b}>{c[b] || ''}</td>)}</tr>;
          })}
        </tbody>
      </table>
    </div>
  );
}

function DocList({ docs, ref, waiting = false }: { docs: Doc[]; ref: RefData; waiting?: boolean }) {
  if (!docs.length) return <p className="muted">None.</p>;
  const now = new Date().toISOString();
  return (
    <div className="table-wrap">
      <table className="table register">
        <thead>
          <tr><th>#</th><th>Reference</th><th>Title</th><th>Company</th><th>Submitted</th>{waiting ? <><th>Engineer</th><th>Due</th><th>Days waiting</th></> : <><th>Replied</th><th>Status</th></>}</tr>
        </thead>
        <tbody>
          {docs.map((d, i) => {
            const eng = d.reviewer_id ? ref.profiles.find((x) => x.id === d.reviewer_id) : undefined;
            const late = !!d.due_date && d.due_date < todayDay();
            return (
              <tr key={d.id}>
                <td className="muted">{i + 1}</td>
                <td className="mono"><Link to={`/documents/${d.id}`}>{d.ref}</Link></td>
                <td className="title-cell">{d.title}</td>
                <td>{byId(ref.companies, d.company_id)?.code}</td>
                <td>{fmtDate(d.submitted_at)}</td>
                {waiting ? (
                  <>
                    <td>{eng ? eng.full_name || eng.email : <span className="muted">Not assigned</span>}</td>
                    <td className={late ? 'overdue' : ''}>{fmtDate(d.due_date)}{late && ' · overdue'}</td>
                    <td>{daysBetween(d.submitted_at, now) ?? '—'}</td>
                  </>
                ) : (
                  <>
                    <td>{fmtDate(d.replied_at ?? d.responded_at)}</td>
                    <td><Pill tone={STATUS[d.status].tone}>{STATUS[d.status].label}</Pill></td>
                  </>
                )}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
