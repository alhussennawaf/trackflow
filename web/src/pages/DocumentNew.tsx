import { useMemo, useState, type FormEvent } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { useAuth } from '../auth/AuthProvider';
import { SearchSelect } from '../components/SearchSelect';
import { Field, Loading, Page, useToast } from '../components/ui';
import { rpc, uploadFile, useOrgSettings, useRefData } from '../lib/api';
import { errorText, must, supabase } from '../lib/supabase';
import type { Doc } from '../lib/types';

// New request or report. The reference number is shown as a preview; the database assigns the real one on submit.
export function DocumentNew() {
  const { profile, isInternal } = useAuth();
  const ref = useRefData();
  const org = useOrgSettings();
  const [sp] = useSearchParams();
  const page = (sp.get('page') as 'requests' | 'reports') || 'requests';
  const navigate = useNavigate();
  const toast = useToast();

  const [f, setF] = useState({
    project_id: sp.get('project') ?? '',
    doc_type: sp.get('type') ?? '',
    company_id: isInternal ? '' : profile?.company_id ?? '',
    trade_code: '',
    sub_trade_code: '',
    level_code: '',
    title: '',
    description: '',
    due_date: '',
    amount: '',
    send_to_company: false, // for types JAK may also send: JAK sends it to the chosen company
    submitted_by_name: '', // JAK logging it for the contractor: who at the contractor sent it
    received_at: '', // and when JAK received it (local Saudi date and time)
  });
  const [files, setFiles] = useState<File[]>([]);
  const [busy, setBusy] = useState<'' | 'draft' | 'submit'>('');
  const set = (k: keyof typeof f) => (e: { target: { value: string } }) => setF((x) => ({ ...x, [k]: e.target.value }));

  const types = useMemo(
    () => ref.data?.docTypes.filter((t) => t.page === page && (isInternal || (t.raised_by === 'company' && !t.internal_only))) ?? [],
    [ref.data, page, isInternal],
  );
  const type = types.find((t) => t.code === f.doc_type);
  const project = ref.data?.projects.find((p) => p.id === f.project_id);
  const company = ref.data?.companies.find((c) => c.id === f.company_id);
  // JAK-to-JAK types (progress reports) always belong to JAK's own company
  const jakId = ref.data?.companies.filter((c) => c.kind === 'internal').sort((a, b) => a.code.localeCompare(b.code))[0]?.id ?? '';
  const isInternalOnly = (code: string) => !!ref.data?.docTypes.find((t) => t.code === code)?.internal_only;
  const subTrades = ref.data?.subTrades.filter((s) => s.trade_code === f.trade_code && s.active) ?? [];
  const levels = ref.data?.levels.filter((l) => l.active && (l.project_id === null || l.project_id === f.project_id)) ?? [];
  const twoWay = isInternal && type?.raised_by === 'company' && !!type.jak_review_kind;
  const sentByJak = twoWay && f.send_to_company;
  // a document JAK sends must go to an outside company
  const companies = ref.data?.companies.filter((c) => c.active && !(sentByJak && c.kind === 'internal')) ?? [];
  // JAK staff log a contractor's document for them (it came by email or on paper)
  const onBehalf = isInternal && type?.raised_by === 'company' && !type.internal_only && !sentByJak && !!company && company.kind !== 'internal';
  const knownNames = useQuery({
    queryKey: ['submitted-by-names', f.company_id],
    enabled: onBehalf,
    staleTime: 300_000,
    queryFn: async () => {
      const rows = must(await supabase.from('documents').select('submitted_by_name').eq('company_id', f.company_id).neq('submitted_by_name', '').limit(1000)) as { submitted_by_name: string }[];
      return [...new Set(rows.map((r) => r.submitted_by_name))].sort();
    },
  });
  const nowLocal = new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 16);
  const preview = [org.data?.company_code || 'JAK', project?.code, f.doc_type, company?.code, f.trade_code, f.sub_trade_code, f.level_code].map((p) => p || '…').join('-') + '-###-0';

  if (ref.isLoading || !ref.data) return <Loading />;
  if (!ref.data.projects.length) {
    return <Page title="New document"><p className="alert">You aren't on any project yet. Ask a JAK project manager to add you.</p></Page>;
  }

  const save = async (submit: boolean, e?: FormEvent) => {
    e?.preventDefault();
    setBusy(submit ? 'submit' : 'draft');
    try {
      const row = must(
        await supabase
          .from('documents')
          .insert({
            project_id: f.project_id,
            doc_type: f.doc_type,
            company_id: f.company_id || profile!.company_id,
            trade_code: f.trade_code || null,
            sub_trade_code: f.sub_trade_code || null,
            level_code: f.level_code || null,
            title: f.title.trim(),
            description: f.description,
            due_date: f.due_date || null,
            amount: f.amount ? Number(f.amount) : null,
            issued_by_jak: sentByJak,
            submitted_by_name: onBehalf ? f.submitted_by_name.trim() : '',
            received_at: onBehalf && f.received_at ? new Date(f.received_at + ':00+03:00').toISOString() : null,
          })
          .select()
          .single(),
      ) as Doc;
      for (const file of files) await uploadFile(file, { document_id: row.id });
      if (submit) {
        const done = await rpc.submit(row.id);
        toast(`Submitted as ${done.ref}`);
      } else toast('Draft saved');
      navigate(`/documents/${row.id}`, { replace: true });
    } catch (err) {
      toast(errorText(err), 'bad');
      setBusy('');
    }
  };

  const ready = f.project_id && f.doc_type && (f.company_id || !isInternal) && (!sentByJak || companies.some((c) => c.id === f.company_id)) && f.trade_code && f.sub_trade_code && f.level_code && f.title.trim()
    && (type?.review_kind !== 'invoice' || f.amount);

  return (
    <Page title={page === 'requests' ? 'New request' : 'New report'} subtitle="Fill in the details. The reference number is given when you submit.">
      <form className="card form" onSubmit={(e) => save(true, e)}>
        <div className="ref-preview">
          <span className="muted">Reference number</span>
          <span className="mono">{preview}</span>
        </div>

        <div className="grid2">
          <Field label="Project">
            <SearchSelect id="new-project" value={f.project_id} placeholder="Choose a project"
              onChange={(v) => setF((x) => ({ ...x, project_id: v, level_code: '' }))}
              options={ref.data.projects.map((p) => ({ value: p.id, label: `${p.code} · ${p.name}` }))} />
          </Field>
          <Field label="Document type">
            <SearchSelect id="new-type" value={f.doc_type} placeholder="Choose a type"
              onChange={(v) => setF((x) => ({ ...x, doc_type: v, company_id: isInternalOnly(v) ? jakId : isInternalOnly(x.doc_type) ? '' : x.company_id }))}
              options={types.map((t) => ({ value: t.code, label: `${t.code} · ${t.name}`, group: t.family }))} />
          </Field>
          {twoWay && (
            <div className="field">
              <span>Send to a contractor</span>
              <label className="check">
                <input id="new-send" type="checkbox" checked={f.send_to_company}
                  onChange={(e) => setF((x) => ({ ...x, send_to_company: e.target.checked, company_id: '' }))} />
                JAK sends this to the company below, and they answer in the app
              </label>
            </div>
          )}
          {isInternal && type?.internal_only ? (
            <Field label="Company" hint="Internal report: JAK to JAK. Contractors don't see it; a JAK project manager reviews it.">
              <input id="new-company" value={`${company?.code ?? ''} · ${company?.name ?? ''}`} disabled />
            </Field>
          ) : isInternal ? (
            <Field label={sentByJak ? 'To company' : 'Company'}
              hint={sentByJak ? 'The company that must answer. They are notified when you submit.'
                : type?.raised_by === 'jak' ? 'The company this is issued to. Use JAK for documents addressed to all.'
                : twoWay ? 'The company this document is from (you raise it on their behalf). To send it to them instead, tick "Send to a contractor".'
                : 'The company this document is from.'}>
              <SearchSelect id="new-company" value={f.company_id} placeholder="Choose a company" onChange={(v) => setF((x) => ({ ...x, company_id: v }))}
                options={companies.map((c) => ({ value: c.id, label: `${c.code} · ${c.name}` }))} />
            </Field>
          ) : (
            <Field label="Company"><input id="new-company" value={`${company?.code ?? ''} · ${company?.name ?? ''}`} disabled /></Field>
          )}
          <Field label="Level / area">
            <SearchSelect id="new-level" value={f.level_code} placeholder="Choose a level or area" onChange={(v) => setF((x) => ({ ...x, level_code: v }))}
              options={levels.map((l) => ({ value: l.code, label: `${l.code} · ${l.name}${l.project_id ? ' (this project)' : ''}` }))} />
          </Field>
          <Field label="Trade">
            <SearchSelect id="new-trade" value={f.trade_code} placeholder="Choose a trade" onChange={(v) => setF((x) => ({ ...x, trade_code: v, sub_trade_code: '' }))}
              options={ref.data.trades.filter((t) => t.active).map((t) => ({ value: t.code, label: `${t.code} · ${t.name}` }))} />
          </Field>
          <Field label="Sub-trade">
            <SearchSelect id="new-subtrade" value={f.sub_trade_code} disabled={!f.trade_code} placeholder={f.trade_code ? 'Choose a sub-trade' : 'Choose a trade first'}
              onChange={(v) => setF((x) => ({ ...x, sub_trade_code: v }))}
              options={subTrades.map((s) => ({ value: s.code, label: `${s.trade_code}-${s.code} · ${s.name}` }))} />
          </Field>
        </div>

        {onBehalf && (
          <fieldset className="checks on-behalf">
            <legend>Logged for {company?.name}</legend>
            <p className="muted small">Use this when the contractor sent it by email or on paper. Leave the date empty if it arrived today.</p>
            <div className="grid2">
              <Field label="Submitted by (at the contractor)">
                <input id="new-submitted-by" list="submitted-by-names" value={f.submitted_by_name} onChange={set('submitted_by_name')} maxLength={120} placeholder="e.g. Eng. Mohamed Ashraf" />
                <datalist id="submitted-by-names">{knownNames.data?.map((n) => <option key={n} value={n} />)}</datalist>
              </Field>
              <Field label="Date received" hint="Saudi time. Counts as the submitted date; the reply date counts from it.">
                <input id="new-received" type="datetime-local" max={nowLocal} value={f.received_at} onChange={set('received_at')} />
              </Field>
            </div>
          </fieldset>
        )}

        <Field label="Title" wide>
          <input id="new-title" required value={f.title} onChange={set('title')} placeholder="e.g. Excavation method and equipment" maxLength={200} />
        </Field>
        <Field label="Description" wide>
          <textarea id="new-description" rows={5} value={f.description} onChange={set('description')} placeholder="What is being submitted or requested, and any references (drawings, specification sections)." />
        </Field>

        <div className="grid2">
          {type?.review_kind === 'invoice' && (
            <Field label="Amount (SAR)">
              <input id="new-amount" type="number" min="0" step="0.01" required value={f.amount} onChange={set('amount')} />
            </Field>
          )}
          {isInternal && (
            <Field label="Reply due" hint={`Optional. If left empty, it is set on submit to the submitted date plus ${project?.review_days ?? 14} days (the project's review period).`}>
              <input id="new-due" type="date" value={f.due_date} onChange={set('due_date')} />
            </Field>
          )}
        </div>

        <Field label="Attachments" wide hint={`PDF, drawings, photos. Up to ${org.data?.file_store === 'sharepoint' ? '2 GB' : '50 MB'} each.`}>
          <input id="new-files" type="file" multiple onChange={(e) => setFiles(Array.from(e.target.files ?? []))} />
        </Field>

        <div className="form-actions">
          <button type="submit" className="btn primary" disabled={!ready || !!busy}>{busy === 'submit' ? 'Submitting…' : 'Submit'}</button>
          <button type="button" className="btn" disabled={!f.project_id || !f.doc_type || !!busy} onClick={() => save(false)}>
            {busy === 'draft' ? 'Saving…' : 'Save as draft'}
          </button>
          <button type="button" className="btn ghost" onClick={() => navigate(-1)}>Cancel</button>
        </div>
      </form>
    </Page>
  );
}
