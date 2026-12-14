import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { DocTable } from '../components/DocTable';
import { BarList, PROGRESS_TYPES, ReportsDue, WeeklyChart } from '../components/HomeCharts';
import { SearchSelect } from '../components/SearchSelect';
import { Empty, ErrorBox, Loading, Page, Pill } from '../components/ui';
import { byId, useDocuments, useProgressReports, useRefData } from '../lib/api';
import { isOverdue, STATUS } from '../lib/labels';
import type { DocStatus } from '../lib/types';
import { waitingOnMe } from '../lib/workflow';

const OPEN: DocStatus[] = ['submitted', 'under_review', 'responded', 'returned', 'on_hold', 'revise_resubmit'];
const PROGRESS_CODES = PROGRESS_TYPES.map((t) => t.code);

export function Home() {
  const { profile, isInternal, isManager, isFinance } = useAuth();
  const ref = useRefData();
  const docs = useDocuments({ status: 'current' }, ref.data?.docTypes);
  const reports = useProgressReports(PROGRESS_CODES);
  const [sp, setSp] = useSearchParams();
  const projectId = sp.get('project') ?? '';
  if (ref.isLoading || docs.isLoading) return <Loading />;
  if (ref.error || docs.error || !ref.data || !docs.data || !profile) return <ErrorBox error={ref.error || docs.error} />;

  const setProject = (v: string) => { const n = new URLSearchParams(sp); if (v) n.set('project', v); else n.delete('project'); setSp(n, { replace: true }); };
  const inProject = <T extends { project_id: string }>(rows: T[]) => (projectId ? rows.filter((r) => r.project_id === projectId) : rows);
  const withProject = (path: string) => (projectId ? `${path}${path.includes('?') ? '&' : '?'}project=${projectId}` : path);

  const who = { profile, isManager, isFinance };
  const all = inProject(docs.data);
  const mine = all.filter((d) => d.status !== 'draft' && waitingOnMe(d, ref.data, who));
  const drafts = all.filter((d) => d.status === 'draft' && d.created_by === profile.id);
  const unassigned = isManager ? all.filter((d) => d.status === 'submitted' && !d.reviewer_id) : [];
  const open = all.filter((d) => OPEN.includes(d.status));
  const overdue = open.filter((d) => isOverdue(d.due_date, d.status));
  const ncrs = all.filter((d) => d.doc_type === 'NCR' && !['closed', 'draft'].includes(d.status));
  const company = byId(ref.data.companies, profile.company_id);
  const first = (profile.full_name || '').split(' ')[0];

  // open items by document family, largest first
  const typeOf = (code: string) => ref.data!.docTypes.find((t) => t.code === code);
  const families = new Map<string, { n: number; page: string }>();
  for (const d of open) {
    const t = typeOf(d.doc_type);
    if (!t) continue;
    const f = families.get(t.family) ?? { n: 0, page: t.page };
    f.n++;
    families.set(t.family, f);
  }
  const familyRows = [...families.entries()].sort((a, b) => b[1].n - a[1].n)
    .map(([name, f]) => ({ key: name, label: name, value: f.n, to: withProject(`/${f.page}?status=open`) }));
  const statusRows = OPEN.map((s) => ({ key: s, label: <Pill tone={STATUS[s].tone}>{STATUS[s].label}</Pill>, value: open.filter((d) => d.status === s).length }))
    .filter((r) => r.value > 0);

  // every company (other than JAK) with documents on the project(s) in view
  const pairs = [...new Map(
    [...all, ...inProject(reports.data ?? [])]
      .filter((d) => byId(ref.data!.companies, d.company_id)?.kind !== 'internal')
      .map((d) => [`${d.project_id}|${d.company_id}`, { project_id: d.project_id, company_id: d.company_id }]),
  ).values()].sort((a, b) =>
    (byId(ref.data!.projects, a.project_id)?.code ?? '').localeCompare(byId(ref.data!.projects, b.project_id)?.code ?? '')
    || (byId(ref.data!.companies, a.company_id)?.code ?? '').localeCompare(byId(ref.data!.companies, b.company_id)?.code ?? ''));

  const project = byId(ref.data.projects, projectId);
  return (
    <Page
      title={first ? `Welcome, ${first}` : 'Welcome'}
      subtitle={project ? `${project.code} · ${project.name}`
        : isInternal ? 'Here is what needs attention across your projects.' : `${company?.name ?? 'Your company'} · ${ref.data.projects.length} project${ref.data.projects.length === 1 ? '' : 's'}`}
      actions={<Link className="btn primary" to={withProject('/documents/new?page=requests')}>New request</Link>}
    >
      <div className="filters">
        <SearchSelect id="home-project" ariaLabel="Project" value={projectId} onChange={setProject} placeholder="All projects" emptyOption="All projects"
          options={ref.data.projects.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
      </div>

      <div className="stats">
        <Stat label={isInternal ? 'Waiting for you' : 'Action needed'} value={mine.length} tone={mine.length ? 'warn' : 'good'} />
        <Stat label="Open items" value={open.length} to={withProject('/requests?status=open')} />
        <Stat label="Overdue" value={overdue.length} tone={overdue.length ? 'bad' : 'good'} />
        <Stat label="Open NCRs" value={ncrs.length} tone={ncrs.length ? 'bad' : 'good'} to={withProject('/reports?type=NCR&status=open')} />
      </div>

      <section className="block">
        <h2>{isInternal ? 'Waiting for you' : 'Action needed from your company'}</h2>
        {mine.length ? <DocTable docs={mine} ref={ref.data} showCompany={isInternal} /> : (
          <Empty title="You're all caught up">
            {isInternal ? 'Nothing is waiting for your review or reply.' : 'JAK has nothing waiting on your company right now.'}
          </Empty>
        )}
      </section>

      <div className="chart-grid">
        <section className="card chart-card">
          <h2>Open items by type</h2>
          <BarList rows={familyRows} empty="Nothing open." />
        </section>
        <section className="card chart-card">
          <h2>Open items by status</h2>
          <BarList rows={statusRows} empty="Nothing open." />
        </section>
        <section className="card chart-card wide">
          <h2>Submitted and finished per week</h2>
          <WeeklyChart docs={all} />
        </section>
      </div>

      <section className="block">
        <h2>Progress reports</h2>
        <p className="muted">When each company last submitted each kind of progress report. Late means none since the last working day (daily), 7 days (weekly), a month, 3 months or a year. Click a cell to see those reports.</p>
        {reports.isLoading ? <Loading /> : <ReportsDue latest={reports.data ?? []} pairs={pairs} ref={ref.data} />}
      </section>

      {unassigned.length > 0 && (
        <section className="block">
          <h2>Needs a reviewer</h2>
          <p className="muted">Submitted items with no JAK reviewer assigned yet. Open one to assign it.</p>
          <DocTable docs={unassigned} ref={ref.data} />
        </section>
      )}

      {drafts.length > 0 && (
        <section className="block">
          <h2>Your drafts</h2>
          <DocTable docs={drafts} ref={ref.data} showCompany={isInternal} />
        </section>
      )}

      <section className="block">
        <h2>Recently updated</h2>
        {all.length ? <DocTable docs={all.filter((d) => d.status !== 'draft').slice(0, 8)} ref={ref.data} showCompany={isInternal} /> : (
          <Empty title="No documents yet">Create the first request with the button above.</Empty>
        )}
      </section>
    </Page>
  );
}

function Stat({ label, value, tone = 'neutral', to }: { label: string; value: number; tone?: 'neutral' | 'good' | 'warn' | 'bad'; to?: string }) {
  const body = (
    <>
      <span className="stat-value">{value}</span>
      <span className="stat-label">{label}</span>
    </>
  );
  return to ? <Link to={to} className={`stat ${tone}`}>{body}</Link> : <div className={`stat ${tone}`}>{body}</div>;
}
