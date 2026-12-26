-- 1) Reference numbers start with the PMO code: PMO-PRO-TYPE-COM-TRD-SUB-LVL-SEQ-REV (e.g. JAK-MLZ-WIR-MEY-ST-SC-GL-012-0).
--    Documents numbered before this change keep their old numbers, and so do their later revisions.
-- 2) Team list: JAK staff added ahead of their first Microsoft sign-in, with name, title, role and projects.

-- ===================================================================== 1. PMO code in reference numbers

alter table public.documents add column if not exists pmo_code text;

-- New drafts take the PMO code (org company code, JAK); new revisions copy it from the first revision.
-- Nobody can change it afterwards.
create or replace function public.set_document_pmo() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if tg_op = 'UPDATE' then
    new.pmo_code := old.pmo_code;
    return new;
  end if;
  if new.root_id is not null then
    select r.pmo_code into new.pmo_code from public.documents r where r.id = new.root_id;
  else
    select s.company_code into new.pmo_code from public.org_settings s where s.id = 'org';
  end if;
  return new;
end $$;

drop trigger if exists documents_pmo on public.documents;
create trigger documents_pmo before insert or update on public.documents
  for each row execute function public.set_document_pmo();

-- concat_ws skips a null PMO code, so older documents keep their numbers.
create or replace function public.build_ref(d public.documents) returns text
language sql stable security definer set search_path = public as $$
  select concat_ws('-', d.pmo_code, p.code, d.doc_type, c.code, d.trade_code, d.sub_trade_code, d.level_code, lpad(d.seq::text, 3, '0'), d.revision::text)
  from public.projects p, public.companies c where p.id = d.project_id and c.id = d.company_id
$$;

-- ===================================================================== 2. Team list

create table if not exists public.staff_roster (
  email text primary key check (email = lower(email) and email like '%@%'),
  full_name text not null check (trim(full_name) <> ''),
  title text not null default '',
  role text not null default 'employee' check (role in ('admin', 'manager', 'employee', 'accountant')),
  project_ids uuid[] not null default '{}',
  added_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.staff_roster enable row level security;
drop policy if exists "managers read" on public.staff_roster;
create policy "managers read" on public.staff_roster for select to authenticated using (public.is_manager());
drop policy if exists "admins write" on public.staff_roster;
create policy "admins write" on public.staff_roster for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- First sign-in: staff on the Team list get their listed name, title, role and projects.
create or replace function public.handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
declare
  s public.org_settings;
  jak uuid;
  inv public.invitations;
  rs public.staff_roster;
  em text := lower(coalesce(new.email, ''));
  provider text := coalesce(new.raw_app_meta_data ->> 'provider', '');
  nm text := coalesce(new.raw_user_meta_data ->> 'full_name', new.raw_user_meta_data ->> 'name', split_part(em, '@', 1));
begin
  select * into s from public.org_settings where id = 'org';
  select id into jak from public.companies where kind = 'internal' order by created_at limit 1;
  if jak is null then
    insert into public.companies (code, name, kind) values (s.company_code, s.company_name, 'internal') returning id into jak;
  end if;

  if not exists (select 1 from public.profiles) then
    insert into public.profiles (id, kind, company_id, role, full_name, email) values (new.id, 'internal', jak, 'admin', nm, em);
    return new;
  end if;

  if split_part(em, '@', 2) = s.staff_email_domain and provider = 'azure' then
    select * into rs from public.staff_roster where email = em;
    if found then
      insert into public.profiles (id, kind, company_id, role, full_name, email, title)
      values (new.id, 'internal', jak, rs.role, rs.full_name, em, rs.title);
      insert into public.project_members (project_id, profile_id, added_by)
      select pid, new.id, rs.added_by from unnest(rs.project_ids) pid
       where exists (select 1 from public.projects p where p.id = pid)
      on conflict do nothing;
    else
      insert into public.profiles (id, kind, company_id, role, full_name, email) values (new.id, 'internal', jak, 'employee', nm, em);
    end if;
    return new;
  end if;

  select * into inv from public.invitations
   where email = em and accepted_at is null and not revoked and access_ends_on >= current_date
   order by created_at desc limit 1;
  if found then
    insert into public.profiles (id, kind, company_id, role, full_name, email, access_ends_on)
    values (new.id, 'external', inv.company_id, 'external', coalesce(nullif(inv.full_name, ''), nm), em, inv.access_ends_on);
    insert into public.project_members (project_id, profile_id, added_by)
    select unnest(inv.project_ids), new.id, inv.invited_by on conflict do nothing;
    update public.invitations set accepted_at = now() where id = inv.id;
    return new;
  end if;

  raise exception 'This email has no access to JAK - flowTracker. Ask your JAK project manager for an invitation.'
    using errcode = '42501';
end $$;

-- The JAK team (26 Dec 2026). Staff who have already signed in keep their current role.
insert into public.staff_roster (email, full_name, title, role) values
  ('alnajem@jadahalkhozama.com',  'Eng. Ahmed Alnajem',   'CEO',      'admin'),
  ('meshkel@jadahalkhozama.com',  'Eng. Meshkel Aziz',    '',         'employee'),
  ('m.hegab@jadahalkhozama.com',  'Eng. Mohamed Hegab',   '',         'employee'),
  ('hashem@jadahalkhozama.com',   'Eng. Hashim Kamal',    '',         'employee'),
  ('hamad@jadahalkhozama.com',    'Eng. Hamad Salaheldin','',         'employee'),
  ('hazem@jadahalkhozama.com',    'Eng. Hazem Ali',       '',         'employee'),
  ('razin@jadahalkhozama.com',    'Eng. Razin Ahmed',     '',         'employee'),
  ('inzmam@jadahalkhozama.com',   'Eng. Inzamam Masood',  '',         'employee'),
  ('kamran@jadahalkhozama.com',   'Muhammad Kamran',      '',         'employee'),
  ('alsakran@jadahalkhozama.com', 'Abdullah Alsakran',    '',         'employee'),
  ('alruways@jadahalkhozama.com', 'Eng. Ali Alruways',    '',         'employee')
on conflict (email) do nothing;
