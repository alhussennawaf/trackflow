-- JAK - flowTracker backend, part 5: JAK can also send company document types (RFI, submittals, reports…) to a company.
-- A document type raised by companies may allow JAK staff to issue it the other way round.
-- Such a document is marked issued_by_jak and follows the type's jak_review_kind workflow:
-- 'instruction' (the company responds, JAK closes).

alter table public.doc_types add column jak_review_kind text
  check (jak_review_kind in ('submittal', 'inspection', 'reply', 'report', 'instruction', 'ncr', 'invoice'));
alter table public.documents add column issued_by_jak boolean not null default false;

-- every company type except inspections and money documents, which JAK never sends to a company
update public.doc_types set jak_review_kind = 'instruction'
 where raised_by = 'company' and review_kind not in ('inspection', 'invoice');

-- Issued by JAK: either the type is always JAK's, or this document was sent by JAK.
create function public.doc_from_jak(d public.documents) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select t.raised_by = 'jak' or d.issued_by_jak from public.doc_types t where t.code = d.doc_type), false)
$$;

-- The workflow this document follows.
create function public.doc_kind_of(d public.documents) returns text
language sql stable security definer set search_path = public as $$
  select case when d.issued_by_jak and t.jak_review_kind is not null then t.jak_review_kind else t.review_kind end
  from public.doc_types t where t.code = d.doc_type
$$;

-- Only JAK staff choose the direction, only for types that allow it, and only while the number isn't given.
create function public.guard_document_direction() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'UPDATE' and (old.seq is not null or public.is_external()) then
    new.issued_by_jak := old.issued_by_jak;
    return new;
  end if;
  if public.is_external() then new.issued_by_jak := false; end if;
  if new.issued_by_jak and not exists (
       select 1 from public.doc_types t where t.code = new.doc_type and t.raised_by = 'company' and t.jak_review_kind is not null) then
    new.issued_by_jak := false;
  end if;
  return new;
end $$;
-- runs after the "guard" trigger (triggers fire in name order)
create trigger guard_direction before insert or update on public.documents
  for each row execute function public.guard_document_direction();

create or replace function public.submit_document(p_id uuid) returns public.documents
language plpgsql security definer set search_path = public as $$
declare
  d public.documents;
  t public.doc_types;
  s public.org_settings;
  k text;
  n int;
  from_jak boolean;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or not public.can_see_document(p_id) then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if d.status <> 'draft' then raise exception 'Only drafts can be submitted' using errcode = '22023'; end if;
  if d.created_by <> auth.uid() and not public.is_manager() then
    raise exception 'Only the author or a manager can submit this draft' using errcode = '42501';
  end if;
  select * into t from public.doc_types where code = d.doc_type;
  from_jak := public.doc_from_jak(d);
  if public.is_external() and from_jak then
    raise exception '% documents are issued by JAK', d.doc_type using errcode = '42501';
  end if;
  if d.issued_by_jak and exists (select 1 from public.companies where id = d.company_id and kind = 'internal') then
    raise exception 'Choose the company this % is sent to', d.doc_type using errcode = '23514';
  end if;
  if coalesce(trim(d.title), '') = '' then raise exception 'Add a title before submitting' using errcode = '23514'; end if;
  if d.trade_code is null or d.sub_trade_code is null then raise exception 'Choose a trade and sub-trade' using errcode = '23514'; end if;
  if d.level_code is null or not exists (
       select 1 from public.levels l where l.code = d.level_code and l.active and (l.project_id is null or l.project_id = d.project_id)) then
    raise exception 'Choose a valid level or area' using errcode = '23514';
  end if;
  if public.doc_kind_of(d) = 'invoice' and d.amount is null then raise exception 'Enter the amount' using errcode = '23514'; end if;

  if d.seq is null then
    select * into s from public.org_settings where id = 'org';
    k := case s.sequence_scope
           when 'type' then concat_ws('|', d.project_id, d.doc_type)
           else concat_ws('|', d.project_id, d.doc_type, d.company_id, d.trade_code, d.sub_trade_code, d.level_code) end;
    insert into public.doc_counters (scope_key, last_seq) values (k, 1)
      on conflict (scope_key) do update set last_seq = public.doc_counters.last_seq + 1
      returning last_seq into n;
    d.seq := n;
  end if;
  d.ref := public.build_ref(d);
  -- JAK-issued documents are followed up by whoever issued them unless a reviewer is set
  if from_jak and d.reviewer_id is null and public.is_internal() then d.reviewer_id := d.created_by; end if;

  update public.documents
     set seq = d.seq, ref = d.ref, status = 'submitted', submitted_at = now(), reviewer_id = d.reviewer_id,
         root_id = coalesce(root_id, id)
   where id = p_id returning * into d;
  -- the previous revision is replaced once the new one is submitted
  update public.documents set status = 'superseded'
   where root_id = d.root_id and id <> d.id and revision < d.revision and status <> 'superseded';

  if from_jak then
    perform public.notify_company(d.company_id, d.project_id, d.ref || ' issued to your company', d.title, 'document:' || d.id);
  elsif d.reviewer_id is not null then
    perform public.notify(d.reviewer_id, d.ref || ' submitted for your review', d.title, 'document:' || d.id);
  else
    insert into public.notices (user_id, title, body, link)
    select p.id, d.ref || ' needs a reviewer', d.title, 'document:' || d.id
      from public.profiles p join public.project_members m on m.profile_id = p.id and m.project_id = d.project_id
     where p.kind = 'internal' and p.role in ('admin', 'manager') and p.active and p.id <> auth.uid();
  end if;
  return d;
