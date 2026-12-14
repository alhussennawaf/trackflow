-- 1. One staff role: "engineer" and "employee" had the same rights, so engineers become
--    employees (shown as "Staff" in the app) and the engineer role can no longer be set.
-- 2. Admins can cancel a submitted document, with a reason. It keeps its number, leaves the
--    open lists, can't be revised, and the sender and the company are told.

-- 1 ------------------------------------------------------------------------------------------
update public.profiles set role = 'employee' where role = 'engineer';
alter table public.profiles drop constraint if exists profiles_no_engineer;
alter table public.profiles add constraint profiles_no_engineer check (role <> 'engineer');

-- 2 ------------------------------------------------------------------------------------------
do $$
declare c text;
begin
  for c in select conname from pg_constraint
            where conrelid = 'public.documents'::regclass and contype = 'c'
              and pg_get_constraintdef(oid) like '%superseded%' and pg_get_constraintdef(oid) like '%status%'
  loop
    execute format('alter table public.documents drop constraint %I', c);
  end loop;
end $$;
alter table public.documents add constraint documents_status_check check (status in (
  'draft', 'submitted', 'under_review', 'approved', 'approved_as_noted', 'revise_resubmit', 'rejected',
  'replied', 'responded', 'returned', 'on_hold', 'paid', 'closed', 'superseded', 'cancelled'));

drop index if exists public.documents_open_due_idx;
create index documents_open_due_idx on public.documents (due_date)
  where status not in ('draft', 'closed', 'superseded', 'approved', 'approved_as_noted', 'paid', 'cancelled');

create or replace function public.cancel_document(p_id uuid, p_reason text) returns public.documents
language plpgsql security definer set search_path = public as $$
declare d public.documents;
begin
  if not public.is_admin() then
    raise exception 'Only an administrator can cancel a document' using errcode = '42501';
  end if;
  if coalesce(btrim(p_reason), '') = '' then
    raise exception 'Write the reason for cancelling' using errcode = '22023';
  end if;
  select * into d from public.documents where id = p_id for update;
  if not found then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if d.status in ('draft', 'superseded', 'cancelled') then
    raise exception 'Only a submitted document can be cancelled (this one is %)', d.status using errcode = '22023';
  end if;

  update public.documents set status = 'cancelled' where id = p_id returning * into d;
  insert into public.doc_comments (document_id, author_id, body, internal)
  values (d.id, auth.uid(), 'Cancelled by JAK: ' || btrim(p_reason), false);

  perform public.notify(d.created_by, d.ref || ': cancelled', left(btrim(p_reason), 200), 'document:' || d.id);
  if d.reviewer_id is not null and d.reviewer_id <> d.created_by then
    perform public.notify(d.reviewer_id, d.ref || ': cancelled', left(btrim(p_reason), 200), 'document:' || d.id);
  end if;
  perform public.notify_company(d.company_id, d.project_id, d.ref || ': cancelled', left(btrim(p_reason), 200), 'document:' || d.id);
  return d;
end $$;
revoke all on function public.cancel_document(uuid, text) from anon, public;
grant execute on function public.cancel_document(uuid, text) to authenticated;

-- A cancelled progress report doesn't count as handed in.
create or replace function public.report_status_all()
returns table (project_id uuid, doc_type text, due_day int, due_time time, last_deadline timestamptz,
               next_deadline timestamptz, last_submitted timestamptz, state text, engineers uuid[])
language sql stable security definer set search_path = public as $$
  select s.project_id, s.doc_type, s.due_day, s.due_time, dl.last_deadline, dl.next_deadline, sub.last_at,
         case
           when sub.since_last then 'done'
           when dl.last_deadline > s.created_at and not sub.on_time then 'late'
           when (dl.next_deadline at time zone 'Asia/Riyadh')::date = (now() at time zone 'Asia/Riyadh')::date then 'due_today'
           else 'ok' end,
         coalesce((select array_agg(e.profile_id order by e.created_at) from public.report_engineers e where e.project_id = s.project_id), '{}')
    from public.report_schedules s
    cross join lateral public.report_deadlines(s.doc_type, s.due_day, s.due_time, now()) dl
    cross join lateral (
      select max(d.submitted_at) as last_at,
             coalesce(bool_or(d.submitted_at > dl.last_deadline), false) as since_last,
             coalesce(bool_or(d.submitted_at > coalesce(dl.prev_deadline, '-infinity') and d.submitted_at <= dl.last_deadline), false) as on_time
        from public.documents d
       where d.project_id = s.project_id and d.doc_type = s.doc_type and d.submitted_at is not null
         and d.status <> 'cancelled') sub
$$;
revoke all on function public.report_status_all() from anon, public, authenticated;
