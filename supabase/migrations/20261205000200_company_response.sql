-- JAK - flowTracker backend, part 6: the company's response gets its own place, and JAK can return it.
-- company_response holds the company's latest answer (NCRs, instructions, documents JAK sent);
-- when the company answers again, the earlier answer is kept as a comment.
-- Instructions and documents JAK sent can now be returned to the company, like NCRs.

alter table public.documents add column company_response text not null default '';
alter table public.documents add column responded_by uuid references public.profiles(id);
alter table public.documents add column responded_at timestamptz;

insert into public.doc_transitions (review_kind, from_status, to_status, actor) values
  ('instruction', 'responded', 'returned', 'reviewer'),
  ('instruction', 'returned', 'responded', 'company'),
  ('instruction', 'returned', 'closed', 'reviewer')
on conflict do nothing;

-- Direct writes from the app can't set the direction freely (part 5) or the response at all.
create or replace function public.guard_document_direction() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if tg_op = 'INSERT' then
    new.company_response := ''; new.responded_by := null; new.responded_at := null;
  else
    new.company_response := old.company_response; new.responded_by := old.responded_by; new.responded_at := old.responded_at;
  end if;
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
  elsif tr.actor <> 'company' then
    -- "start review": no reply
    update public.documents set status = p_to where id = p_id returning * into d;
    if coalesce(p_reply, '') <> '' then
      insert into public.doc_comments (document_id, author_id, body, internal) values (d.id, auth.uid(), p_reply, false);
    end if;
  else
    -- the company answers: keep its latest answer on the document, earlier ones as comments
    if d.company_response <> '' then
      insert into public.doc_comments (document_id, author_id, body, internal, created_at)
      values (d.id, coalesce(d.responded_by, auth.uid()), 'Earlier response: ' || d.company_response, false, coalesce(d.responded_at, now()));
    end if;
    update public.documents
       set status = p_to, company_response = coalesce(p_reply, ''), responded_by = auth.uid(), responded_at = now()
     where id = p_id returning * into d;
    perform public.notify(d.reviewer_id, d.ref || ': company responded', left(coalesce(p_reply, ''), 200), 'document:' || d.id);
  end if;
  return d;
end $$;