end $$;

create or replace function public.act_on_document(p_id uuid, p_to text, p_reply text default '') returns public.documents
language plpgsql security definer set search_path = public as $$
declare
  d public.documents;
  tr public.doc_transitions;
  kind text;
begin
  select * into d from public.documents where id = p_id for update;
  if not found or not public.can_see_document(p_id) then raise exception 'Document not found' using errcode = 'P0002'; end if;
  kind := public.doc_kind_of(d);
  select * into tr from public.doc_transitions where review_kind = kind and from_status = d.status and to_status = p_to;
  if not found then
    raise exception 'A % document cannot go from % to %', d.doc_type, d.status, p_to using errcode = '22023';
  end if;
  if not public.doc_actor_ok(d, tr.actor) then
    raise exception 'You are not allowed to make this change' using errcode = '42501';
  end if;

  if tr.actor = 'reviewer' and p_to <> 'under_review' then
    update public.documents
       set status = p_to,
           review_code = case p_to when 'approved' then 'A' when 'approved_as_noted' then 'B'
                                   when 'revise_resubmit' then 'C' when 'rejected' then 'D' else review_code end,
           official_reply = case when coalesce(p_reply, '') <> '' then p_reply else official_reply end,
           replied_by = auth.uid(), replied_at = now()
     where id = p_id returning * into d;
    perform public.notify_company(d.company_id, d.project_id, d.ref || ': ' || replace(p_to, '_', ' '), left(coalesce(p_reply, ''), 200), 'document:' || d.id);
    perform public.notify(d.created_by, d.ref || ': ' || replace(p_to, '_', ' '), left(coalesce(p_reply, ''), 200), 'document:' || d.id);
  elsif tr.actor = 'finance' then
    update public.documents set status = p_to, paid_on = case when p_to = 'paid' then current_date else paid_on end,
           payment_ref = case when p_to = 'paid' then coalesce(p_reply, '') else payment_ref end
     where id = p_id returning * into d;
    perform public.notify_company(d.company_id, d.project_id, d.ref || ': ' || replace(p_to, '_', ' '), '', 'document:' || d.id);
  else
    update public.documents set status = p_to where id = p_id returning * into d;
    if coalesce(p_reply, '') <> '' then
      insert into public.doc_comments (document_id, author_id, body, internal) values (d.id, auth.uid(), p_reply, false);
    end if;
    if tr.actor = 'company' then
      perform public.notify(d.reviewer_id, d.ref || ': company responded', left(coalesce(p_reply, ''), 200), 'document:' || d.id);
    end if;
  end if;
  return d;
end $$;

create or replace function public.new_revision(p_id uuid) returns public.documents
language plpgsql security definer set search_path = public as $$
declare d public.documents; nd public.documents; nxt int;
begin
  select * into d from public.documents where id = p_id;
  if not found or not public.can_see_document(p_id) then raise exception 'Document not found' using errcode = 'P0002'; end if;
  if not exists (select 1 from public.doc_revisable where review_kind = public.doc_kind_of(d) and status = d.status) then
    raise exception 'A new revision is only possible after the document is sent back' using errcode = '22023';
  end if;
  if not (public.doc_actor_ok(d, 'company') or (public.is_internal() and public.can_see_project(d.project_id))) then
    raise exception 'You are not allowed to revise this document' using errcode = '42501';
  end if;
  if exists (select 1 from public.documents where root_id = d.root_id and status = 'draft') then
    raise exception 'A draft revision already exists' using errcode = '22023';
  end if;
  select max(revision) + 1 into nxt from public.documents where root_id = d.root_id;
  insert into public.documents (project_id, doc_type, company_id, trade_code, sub_trade_code, level_code, seq, revision,
                                root_id, title, description, fields, status, due_date, reviewer_id, amount, issued_by_jak, created_by)
  values (d.project_id, d.doc_type, d.company_id, d.trade_code, d.sub_trade_code, d.level_code, d.seq, nxt,
          d.root_id, d.title, d.description, d.fields, 'draft', null, d.reviewer_id, d.amount, d.issued_by_jak, auth.uid())
  returning * into nd;
  insert into public.doc_links (from_id, to_id, kind, created_by) values (nd.id, d.id, 'replaces', auth.uid());
  return nd;
end $$;

-- the company may attach files when it is their turn, following this document's own workflow
drop policy "attach" on public.files;
create policy "attach" on public.files for insert to authenticated with check (
  case
    -- documents: the author while it is a draft, JAK staff any time, the company when it is their turn to act
    when document_id is not null then public.can_see_document(document_id) and (
      public.is_internal()
      or exists (select 1 from public.documents d where d.id = document_id and (
           (d.status = 'draft' and d.created_by = auth.uid())
           or exists (select 1 from public.doc_transitions t
                       where t.review_kind = public.doc_kind_of(d) and t.from_status = d.status and t.actor = 'company'))))
    when company_id is not null then public.is_internal() or (public.is_external() and company_id = public.my_company())
    when project_id is not null then public.is_internal() and public.can_see_project(project_id)
    else false end);

revoke all on function public.doc_from_jak(public.documents), public.doc_kind_of(public.documents) from anon, public;
grant execute on function public.doc_from_jak(public.documents), public.doc_kind_of(public.documents) to authenticated;
