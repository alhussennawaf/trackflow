-- 27 Dec 2026
-- 1) JAK logs a contractor's submittal on their behalf: who at the contractor submitted it, and when it was received
--    (can be earlier than today). The received date becomes the submitted date, and the reply date counts from it.
-- 2) Project dashboard: a timeline of milestones, and planned vs actual progress (%) that managers update.

-- ===================================================================== 1. logged on behalf of a contractor

alter table public.documents add column if not exists submitted_by_name text not null default '';
alter table public.documents add column if not exists received_at timestamptz;

-- Only JAK staff may fill these in (contractors can't), and the received date can't be in the future.
create or replace function public.guard_logged_submittal() returns trigger language plpgsql as $$
begin
  new.submitted_by_name := left(trim(coalesce(new.submitted_by_name, '')), 120);
  if current_user not in ('authenticated', 'anon') then return new; end if;
  if public.is_external() then
    new.submitted_by_name := case when tg_op = 'UPDATE' then old.submitted_by_name else '' end;
    new.received_at := case when tg_op = 'UPDATE' then old.received_at else null end;
  end if;
  if new.received_at is not null and new.received_at > now() + interval '5 minutes' then
    raise exception 'The received date cannot be in the future' using errcode = '23514';
  end if;
  return new;
end $$;

drop trigger if exists guard_logged on public.documents;
create trigger guard_logged before insert or update on public.documents
  for each row execute function public.guard_logged_submittal();

-- Status effects (replaces the 26 Dec version): AB and E codes; on submit, a received date becomes the
-- submitted date, and the reply date is set from the project's review period counted from that date.
create or replace function public.document_status_effects() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.status is distinct from old.status then
    if new.status = 'approved_conditional' then new.review_code := 'AB';
    elsif new.status = 'informed' then new.review_code := 'E';
    end if;
    if old.status = 'draft' and new.status = 'submitted' then
      if new.received_at is not null and new.received_at < coalesce(new.submitted_at, now()) then
        new.submitted_at := new.received_at;
      end if;
      if new.due_date is null
         and not exists (select 1 from public.doc_types t where t.code = new.doc_type and t.internal_only) then
        select (coalesce(new.received_at, now()) at time zone 'Asia/Riyadh')::date + p.review_days into new.due_date
          from public.projects p where p.id = new.project_id;
      end if;
    end if;
  end if;
  return new;
end $$;

-- ===================================================================== 2. project timeline and progress

create table if not exists public.project_milestones (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  name text not null check (trim(name) <> ''),
  planned_start date not null,
  planned_end date not null,
  actual_start date,
  actual_end date,
  progress int not null default 0 check (progress between 0 and 100),
  sort int not null default 0,
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  check (planned_end >= planned_start),
  check (actual_end is null or actual_start is null or actual_end >= actual_start)
);
create index if not exists project_milestones_project_idx on public.project_milestones (project_id, sort, planned_start);

create table if not exists public.project_progress (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects(id) on delete cascade,
  as_of date not null,
  planned_pct numeric(5, 2) not null check (planned_pct between 0 and 100),
  actual_pct numeric(5, 2) not null check (actual_pct between 0 and 100),
  note text not null default '',
  created_by uuid references public.profiles(id) default auth.uid(),
  created_at timestamptz not null default now(),
  unique (project_id, as_of)
);

alter table public.project_milestones enable row level security;
alter table public.project_progress enable row level security;

drop policy if exists "staff read" on public.project_milestones;
create policy "staff read" on public.project_milestones for select to authenticated using (public.is_internal() and public.can_see_project(project_id));
drop policy if exists "managers write" on public.project_milestones;
create policy "managers write" on public.project_milestones for all to authenticated
  using (public.is_manager() and public.can_see_project(project_id)) with check (public.is_manager() and public.can_see_project(project_id));

drop policy if exists "staff read" on public.project_progress;
create policy "staff read" on public.project_progress for select to authenticated using (public.is_internal() and public.can_see_project(project_id));
drop policy if exists "managers write" on public.project_progress;
create policy "managers write" on public.project_progress for all to authenticated
  using (public.is_manager() and public.can_see_project(project_id)) with check (public.is_manager() and public.can_see_project(project_id));

-- tables made after the first setup need their own grant (row rules above still decide who sees what)
grant select, insert, update, delete on public.project_milestones, public.project_progress to authenticated;
