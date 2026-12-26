import { Link } from 'react-router-dom';
import type { RefData } from '../lib/api';
import { byId } from '../lib/api';
import { fmtDate, isOverdue, STATUS } from '../lib/labels';
import { daysBetween } from '../lib/period';
import type { Doc } from '../lib/types';
import { docTypeName } from '../lib/workflow';
import { Pill } from './ui';

const personName = (ref: RefData, id: string | null) => {
  const p = id ? ref.profiles.find((x) => x.id === id) : undefined;
  return p ? p.full_name || p.email : '';
};

// One register row as plain values, shared by the table, Excel and print.
export function registerRow(ref: RefData, d: Doc, i: number) {
  const reply = d.replied_at ?? d.responded_at;
  const days = daysBetween(d.submitted_at, reply ?? (d.submitted_at ? new Date().toISOString() : null));
  return {
    sn: i + 1,
    ref: d.ref ?? `Draft · ${d.doc_type}`,
    project: byId(ref.projects, d.project_id)?.code ?? '',
    company: byId(ref.companies, d.company_id)?.code ?? '',
    area: d.level_code ?? '',
    title: d.title,
    rev: d.revision,
    status: STATUS[d.status]?.label ?? d.status,
    trade: d.trade_code ?? '',
    type: `${d.doc_type} · ${docTypeName(ref, d.doc_type)}`,
    by: d.submitted_by_name || personName(ref, d.created_by),
    reviewer: personName(ref, d.reviewer_id),
    submitted: d.submitted_at,
    replied: reply,
    due: d.due_date,
    days,
    waiting: !reply && !!d.submitted_at,
  };
}

export const REGISTER_HEADER = ['S No', 'Reference', 'Project', 'Company', 'Building / Area', 'Document title', 'Rev.', 'Status', 'Discipline',
  'Submitted by', 'Concerned engineer', 'Date submitted', 'Date replied', 'Reply due', 'Response days', 'Document type'];

export function DocTable({ docs, ref, showCompany = true, register = false }: { docs: Doc[]; ref: RefData; showCompany?: boolean; register?: boolean }) {
  return (
    <div className="table-wrap">
      <table className={`table${register ? ' register' : ''}`}>
        <thead>
          <tr>
            {register && <th>#</th>}
            <th>Reference</th>
            <th>Title</th>
            <th>Type</th>
            {showCompany && <th>Company</th>}
            {register && <><th>Rev.</th><th>Area</th><th>Concerned engineer</th><th>Submitted</th><th>Replied</th></>}
            <th>Status</th>
            <th>Due</th>
            {register && <th title="Days from submission to reply, or to today if not replied yet">Days</th>}
          </tr>
        </thead>
        <tbody>
          {docs.map((d, i) => {
            const st = STATUS[d.status];
            const over = isOverdue(d.due_date, d.status);
            const r = register ? registerRow(ref, d, i) : null;
            return (
              <tr key={d.id}>
                {r && <td className="muted">{r.sn}</td>}
                <td className="mono nowrap">
                  <Link to={`/documents/${d.id}`}>{d.ref ?? <span className="muted">Draft · {d.doc_type}</span>}</Link>
                </td>
                <td className="title-cell"><Link to={`/documents/${d.id}`}>{d.title || <span className="muted">Untitled</span>}</Link></td>
                <td className="nowrap" title={docTypeName(ref, d.doc_type)}>{d.doc_type}</td>
                {showCompany && <td className="nowrap">{byId(ref.companies, d.company_id)?.code ?? '—'}</td>}
                {r && (
                  <>
                    <td>{r.rev}</td>
                    <td className="nowrap">{r.area || '—'}</td>
                    <td>{r.reviewer || '—'}</td>
                    <td className="nowrap">{fmtDate(r.submitted)}</td>
                    <td className="nowrap">{fmtDate(r.replied)}</td>
                  </>
                )}
                <td><Pill tone={st.tone}>{st.label}</Pill></td>
                <td className={`nowrap ${over ? 'overdue' : ''}`}>{d.due_date ? fmtDate(d.due_date) : '—'}{over && ' · overdue'}</td>
                {r && <td className={r.waiting ? 'muted' : ''}>{r.days ?? '—'}</td>}
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}
