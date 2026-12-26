import { useState, type FormEvent } from 'react';
import { useAction } from '../lib/api';
import { todayDay } from '../lib/control';
import { fmtDate } from '../lib/labels';
import { errorText, must, supabase } from '../lib/supabase';
import type { Milestone } from '../lib/types';
import { Field, Modal, useToast } from './ui';

const DAY = 86_400_000;
const t = (d: string) => new Date(d + 'T00:00:00Z').getTime();

// The project timeline: one row per milestone, planned dates as a light bar, actual dates as a solid bar,
// with today's date marked. Managers add and edit milestones.
export function ProjectTimeline({ projectId, milestones, canEdit, start, end }: {
  projectId: string; milestones: Milestone[]; canEdit: boolean; start: string | null; end: string | null;
}) {
  const [edit, setEdit] = useState<Milestone | 'new' | null>(null);
  const today = todayDay();
  const dates = [
    ...milestones.flatMap((m) => [m.planned_start, m.planned_end, m.actual_start, m.actual_end]),
    start, end,
  ].filter(Boolean) as string[];
  const from = dates.length ? Math.min(...dates.map(t)) : t(today) - 30 * DAY;
  const to = Math.max(dates.length ? Math.max(...dates.map(t)) : t(today) + 60 * DAY, from + 30 * DAY);
  const pos = (d: string) => ((t(d) - from) / (to - from)) * 100;
  const span = (a: string, b: string) => ({ left: `${pos(a)}%`, width: `${Math.max(0.8, pos(b) - pos(a) + 100 / ((to - from) / DAY))}%` });
  // month ticks
  const ticks: { at: number; label: string }[] = [];
  const first = new Date(from);
  for (let d = new Date(Date.UTC(first.getUTCFullYear(), first.getUTCMonth() + 1, 1)); d.getTime() <= to; d = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 1))) {
    ticks.push({ at: ((d.getTime() - from) / (to - from)) * 100, label: d.toLocaleDateString('en-GB', { month: 'short', year: '2-digit', timeZone: 'UTC' }) });
  }
  const every = Math.max(1, Math.ceil(ticks.length / 7));
  const todayIn = t(today) >= from && t(today) <= to;

  return (
    <section className="card">
      <div className="row between">
        <h2 className="card-title">Timeline</h2>
        {canEdit && <button className="btn" onClick={() => setEdit('new')}>Add milestone</button>}
      </div>
      {!milestones.length ? (
        <p className="muted">No milestones yet.{canEdit ? ' Add the main stages (design, excavation, structure, finishes, handover) with their planned dates.' : ''}</p>
      ) : (
        <div className="gantt" role="table" aria-label="Project timeline">
          <div className="gantt-row gantt-head" role="row">
            <span role="columnheader">Milestone</span>
            <div className="gantt-track" role="columnheader">
              {ticks.map((k, i) => i % every === 0 && <span key={k.at} className="gantt-tick" style={{ left: `${k.at}%` }}>{k.label}</span>)}
            </div>
          </div>
          {milestones.map((m) => {
            const late = !m.actual_end && m.planned_end < today && m.progress < 100;
            return (
              <div key={m.id} className="gantt-row" role="row">
                <span role="cell" className="gantt-name">
                  {canEdit ? <button className="link" onClick={() => setEdit(m)}>{m.name}</button> : m.name}
                  <small className={late ? 'overdue' : 'muted'}>{m.progress}%{late ? ' · late' : ''}</small>
                </span>
                <div className="gantt-track" role="cell"
                  title={`${m.name}\nPlanned ${fmtDate(m.planned_start)} – ${fmtDate(m.planned_end)}${m.actual_start ? `\nActual ${fmtDate(m.actual_start)} – ${m.actual_end ? fmtDate(m.actual_end) : 'ongoing'}` : ''}\n${m.progress}% done`}>
                  {ticks.map((k) => <i key={k.at} className="gantt-grid" style={{ left: `${k.at}%` }} />)}
                  <span className="gantt-bar planned" style={span(m.planned_start, m.planned_end)} />
                  {m.actual_start && (
                    <span className={`gantt-bar actual${late ? ' late' : ''}`} style={span(m.actual_start, m.actual_end ?? (today > m.actual_start ? today : m.actual_start))}>
                      <span className="gantt-fill" style={{ width: `${m.progress}%` }} />
                    </span>
                  )}
                  {todayIn && <i className="gantt-today" style={{ left: `${pos(today)}%` }} />}
                </div>
              </div>
            );
          })}
          <div className="legend gantt-legend">
            <span><i className="key gantt-key planned" /> Planned</span>
            <span><i className="key gantt-key actual" /> Actual (darker part = % done)</span>
            {todayIn && <span><i className="key gantt-key today" /> Today</span>}
          </div>
        </div>
      )}
      {edit && <MilestoneForm projectId={projectId} m={edit === 'new' ? undefined : edit} next={milestones.length} onClose={() => setEdit(null)} />}
    </section>
  );
}

