import { useMemo } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ControlHistory } from '../components/ControlHistory';
import { ControlReport } from '../components/ControlReport';
import { SearchSelect } from '../components/SearchSelect';
import { Empty, ErrorBox, Loading, Page, Pill } from '../components/ui';
import { byId, useControlDocs, useRefData, type RefData } from '../lib/api';
import { LANES, laneOf, riyadhDay, todayDay, type Lane } from '../lib/control';
import { fmtDate, isOverdue, STATUS } from '../lib/labels';
import { daysBetween } from '../lib/period';
import type { Doc } from '../lib/types';
import { docKind } from '../lib/workflow';

const TABS = [['board', 'Workflow board'], ['history', 'History'], ['report', 'Control report']] as const;
const CLOSED_SHOWN = 30;

// Document control: where every submitted document stands (board), how many came in and went out (history),
// and a daily to annual report that compares with the period before.
export function Control() {
  const ref = useRefData();
  const [sp, setSp] = useSearchParams();
  const tab = (sp.get('tab') ?? 'board') as (typeof TABS)[number][0];
  const projectId = sp.get('project') ?? '';
  const company = sp.get('company') ?? '';
  const type = sp.get('type') ?? '';
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  const all = useControlDocs(projectId, ref.data?.docTypes);
  const docs = useMemo(
    () => (all.data ?? []).filter((d) => (!company || d.company_id === company) && (!type || d.doc_type === type)),
    [all.data, company, type],
  );
  const types = (ref.data?.docTypes ?? []).filter((t) => !t.internal_only);

  return (
    <Page title="Document control" subtitle="Where every submitted document stands, what came in and went out, and reports for any day, week, month or year.">
      <div className="tabs no-print" role="tablist">
        {TABS.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => set('tab', k === 'board' ? '' : k)}>{l}</button>)}
      </div>
      <div className="filters no-print">
        <SearchSelect id="ctl-project" ariaLabel="Project" value={projectId} onChange={(v) => set('project', v)} placeholder="All projects" emptyOption="All projects"
          options={(ref.data?.projects ?? []).map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
        <SearchSelect id="ctl-company" ariaLabel="Company" value={company} onChange={(v) => set('company', v)} placeholder="All companies" emptyOption="All companies"
          options={(ref.data?.companies ?? []).filter((c) => c.kind !== 'internal').map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} />
        <SearchSelect id="ctl-type" ariaLabel="Document type" value={type} onChange={(v) => set('type', v)} placeholder="All types" emptyOption="All types"
          options={types.map((t) => ({ value: t.code, label: `${t.code} · ${t.name}`, group: t.family }))} />
      </div>
      {(ref.isLoading || all.isLoading) && <Loading />}
      <ErrorBox error={ref.error || all.error} />
      {ref.data && all.data && (
        <>
          {all.data.length === 5000 && <p className="muted small">Using the latest 5,000 submissions. Choose a project to include older ones.</p>}
          {tab === 'board' && <Board docs={docs} ref={ref.data} />}
          {tab === 'history' && <ControlHistory docs={docs} ref={ref.data} />}
          {tab === 'report' && <ControlReport docs={docs} ref={ref.data} projectId={projectId} companyId={company} />}
        </>
      )}
    </Page>
  );
}

function Board({ docs, ref }: { docs: Doc[]; ref: RefData }) {
  const lanes = useMemo(() => {
    const m: Record<Lane, Doc[]> = { assign: [], review: [], resubmit: [], closed: [] };
    for (const d of docs) {
      const l = laneOf(d, ref, (x) => docKind(x, ref));
      if (l) m[l].push(d);
    }
    const waitSince = (d: Doc) => d.submitted_at ?? d.updated_at;
    m.assign.sort((a, b) => waitSince(a).localeCompare(waitSince(b)));
    m.review.sort((a, b) => (a.due_date ?? '9999').localeCompare(b.due_date ?? '9999'));
    m.resubmit.sort((a, b) => (a.replied_at ?? a.updated_at).localeCompare(b.replied_at ?? b.updated_at));
    m.closed.sort((a, b) => (b.replied_at ?? b.updated_at).localeCompare(a.replied_at ?? a.updated_at));
    return m;
  }, [docs, ref]);
  if (!docs.length) return <Empty title="Nothing submitted yet">Documents appear here once they are submitted.</Empty>;
  return (
    <div className="board">
      {LANES.map((l) => {
        const list = l.key === 'closed' ? lanes.closed.slice(0, CLOSED_SHOWN) : lanes[l.key];
        return (
          <section key={l.key} className={`lane lane-${l.key}`} aria-label={l.title}>
            <header>
              <h2>{l.title} <span className="lane-count">{lanes[l.key].length}</span></h2>
              <p className="muted small">{l.hint}{l.key === 'closed' && lanes.closed.length > CLOSED_SHOWN ? `. Latest ${CLOSED_SHOWN} shown.` : ''}</p>
            </header>
            <div className="lane-cards">
              {list.map((d) => <BoardCard key={d.id} d={d} lane={l.key} ref={ref} />)}
              {!list.length && <p className="muted small">None</p>}
            </div>
          </section>
        );
      })}
    </div>
  );
}

function BoardCard({ d, lane, ref }: { d: Doc; lane: Lane; ref: RefData }) {
  const st = STATUS[d.status];
  const reviewer = d.reviewer_id ? ref.profiles.find((p) => p.id === d.reviewer_id) : undefined;
  const since = lane === 'resubmit' ? d.replied_at ?? d.updated_at : d.submitted_at;
  const days = lane === 'closed' ? daysBetween(d.submitted_at, d.replied_at ?? d.responded_at) : daysBetween(since, new Date().toISOString());
  const over = isOverdue(d.due_date, d.status);
  return (
    <Link to={`/documents/${d.id}`} className={`board-card${over ? ' late' : ''}`}>
      <span className="mono small">{d.ref}</span>
      <strong dir="auto">{d.title || 'Untitled'}</strong>
      <span className="muted small">{byId(ref.companies, d.company_id)?.code} · {d.doc_type}{reviewer ? ` · ${reviewer.full_name || reviewer.email}` : ''}</span>
      <span className="board-meta">
        <Pill tone={st.tone}>{st.label}</Pill>
        {days !== null && (
          <span className="small">
            {lane === 'closed' ? `answered in ${days} d` : lane === 'resubmit' ? `${days} d since reply` : `${days} d waiting`}
          </span>
        )}
        {over && d.due_date && <span className="small overdue">due {fmtDate(d.due_date)}</span>}
        {lane === 'review' && !over && d.due_date && riyadhDay(d.due_date) >= todayDay() && <span className="small muted">due {fmtDate(d.due_date)}</span>}
      </span>
      {lane === 'assign' && <span className="small board-action">Open to assign an engineer →</span>}
    </Link>
  );
}
