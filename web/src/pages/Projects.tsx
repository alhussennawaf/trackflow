import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { Kpi, StatusBars } from '../components/ControlHistory';
import { ProjectProgress } from '../components/ProjectProgress';
import { ProjectTimeline } from '../components/ProjectTimeline';
import { Empty, ErrorBox, Loading, Page, Pill } from '../components/ui';
import { byId, useControlDocs, useProjectPlan, useRefData, type RefData } from '../lib/api';
import { approvalRate, avgResponse, countBuckets, fmtDays, todayDay, uniqueDocs } from '../lib/control';
import { fmtDate, isOverdue, OPEN_STATUSES, PROJECT_STATUS } from '../lib/labels';
import { daysBetween } from '../lib/period';
import type { Doc, Project } from '../lib/types';

// All projects as cards; each opens its dashboard.
export function Projects() {
  const ref = useRefData();
  const docs = useControlDocs('', ref.data?.docTypes);
  if (ref.isLoading || docs.isLoading) return <Loading />;
  return (
    <Page title="Projects" subtitle="Each project's dashboard: progress, timeline and documents.">
      <ErrorBox error={ref.error || docs.error} />
      {ref.data && docs.data && (ref.data.projects.length ? (
        <div className="project-cards">
          {ref.data.projects.map((p) => {
            const mine = docs.data!.filter((d) => d.project_id === p.id);
            const open = mine.filter((d) => OPEN_STATUSES.includes(d.status));
            const late = open.filter((d) => isOverdue(d.due_date, d.status));
            return (
              <Link key={p.id} to={`/projects/${p.id}`} className="card project-card">
                <span className="row between"><span className="mono strong">{p.code}</span><Pill tone={PROJECT_STATUS[p.status].tone}>{PROJECT_STATUS[p.status].label}</Pill></span>
                <strong>{p.name}</strong>
                <span className="muted small">{[p.client, p.location].filter(Boolean).join(' · ') || '—'}</span>
                <span className="project-card-stats">
                  <span><b>{uniqueDocs(mine)}</b> documents</span>
                  <span><b>{open.length}</b> open</span>
                  <span className={late.length ? 'overdue' : ''}><b>{late.length}</b> overdue</span>
                </span>
              </Link>
            );
          })}
        </div>
      ) : <Empty title="No projects yet">Create one in Admin → Projects.</Empty>)}
    </Page>
  );
}

// One project's dashboard.
export function ProjectDashboard() {
  const { id } = useParams();
  const { isManager } = useAuth();
  const ref = useRefData();
  const project = byId(ref.data?.projects, id);
  const docs = useControlDocs(id ?? '', ref.data?.docTypes);
  const plan = useProjectPlan(project?.id);
  if (ref.isLoading || docs.isLoading || plan.isLoading) return <Loading />;
  if (ref.data && !project) return <Page title="Project"><Empty title="Project not found">It may have been removed, or you are not on it.</Empty></Page>;
  if (!ref.data || !project) return <ErrorBox error={ref.error} />;

  return (
    <Page title={`${project.code} · ${project.name}`} subtitle={<ProjectLine p={project} />}
      actions={
        <>
          <Link className="btn" to={`/control?project=${project.id}`}>Document control</Link>
          <Link className="btn" to={`/requests?project=${project.id}`}>Requests</Link>
        </>
      }>
      <ErrorBox error={docs.error || plan.error} />
      <TimeUsed p={project} />
      <div className="control">
        {plan.data && <ProjectProgress projectId={project.id} rows={plan.data.progress} canEdit={isManager} />}
        {plan.data && <ProjectTimeline projectId={project.id} milestones={plan.data.milestones} canEdit={isManager} start={project.start_date} end={project.end_date} />}
        {docs.data && <DocFigures docs={docs.data} ref={ref.data} />}
      </div>
    </Page>
  );
}

function ProjectLine({ p }: { p: Project }) {
  const bits = [p.client && `Client: ${p.client}`, p.consultant && `Consultant: ${p.consultant}`, p.location].filter(Boolean);
  return <><Pill tone={PROJECT_STATUS[p.status].tone}>{PROJECT_STATUS[p.status].label}</Pill> {bits.join(' · ')}</>;
}

// Time elapsed between the project's start and end dates.
function TimeUsed({ p }: { p: Project }) {
  if (!p.start_date) return <p className="muted small">Add the project's start and end dates in Admin → Projects to see how much time has passed.</p>;
  const today = todayDay();
  const total = p.end_date ? daysBetween(p.start_date, p.end_date) : null;
  const used = Math.max(0, daysBetween(p.start_date, today) ?? 0);
  const share = total ? Math.min(100, Math.round((used / total) * 100)) : null;
  return (
    <div className="time-used">
      <span>Started {fmtDate(p.start_date)}{p.end_date ? ` · finishes ${fmtDate(p.end_date)}` : ''}</span>
      {share !== null && (
        <>
          <span className="bar-track" aria-hidden="true"><span className="bar-fill" style={{ width: `${share}%` }} /></span>
          <span><b>{share}%</b> of the time used ({used} of {total} days)</span>
        </>
      )}
    </div>
  );
}

function DocFigures({ docs, ref }: { docs: Doc[]; ref: RefData }) {
  const latest = useMemo(() => docs.filter((d) => d.status !== 'superseded' && d.status !== 'cancelled'), [docs]);
  const open = latest.filter((d) => OPEN_STATUSES.includes(d.status)).sort((a, b) => (a.submitted_at ?? '').localeCompare(b.submitted_at ?? ''));
  const late = open.filter((d) => isOverdue(d.due_date, d.status));
  const c = countBuckets(latest);
  const rate = approvalRate(c);
  return (
    <>
      <div className="kpis">
        <Kpi label="Submitted" value={docs.length} note="including revisions" />
        <Kpi label="Unique documents" value={uniqueDocs(docs)} />
        <Kpi label="Awaiting reply" value={open.length} />
        <Kpi label="Overdue" value={late.length} />
        <Kpi label="Approval rate" value={rate === null ? '—' : `${rate}%`} note="A, AB, B of A to D" />
        <Kpi label="Avg. response" value={fmtDays(avgResponse(docs))} note="submitted to replied" />
      </div>
      <section className="card"><h2 className="card-title">Documents by status (latest revision)</h2><StatusBars counts={c} /></section>
      <section className="card">
        <h2 className="card-title">Awaiting reply, oldest first ({open.length})</h2>
        {open.length ? (
          <div className="table-wrap">
            <table className="table register">
              <thead><tr><th>Reference</th><th>Title</th><th>Company</th><th>Submitted</th><th>Due</th><th>Days waiting</th></tr></thead>
              <tbody>
                {open.slice(0, 15).map((d) => (
                  <tr key={d.id}>
                    <td className="mono"><Link to={`/documents/${d.id}`}>{d.ref}</Link></td>
                    <td className="title-cell" dir="auto">{d.title}</td>
                    <td>{byId(ref.companies, d.company_id)?.code}</td>
                    <td>{fmtDate(d.submitted_at)}</td>
                    <td className={isOverdue(d.due_date, d.status) ? 'overdue' : ''}>{fmtDate(d.due_date)}</td>
                    <td>{daysBetween(d.submitted_at, new Date().toISOString()) ?? '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : <p className="muted">Nothing waiting.</p>}
        {open.length > 15 && <p className="small"><Link to={`/requests?project=${docs[0]?.project_id}`}>See all {open.length} in Requests →</Link></p>}
      </section>
    </>
  );
}
