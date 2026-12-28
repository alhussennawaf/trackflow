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
  employee_no text unique check (employee_no ~ '^JAK-EMP-[0-9]{3}$'),
  project_ids uuid[] not null default '{}',
  added_by uuid references public.profiles(id),
  created_at timestamptz not null default now()
);
alter table public.staff_roster enable row level security;
drop policy if exists "managers read" on public.staff_roster;
create policy "managers read" on public.staff_roster for select to authenticated using (public.is_manager());
drop policy if exists "admins write" on public.staff_roster;
create policy "admins write" on public.staff_roster for all to authenticated using (public.is_admin()) with check (public.is_admin());

-- Employee numbers (JAK-EMP-001 ...) are permanent: once set they can never be changed or given to someone else.
alter table public.staff_roster add column if not exists employee_no text unique check (employee_no ~ '^JAK-EMP-[0-9]{3}$');
alter table public.profiles add column if not exists employee_no text unique check (employee_no ~ '^JAK-EMP-[0-9]{3}$');

create or replace function public.keep_employee_no() returns trigger language plpgsql as $$
begin
  if old.employee_no is not null and new.employee_no is distinct from old.employee_no then
    raise exception 'Employee number % is permanent and cannot be changed', old.employee_no using errcode = '42501';
  end if;
  return new;
end $$;
drop trigger if exists roster_keep_employee_no on public.staff_roster;
create trigger roster_keep_employee_no before update on public.staff_roster for each row execute function public.keep_employee_no();
drop trigger if exists profiles_keep_employee_no on public.profiles;
create trigger profiles_keep_employee_no before update on public.profiles for each row execute function public.keep_employee_no();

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
      insert into public.profiles (id, kind, company_id, role, full_name, email, title, employee_no)
      values (new.id, 'internal', jak, rs.role, rs.full_name, em, rs.title, rs.employee_no);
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

-- The JAK team (26 Dec 2026), with their permanent employee numbers and titles.
-- Staff who have already signed in keep their current role.
insert into public.staff_roster (email, full_name, employee_no, title, role) values
  ('alnajem@jadahalkhozama.com',  'Eng. Ahmed Alnajem',    'JAK-EMP-001', 'CEO',                                       'admin'),
  ('alruways@jadahalkhozama.com', 'Eng. Ali Alruways',     'JAK-EMP-002', 'Procurement Manager',                       'employee'),
  ('kamran@jadahalkhozama.com',   'Muhammad Kamran',       'JAK-EMP-005', 'Project Secretary',                         'employee'),
  ('meshkel@jadahalkhozama.com',  'Eng. Meshkel Aziz',     'JAK-EMP-006', 'Civil Engineer',                            'employee'),
  ('hamad@jadahalkhozama.com',    'Eng. Hamad Salaheldin', 'JAK-EMP-007', 'Project Manager',                           'employee'),
  ('hashem@jadahalkhozama.com',   'Eng. Hashim Kamal',     'JAK-EMP-009', 'Architect',                                 'employee'),
  ('razin@jadahalkhozama.com',    'Eng. Razin Ahmed',      'JAK-EMP-014', 'Project Engineer',                          'employee'),
  ('alsakran@jadahalkhozama.com', 'Abdullah Alsakran',     'JAK-EMP-016', 'Project Coordinator',                       'employee'),
  ('inzmam@jadahalkhozama.com',   'Eng. Inzamam Masood',   'JAK-EMP-018', 'Project Coordinator & Document Controller', 'employee'),
  ('it@jadahalkhozama.com',       'Nawaf Alhassen',        'JAK-EMP-019', 'IT',                                        'admin'),
  ('m.hegab@jadahalkhozama.com',  'Eng. Mohamed Hegab',    'JAK-EMP-020', 'Project Management Director',               'employee'),
  ('hazem@jadahalkhozama.com',    'Eng. Hazem Ali',        null,          '',                                          'employee')
on conflict (email) do update set employee_no = coalesce(public.staff_roster.employee_no, excluded.employee_no),
                                  title = excluded.title;

-- Staff who already signed in get their Team list name, title and employee number too (their role stays as it is).
update public.profiles p
   set full_name = r.full_name,
       title = r.title,
       employee_no = coalesce(p.employee_no, r.employee_no)
  from public.staff_roster r
 where lower(p.email) = r.email and p.kind = 'internal'
   and (p.full_name is distinct from r.full_name or p.title is distinct from r.title or p.employee_no is null);

-- tables made after the first setup need their own grant (row rules above still decide who sees what)
grant select, insert, update, delete on public.staff_roster to authenticated;
