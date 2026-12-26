-- Phase 1 (26 Dec 2026):
-- 1) Review codes AB (approved as noted and conditional) and E (informed). Both close the document.
-- 2) New document types; TR becomes Test Report and transmittals move to TRN.
-- 3) Review period per project: if no reply date is chosen, it is set on submit (submitted date + review days).

-- ===================================================================== 1. review codes AB and E

do $$
declare c name;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.documents'::regclass and contype = 'c'
              and (pg_get_constraintdef(oid) like '%superseded%' or pg_get_constraintdef(oid) like '%review_code%')
  loop
    execute format('alter table public.documents drop constraint %I', c);
  end loop;
end $$;
alter table public.documents add constraint documents_status_check check (status in (
  'draft', 'submitted', 'under_review', 'approved', 'approved_conditional', 'approved_as_noted', 'informed',
  'revise_resubmit', 'rejected', 'replied', 'responded', 'returned', 'on_hold', 'paid', 'closed', 'superseded', 'cancelled'));
alter table public.documents add constraint documents_review_code_check check (review_code in ('A', 'AB', 'B', 'C', 'D', 'E'));

drop index if exists public.documents_open_due_idx;
create index documents_open_due_idx on public.documents (due_date)
  where status not in ('draft', 'closed', 'superseded', 'approved', 'approved_conditional', 'approved_as_noted', 'informed', 'paid', 'cancelled');

insert into public.doc_transitions (review_kind, from_status, to_status, actor) values
  ('submittal',  'submitted',    'approved_conditional', 'reviewer'),
  ('submittal',  'under_review', 'approved_conditional', 'reviewer'),
  ('submittal',  'submitted',    'informed',             'reviewer'),
  ('submittal',  'under_review', 'informed',             'reviewer'),
  ('inspection', 'submitted',    'approved_conditional', 'reviewer'),
  ('inspection', 'under_review', 'approved_conditional', 'reviewer')
on conflict do nothing;

-- ===================================================================== 3. review period per project

alter table public.projects add column if not exists review_days int not null default 14
  check (review_days between 1 and 365);

-- Runs on every status change made by the server functions:
--  * gives AB and E their review code (act_on_document sets A to D itself)
--  * on submit, sets the reply date from the project's review period if none was chosen
--    (not for JAK's internal progress reports, which have their own schedule)
create or replace function public.document_status_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'approved_conditional' then new.review_code := 'AB';
    elsif new.status = 'informed' then new.review_code := 'E';
    end if;
    if old.status = 'draft' and new.status = 'submitted' and new.due_date is null
       and not exists (select 1 from public.doc_types t where t.code = new.doc_type and t.internal_only) then
      select (now() at time zone 'Asia/Riyadh')::date + p.review_days into new.due_date
        from public.projects p where p.id = new.project_id;
    end if;
  end if;
  return new;
end $$;

drop trigger if exists documents_status_effects on public.documents;
create trigger documents_status_effects before update on public.documents
  for each row execute function public.document_status_effects();

-- ===================================================================== 2. document types

-- Transmittals move from TR to TRN. Their stored numbers do not change.
insert into public.doc_types (code, name, family, page, raised_by, review_kind, sort)
values ('TRN', 'Transmittal', 'Submittals', 'requests', 'company', 'submittal', 22)
on conflict (code) do nothing;
update public.documents set doc_type = 'TRN' where doc_type = 'TR';
update public.doc_counters set scope_key = regexp_replace(scope_key, '\|TR(\||$)', '|TRN\1')
 where scope_key ~ '\|TR(\||$)'
   and not exists (select 1 from public.doc_counters x where x.scope_key = regexp_replace(public.doc_counters.scope_key, '\|TR(\||$)', '|TRN\1'));
update public.doc_types set name = 'Test Report', family = 'Submittals', review_kind = 'submittal', sort = 23 where code = 'TR';

insert into public.doc_types (code, name, family, page, raised_by, review_kind, sort) values
  ('SCAR', 'Subcontractor Approval Request',     'Submittals',                    'requests', 'company', 'submittal',   24),
  ('PRG',  'Programme and Schedule',             'Submittals',                    'requests', 'company', 'submittal',   25),
  ('OM',   'Operation and Maintenance Manual',   'Submittals',                    'requests', 'company', 'submittal',   26),
  ('TS',   'Tension Slab',                       'Inspections and site requests', 'requests', 'company', 'inspection',  36),
  ('CPR',  'Concrete Pouring Request',           'Inspections and site requests', 'requests', 'company', 'inspection',  37),
  ('PTW',  'Permit to Work',                     'Inspections and site requests', 'requests', 'company', 'inspection',  38),
  ('OWR',  'Overtime Work Request',              'Inspections and site requests', 'requests', 'company', 'inspection',  39),
  ('TCR',  'Testing and Commissioning Request',  'Inspections and site requests', 'requests', 'company', 'inspection',  40),
  ('HOV',  'Handover Request',                   'Inspections and site requests', 'requests', 'company', 'inspection',  41),
  ('SNG',  'Snag and Handover List',             'Information and instructions',  'requests', 'jak',     'instruction', 45),
  ('EOT',  'Extension of Time Claim',            'Commercial',                    'requests', 'company', 'submittal',   55),
  ('HSE',  'Safety Report',                      'Reports',                       'reports',  'company', 'report',      62),
  ('SOR',  'Site Observation Report',            'Reports',                       'reports',  'jak',     'instruction', 63)
on conflict (code) do nothing;
