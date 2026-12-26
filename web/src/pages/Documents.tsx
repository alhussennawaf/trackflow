import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { DocTable, REGISTER_HEADER, registerRow } from '../components/DocTable';
import { SearchSelect } from '../components/SearchSelect';
import { Empty, ErrorBox, Loading, Page, useToast } from '../components/ui';
import { useDocuments, useRefData } from '../lib/api';
import { STATUS } from '../lib/labels';
import { PERIODS, periodRange } from '../lib/period';
import { errorText } from '../lib/supabase';
import type { DocStatus } from '../lib/types';

const VIEWS = [['open', 'Open'], ['overdue', 'Overdue'], ['drafts', 'Drafts'], ['done', 'Completed'], ['current', 'All current'], ['all', 'All revisions']] as const;
const STATUS_CHOICES = (Object.keys(STATUS) as DocStatus[]).filter((s) => s !== 'draft');
const dateOnly = (s: string | null) => (s ? new Date(new Date(s).getTime() + 3 * 3600_000).toISOString().slice(0, 10) : '');

// The Requests and Reports pages: the document register, filtered to that page's document types.
export function Documents({ page }: { page: 'requests' | 'reports' }) {
  const { isInternal } = useAuth();
  const ref = useRefData();
  const toast = useToast();
  const [sp, setSp] = useSearchParams();
  const period = sp.get('period') ?? '';
  const range = period === 'custom' ? { from: sp.get('from') ?? '', to: sp.get('to') ?? '' } : periodRange(period) ?? { from: '', to: '' };
  const f = {
    page,
    projectId: sp.get('project') ?? '',
    status: sp.get('status') ?? 'open',
    type: sp.get('type') ?? '',
    q: sp.get('q') ?? '',
    company: sp.get('company') ?? '',
    trade: sp.get('trade') ?? '',
    code: sp.get('code') ?? '',
    basis: (sp.get('basis') === 'replied' ? 'replied' : 'submitted') as 'submitted' | 'replied',
    ...range,
  };
  const docs = useDocuments(f, ref.data?.docTypes);
  const set = (k: string, v: string) => {
    const n = new URLSearchParams(sp);
    if (v) n.set(k, v);
    else n.delete(k);
    setSp(n, { replace: true });
  };
  const clear = () => setSp(new URLSearchParams(), { replace: true });
  const filtered = ['project', 'type', 'q', 'company', 'trade', 'code', 'period', 'status'].some((k) => sp.get(k));

  const types = ref.data?.docTypes.filter((t) => t.page === page) ?? [];
  const canCreate = isInternal || types.some((t) => t.raised_by === 'company');
  const title = page === 'requests' ? 'Requests' : 'Reports';

  const saveExcel = async () => {
    if (!ref.data || !docs.data) return;
    try {
      const { downloadXlsx } = await import('../lib/xlsx');
      const rows = docs.data.map((d, i) => {
        const r = registerRow(ref.data!, d, i);
        return [r.sn, r.ref, r.project, r.company, r.area, r.title, r.rev, r.status, r.trade, r.by, r.reviewer,
          dateOnly(r.submitted), dateOnly(r.replied), r.due ?? '', r.days, r.type];
      });
      const stamp = new Date().toISOString().slice(0, 10);
      downloadXlsx(`flowTracker ${title} register ${stamp}`, `${title} register`, REGISTER_HEADER, rows);
    } catch (e) {
      toast(errorText(e), 'bad');
    }
  };

  return (
    <Page
      title={title}
      subtitle={page === 'requests'
        ? 'Submittals, inspection requests, RFIs, instructions and commercial documents.'
        : isInternal ? 'JAK progress reports (daily to yearly, internal), other reports and NCRs.' : 'Your reports, and NCRs raised against your company.'}
      actions={
        <>
          <button className="btn no-print" disabled={!docs.data?.length} onClick={saveExcel}>Save as Excel</button>
          <button className="btn no-print" disabled={!docs.data?.length} onClick={() => window.print()} title="Print, or choose Save as PDF as the printer">Print / PDF</button>
          {canCreate && <Link className="btn primary no-print" to={`/documents/new?page=${page}`}>New {page === 'requests' ? 'request' : 'report'}</Link>}
        </>
      }
    >
      <div className="filters no-print">
        <input id="doc-search" type="search" placeholder="Search reference or title" value={f.q} onChange={(e) => set('q', e.target.value)} />
        <SearchSelect id="doc-project" ariaLabel="Project" value={f.projectId} onChange={(v) => set('project', v)} placeholder="All projects" emptyOption="All projects"
          options={(ref.data?.projects ?? []).map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
        <SearchSelect id="doc-type" ariaLabel="Document type" value={f.type} onChange={(v) => set('type', v)} placeholder="All types" emptyOption="All types"
          options={types.map((t) => ({ value: t.code, label: `${t.code} · ${t.name}`, group: t.family }))} />
        {isInternal && (
          <SearchSelect id="doc-company" ariaLabel="Company" value={f.company} onChange={(v) => set('company', v)} placeholder="All companies" emptyOption="All companies"
            options={(ref.data?.companies ?? []).map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} />
        )}
        <select id="doc-trade" aria-label="Discipline" value={f.trade} onChange={(e) => set('trade', e.target.value)}>
          <option value="">All disciplines</option>
          {(ref.data?.trades ?? []).filter((t) => t.active).map((t) => <option key={t.code} value={t.code}>{t.code} · {t.name}</option>)}
        </select>
        <select id="doc-code" aria-label="Status" value={f.code} onChange={(e) => set('code', e.target.value)}>
          <option value="">Any status</option>
          {STATUS_CHOICES.map((s) => <option key={s} value={s}>{STATUS[s].label}</option>)}
        </select>
      </div>
      <div className="filters no-print">
        <select id="doc-period" aria-label="Period" value={period} onChange={(e) => set('period', e.target.value)}>
          {PERIODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
        </select>
        {period === 'custom' && (
          <>
            <input id="doc-from" type="date" aria-label="From date" value={f.from} onChange={(e) => set('from', e.target.value)} />
            <input id="doc-to" type="date" aria-label="To date" value={f.to} onChange={(e) => set('to', e.target.value)} />
          </>
        )}
        {period && (
          <select id="doc-basis" aria-label="Date used" value={f.basis} onChange={(e) => set('basis', e.target.value === 'replied' ? 'replied' : '')}>
            <option value="submitted">by date submitted</option>
            <option value="replied">by date replied</option>
          </select>
        )}
        <div className="segmented" role="group" aria-label="Show">
          {VIEWS.map(([v, l]) => (
            <button key={v} className={f.status === v ? 'on' : ''} onClick={() => set('status', v === 'open' ? '' : v)}>{l}</button>
          ))}
        </div>
        {filtered && <button className="btn ghost" onClick={clear}>Clear filters</button>}
      </div>
      {(ref.isLoading || docs.isLoading) && <Loading />}
      <ErrorBox error={ref.error || docs.error} />
      {ref.data && docs.data && (docs.data.length ? (
        <>
          <p className="muted small register-count">
            {docs.data.length === 2000 ? 'Showing the latest 2,000 documents. Narrow the filters to see the rest.' : `${docs.data.length} ${docs.data.length === 1 ? 'document' : 'documents'}`}
          </p>
          <DocTable docs={docs.data} ref={ref.data} showCompany={isInternal} register />
        </>
      ) : (
        <Empty title="Nothing here">
          {f.status === 'open' ? 'No open items match these filters.' : 'No documents match these filters.'}
        </Empty>
      ))}
    </Page>
  );
}
