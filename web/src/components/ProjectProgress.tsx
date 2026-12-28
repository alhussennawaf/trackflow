import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { todayDay } from '../lib/control';
import { fmtDate } from '../lib/labels';
import { errorText, must, supabase } from '../lib/supabase';
import type { ProgressRow } from '../lib/types';
import { Field, Modal, useToast } from './ui';

const pct = (n: number) => `${Math.round(n * 100) / 100}%`;

// Planned vs actual progress (%): the latest figures, a two-line chart over time, and the list of updates.
// Managers add an update (date, planned %, actual %, note) whenever they review the programme.
export function ProjectProgress({ projectId, rows, canEdit }: { projectId: string; rows: ProgressRow[]; canEdit: boolean }) {
  const [edit, setEdit] = useState<ProgressRow | 'new' | null>(null);
  const last = rows.at(-1);
  const prev = rows.at(-2);
  const variance = last ? last.actual_pct - last.planned_pct : null;
  return (
    <section className="card">
      <div className="row between">
        <h2 className="card-title">Planned vs actual progress</h2>
        {canEdit && <button className="btn" onClick={() => setEdit('new')}>Add update</button>}
      </div>
      {!last ? (
        <p className="muted">No progress updates yet.{canEdit ? ' Add the planned and actual % from the latest programme update.' : ''}</p>
      ) : (
        <>
          <div className="kpis">
            <div className="kpi card"><span className="kpi-value">{pct(last.planned_pct)}</span><span className="kpi-label">Planned</span><span className="kpi-note">as of {fmtDate(last.as_of)}</span></div>
            <div className="kpi card"><span className="kpi-value">{pct(last.actual_pct)}</span><span className="kpi-label">Actual</span>{prev && <span className="kpi-note">previous {pct(prev.actual_pct)}</span>}</div>
            <div className={`kpi card ${variance! < 0 ? 'kpi-bad' : 'kpi-good'}`}>
              <span className="kpi-value">{variance! > 0 ? '+' : ''}{pct(variance!)}</span>
              <span className="kpi-label">{variance! < 0 ? 'Behind plan' : variance! > 0 ? 'Ahead of plan' : 'On plan'}</span>
            </div>
          </div>
          {rows.length > 1 && <ProgressLines rows={rows} />}
          <div className="table-wrap">
            <table className="table register">
              <thead><tr><th>As of</th><th>Planned</th><th>Actual</th><th>Variance</th><th>Note</th></tr></thead>
              <tbody>
                {[...rows].reverse().map((r) => {
                  const v = r.actual_pct - r.planned_pct;
                  return (
                    <tr key={r.id}>
                      <td>{canEdit ? <button className="link" onClick={() => setEdit(r)}>{fmtDate(r.as_of)}</button> : fmtDate(r.as_of)}</td>
                      <td>{pct(r.planned_pct)}</td><td>{pct(r.actual_pct)}</td>
                      <td className={v < 0 ? 'overdue' : ''}>{v > 0 ? '+' : ''}{pct(v)}</td>
                      <td className="title-cell">{r.note || '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </>
      )}
      {edit && <ProgressForm projectId={projectId} row={edit === 'new' ? undefined : edit} last={last} onClose={() => setEdit(null)} />}
    </section>
  );
}

// Two lines (planned, actual) on a 0–100% scale, dates spaced by time.
function ProgressLines({ rows }: { rows: ProgressRow[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const W = 640, H = 220, left = 36, right = 12, top = 10, bottom = 28, plotW = W - left - right, plotH = H - top - bottom;
  const ts = rows.map((r) => new Date(r.as_of + 'T00:00:00Z').getTime());
  const t0 = ts[0], t1 = Math.max(ts.at(-1)!, t0 + 86_400_000);
  const x = (i: number) => left + ((ts[i] - t0) / (t1 - t0)) * plotW;
  const y = (v: number) => top + plotH - (v / 100) * plotH;
  const line = (k: 'planned_pct' | 'actual_pct') => rows.map((r, i) => `${i ? 'L' : 'M'}${x(i)},${y(r[k])}`).join(' ');
  const every = Math.ceil(rows.length / 6);
  const label = (d: string) => new Date(d + 'T00:00:00Z').toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const near = (px: number) => ts.reduce((b, _, i) => (Math.abs(x(i) - px) < Math.abs(x(b) - px) ? i : b), 0);
  return (
    <div className="week-chart">
      <div className="legend"><span><i className="key progress-planned" /> Planned</span><span><i className="key progress-actual" /> Actual</span></div>
      <svg viewBox={`0 0 ${W} ${H}`} role="img" aria-label="Planned and actual progress over time"
        onMouseMove={(e) => { const b = (e.currentTarget as SVGSVGElement).getBoundingClientRect(); setHover(near(((e.clientX - b.left) / b.width) * W)); }}
        onMouseLeave={() => setHover(null)}>
        {[0, 25, 50, 75, 100].map((v) => (
          <g key={v}><line className="grid" x1={left} x2={W - right} y1={y(v)} y2={y(v)} /><text className="axis" x={left - 6} y={y(v) + 4} textAnchor="end">{v}%</text></g>
        ))}
        {rows.map((r, i) => i % every === 0 && <text key={r.id} className="axis" x={x(i)} y={H - 8} textAnchor="middle">{label(r.as_of)}</text>)}
        <path className="progress-line planned" d={line('planned_pct')} />
        <path className="progress-line actual" d={line('actual_pct')} />
        {hover !== null && <line className="progress-cross" x1={x(hover)} x2={x(hover)} y1={top} y2={top + plotH} />}
        {rows.map((r, i) => (
          <g key={r.id}>
            <circle className="progress-dot planned" cx={x(i)} cy={y(r.planned_pct)} r={hover === i ? 5 : 4} />
            <circle className="progress-dot actual" cx={x(i)} cy={y(r.actual_pct)} r={hover === i ? 5 : 4} />
          </g>
        ))}
      </svg>
      {hover !== null && (
        <div className="chart-tip" style={{ left: `${(x(hover) / W) * 100}%` }}>
          <strong>{fmtDate(rows[hover].as_of)}</strong>
          <span><i className="key progress-planned" /> Planned {pct(rows[hover].planned_pct)}</span>
          <span><i className="key progress-actual" /> Actual {pct(rows[hover].actual_pct)}</span>
        </div>
      )}
      <table className="sr-only">
        <caption>Planned and actual progress</caption>
        <thead><tr><th>As of</th><th>Planned</th><th>Actual</th></tr></thead>
        <tbody>{rows.map((r) => <tr key={r.id}><td>{r.as_of}</td><td>{r.planned_pct}</td><td>{r.actual_pct}</td></tr>)}</tbody>
      </table>
    </div>
  );
}

function ProgressForm({ projectId, row, last, onClose }: { projectId: string; row?: ProgressRow; last?: ProgressRow; onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    as_of: row?.as_of ?? todayDay(),
    planned_pct: String(row?.planned_pct ?? last?.planned_pct ?? ''),
    actual_pct: String(row?.actual_pct ?? last?.actual_pct ?? ''),
    note: row?.note ?? '',
  });
  const refresh = [['project-plan', projectId]];
  const num = (s: string) => Math.min(100, Math.max(0, Math.round(Number(s) * 100) / 100));
  const save = useAction(async () => {
    const v = { as_of: f.as_of, planned_pct: num(f.planned_pct), actual_pct: num(f.actual_pct), note: f.note.trim() };
    if (row) must(await supabase.from('project_progress').update(v).eq('id', row.id));
    else must(await supabase.from('project_progress').insert({ ...v, project_id: projectId }));
  }, refresh);
  const remove = useAction(async () => must(await supabase.from('project_progress').delete().eq('id', row!.id)), refresh);
  const valid = (s: string) => s.trim() !== '' && Number(s) >= 0 && Number(s) <= 100;
  const ok = f.as_of && valid(f.planned_pct) && valid(f.actual_pct);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutateAsync(undefined).then(() => { toast('Progress saved'); onClose(); },
      (er) => toast(/duplicate|unique/i.test(errorText(er)) ? 'There is already an update for this date. Open it from the list to change it.' : errorText(er), 'bad'));
  };
  return (
    <Modal open title={row ? `Update of ${fmtDate(row.as_of)}` : 'Add progress update'} onClose={onClose} footer={
      <>
        {row && <button className="btn bad" onClick={() => confirm('Delete this progress update?') && remove.mutateAsync(undefined).then(onClose, (er) => toast(errorText(er), 'bad'))}>Delete</button>}
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" form="progress-form" disabled={!ok || save.isPending}>Save</button>
      </>
    }>
      <form id="progress-form" onSubmit={submit}>
        <div className="grid2">
          <Field label="As of"><input id="pg-date" type="date" value={f.as_of} onChange={(e) => setF({ ...f, as_of: e.target.value })} /></Field>
          <span />
          <Field label="Planned (%)" hint="From the baseline programme for this date."><input id="pg-planned" type="number" min={0} max={100} step="0.01" value={f.planned_pct} onChange={(e) => setF({ ...f, planned_pct: e.target.value })} /></Field>
          <Field label="Actual (%)" hint="Work actually done."><input id="pg-actual" type="number" min={0} max={100} step="0.01" value={f.actual_pct} onChange={(e) => setF({ ...f, actual_pct: e.target.value })} /></Field>
        </div>
        <Field label="Note" wide><textarea id="pg-note" rows={3} value={f.note} onChange={(e) => setF({ ...f, note: e.target.value })} placeholder="e.g. Slab B1 poured; delay in rebar delivery" /></Field>
      </form>
    </Modal>
  );
}