function MilestoneForm({ projectId, m, next, onClose }: { projectId: string; m?: Milestone; next: number; onClose: () => void }) {
  const toast = useToast();
  const [f, setF] = useState({
    name: m?.name ?? '', planned_start: m?.planned_start ?? '', planned_end: m?.planned_end ?? '',
    actual_start: m?.actual_start ?? '', actual_end: m?.actual_end ?? '', progress: String(m?.progress ?? 0),
  });
  const refresh = [['project-plan', projectId]];
  const save = useAction(async () => {
    const row = {
      name: f.name.trim(), planned_start: f.planned_start, planned_end: f.planned_end,
      actual_start: f.actual_start || null, actual_end: f.actual_end || null,
      progress: Math.min(100, Math.max(0, Math.round(Number(f.progress) || 0))),
    };
    if (m) must(await supabase.from('project_milestones').update(row).eq('id', m.id));
    else must(await supabase.from('project_milestones').insert({ ...row, project_id: projectId, sort: next }));
  }, refresh);
  const remove = useAction(async () => must(await supabase.from('project_milestones').delete().eq('id', m!.id)), refresh);
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF({ ...f, [k]: e.target.value });
  const ok = f.name.trim() && f.planned_start && f.planned_end && f.planned_end >= f.planned_start && (!f.actual_end || !f.actual_start || f.actual_end >= f.actual_start);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutateAsync(undefined).then(() => { toast('Milestone saved'); onClose(); }, (er) => toast(errorText(er), 'bad'));
  };
  return (
    <Modal open title={m ? m.name : 'Add milestone'} onClose={onClose} footer={
      <>
        {m && <button className="btn bad" onClick={() => confirm(`Delete the milestone "${m.name}"?`) && remove.mutateAsync(undefined).then(onClose, (er) => toast(errorText(er), 'bad'))}>Delete</button>}
        <button className="btn ghost" onClick={onClose}>Cancel</button>
        <button className="btn primary" form="milestone-form" disabled={!ok || save.isPending}>Save</button>
      </>
    }>
      <form id="milestone-form" onSubmit={submit}>
        <Field label="Milestone" wide><input id="ms-name" value={f.name} onChange={set('name')} maxLength={120} placeholder="e.g. Excavation and shoring" /></Field>
        <div className="grid2">
          <Field label="Planned start"><input id="ms-ps" type="date" value={f.planned_start} onChange={set('planned_start')} /></Field>
          <Field label="Planned finish"><input id="ms-pe" type="date" value={f.planned_end} min={f.planned_start} onChange={set('planned_end')} /></Field>
          <Field label="Actual start" hint="Leave empty until work starts."><input id="ms-as" type="date" value={f.actual_start} onChange={set('actual_start')} /></Field>
          <Field label="Actual finish" hint="Leave empty while ongoing."><input id="ms-ae" type="date" value={f.actual_end} min={f.actual_start} onChange={set('actual_end')} /></Field>
          <Field label="Done (%)"><input id="ms-progress" type="number" min={0} max={100} value={f.progress} onChange={set('progress')} /></Field>
        </div>
      </form>
    </Modal>
  );
}
