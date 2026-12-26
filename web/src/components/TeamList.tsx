import { useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useAction, useRefData } from '../lib/api';
import { ROLE_LABEL } from '../lib/labels';
import { errorText, must, supabase } from '../lib/supabase';
import type { RosterEntry } from '../lib/types';
import { Field, Loading, Modal, Pill, useToast } from './ui';

const ROLES: RosterEntry['role'][] = ['admin', 'manager', 'employee', 'accountant'];
const BLANK: RosterEntry = { email: '', full_name: '', title: '', employee_no: null, role: 'employee', project_ids: [], created_at: '' };

// JAK staff added before their first Microsoft sign-in. On that sign-in they get the name, title, role and projects listed here.
export function TeamList({ canEdit }: { canEdit: boolean }) {
  const ref = useRefData();
  const toast = useToast();
  const [edit, setEdit] = useState<{ row: RosterEntry; isNew: boolean } | null>(null);
  const list = useQuery({
    queryKey: ['roster'],
    queryFn: async () => must(await supabase.from('staff_roster').select('*').order('full_name')) as RosterEntry[],
  });
  const remove = useAction(async (email: string) => must(await supabase.from('staff_roster').delete().eq('email', email)), [['roster']]);
  if (!list.data || !ref.data) return <Loading />;
  const signedIn = (email: string) => ref.data!.profiles.find((p) => p.email.toLowerCase() === email);
  const projectCodes = (ids: string[]) => ids.map((id) => ref.data!.projects.find((p) => p.id === id)?.code).filter(Boolean).join(', ');

  return (
    <section className="block">
      <div className="row between">
        <h2>Team list</h2>
        {canEdit && <button className="btn primary" onClick={() => setEdit({ row: BLANK, isNew: true })}>Add person</button>}
      </div>
      <p className="muted">
        JAK staff added ahead of time. The first time they sign in with their Microsoft 365 work account, they get the name,
        role and projects below. After that, change them in JAK staff.
      </p>
      <div className="table-wrap">
        <table className="table">
          <thead><tr><th>No.</th><th>Name</th><th>Title</th><th>Email</th><th>Role</th><th>Projects</th><th>Signed in</th>{canEdit && <th />}</tr></thead>
          <tbody>
            {list.data.map((r) => {
              const p = signedIn(r.email);
              return (
                <tr key={r.email}>
                  <td className="mono nowrap">{r.employee_no ?? '—'}</td>
                  <td>{canEdit && !p ? <button className="link strong" onClick={() => setEdit({ row: r, isNew: false })}>{r.full_name}</button> : r.full_name}</td>
                  <td>{r.title || '—'}</td>
                  <td>{r.email}</td>
                  <td>{ROLE_LABEL[p?.role ?? r.role]}</td>
                  <td>{projectCodes(r.project_ids) || '—'}</td>
                  <td>{p ? <Pill tone="good">Yes</Pill> : <Pill>Not yet</Pill>}</td>
                  {canEdit && (
                    <td>
                      <button className="link" onClick={() => {
                        if (confirm(`Remove ${r.full_name} from the Team list? ${p ? 'Their account stays.' : 'They can still sign in later as Staff.'}`))
                          remove.mutateAsync(r.email).catch((e) => toast(errorText(e), 'bad'));
                      }}>Remove</button>
                    </td>
                  )}
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      {edit && <RosterForm row={edit.row} isNew={edit.isNew} onClose={() => setEdit(null)} />}
    </section>
  );
}

function RosterForm({ row, isNew, onClose }: { row: RosterEntry; isNew: boolean; onClose: () => void }) {
  const ref = useRefData();
  const toast = useToast();
  const [f, setF] = useState(row);
  const save = useAction(async (r: RosterEntry) => {
    const no = r.employee_no?.trim().toUpperCase() || null;
    const v = { full_name: r.full_name.trim(), title: r.title.trim(), role: r.role, project_ids: r.project_ids, ...(row.employee_no ? {} : { employee_no: no }) };
    if (isNew) must(await supabase.from('staff_roster').insert({ email: r.email.trim().toLowerCase(), ...v }));
    else must(await supabase.from('staff_roster').update(v).eq('email', r.email));
  }, [['roster']]);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    save.mutateAsync(f).then(() => { toast(isNew ? 'Added to the Team list' : 'Saved'); onClose(); }, (er) => toast(errorText(er), 'bad'));
  };
  const ok = f.full_name.trim() && /^[^@\s]+@[^@\s]+$/.test(f.email.trim());
  return (
    <Modal title={isNew ? 'Add to the Team list' : f.full_name} open onClose={onClose}
      footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" form="roster-form" disabled={!ok || save.isPending}>Save</button></>}>
      <form id="roster-form" onSubmit={submit}>
        <div className="grid2">
          <Field label="Full name"><input id="roster-name" value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} /></Field>
          <Field label="Employee no." hint={row.employee_no ? 'Permanent, cannot be changed.' : 'e.g. JAK-EMP-021. Permanent once saved.'}>
            <input id="roster-no" value={f.employee_no ?? ''} disabled={!!row.employee_no} onChange={(e) => setF({ ...f, employee_no: e.target.value })} />
          </Field>
          <Field label="Title"><input id="roster-title" placeholder="e.g. Engineer" value={f.title} onChange={(e) => setF({ ...f, title: e.target.value })} /></Field>
          <Field label="Work email" hint="Their Microsoft 365 sign-in, e.g. name@jadahalkhozama.com">
            <input id="roster-email" type="email" value={f.email} disabled={!isNew} onChange={(e) => setF({ ...f, email: e.target.value })} />
          </Field>
          <Field label="Role">
            <select id="roster-role" value={f.role} onChange={(e) => setF({ ...f, role: e.target.value as RosterEntry['role'] })}>
              {ROLES.map((r) => <option key={r} value={r}>{ROLE_LABEL[r]}</option>)}
            </select>
          </Field>
        </div>
        <fieldset className="checks">
          <legend>Projects</legend>
          {ref.data?.projects.map((p) => (
            <label key={p.id} className="check">
              <input type="checkbox" checked={f.project_ids.includes(p.id)}
                onChange={(e) => setF({ ...f, project_ids: e.target.checked ? [...f.project_ids, p.id] : f.project_ids.filter((x) => x !== p.id) })} />
              <span className="mono">{p.code}</span> {p.name}
            </label>
          ))}
        </fieldset>
      </form>
    </Modal>
  );
}
