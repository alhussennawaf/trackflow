-- Progress reports are internal (JAK to JAK) and follow a per-project policy:
--   * managers choose which reports each project needs and when they are due (report_schedules)
--   * one or more JAK engineers are responsible for a project's reports (report_engineers)
--   * the responsible engineers get a bell notice and an email on the due day if nothing is in yet,
--     and every working day once a report is late, until one is submitted
--   * a project manager reviews submitted reports (the normal "report" workflow).
-- Times are Saudi time (Asia/Riyadh); the working week is Sunday to Thursday.

-- ===================================================================== internal-only types

alter table public.doc_types add column if not exists internal_only boolean not null default false;
update public.doc_types set internal_only = true where code in ('DPR', 'WPR', 'MPR', 'QPR', 'YPR');

-- Internal-only documents belong to JAK's own company and can't be made by outside users.
create or replace function public.guard_internal_only() returns trigger language plpgsql as $$
begin
  if not exists (select 1 from public.doc_types t where t.code = new.doc_type and t.internal_only) then return new; end if;
  if public.is_external() then
    raise exception '% documents are internal to JAK', new.doc_type using errcode = '42501';
  end if;
  if not exists (select 1 from public.companies c where c.id = new.company_id and c.kind = 'internal') then
    new.company_id := (select id from public.companies where kind = 'internal' order by code limit 1);
  end if;
  new.issued_by_jak := false;
  return new;
end $$;
drop trigger if exists guard_internal_only on public.documents;
create trigger guard_internal_only before insert or update on public.documents
  for each row execute function public.guard_internal_only();

-- ===================================================================== policy tables

create table if not exists public.report_schedules (
  project_id uuid not null references public.projects(id) on delete cascade,
  doc_type text not null references public.doc_types(code),
  -- WPR: weekday 0 (Sunday) to 6; MPR/QPR/YPR: day of the month 1-28 (QPR in Jan/Apr/Jul/Oct, YPR in January); DPR: unused
  due_day int not null default 1,
  due_time time not null default '10:00',
  created_by uuid default auth.uid() references public.profiles(id) on delete set null,
  created_at timestamptz not null default now(),
  primary key (project_id, doc_type),
  check (doc_type in ('DPR', 'WPR', 'MPR', 'QPR', 'YPR')),
  check (doc_type = 'DPR' or (doc_type = 'WPR' and due_day between 0 and 6) or (doc_type <> 'WPR' and due_day between 1 and 28))
);

create table if not exists public.report_engineers (
  project_id uuid not null references public.projects(id) on delete cascade,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (project_id, profile_id)
);

alter table public.report_schedules enable row level security;
alter table public.report_engineers enable row level security;

create policy "staff read" on public.report_schedules for select to authenticated
  using (public.is_internal() and public.can_see_project(project_id));
create policy "managers add" on public.report_schedules for insert to authenticated
  with check (public.is_manager() and public.can_see_project(project_id));
create policy "managers change" on public.report_schedules for update to authenticated
  using (public.is_manager() and public.can_see_project(project_id))
  with check (public.is_manager() and public.can_see_project(project_id));
create policy "managers remove" on public.report_schedules for delete to authenticated
  using (public.is_manager() and public.can_see_project(project_id));
grant select, insert, delete on public.report_schedules to authenticated;
grant update (due_day, due_time) on public.report_schedules to authenticated;

create policy "staff read" on public.report_engineers for select to authenticated
  using (public.is_internal() and public.can_see_project(project_id));
create policy "managers add" on public.report_engineers for insert to authenticated
  with check (public.is_manager() and public.can_see_project(project_id)
    and exists (select 1 from public.profiles p where p.id = profile_id and p.kind = 'internal' and p.active));
create policy "managers remove" on public.report_engineers for delete to authenticated
  using (public.is_manager() and public.can_see_project(project_id));
grant select, insert, delete on public.report_engineers to authenticated;

drop trigger if exists audit on public.report_schedules;
create trigger audit after insert or update or delete on public.report_schedules for each row execute function public.audit();
drop trigger if exists audit on public.report_engineers;
create trigger audit after insert or update or delete on public.report_engineers for each row execute function public.audit();

-- ===================================================================== deadlines

-- Is a report of this kind due on day d?
create or replace function public.report_due_on(p_type text, p_day int, d date) returns boolean
language sql immutable as $$
  select case p_type
    when 'DPR' then extract(isodow from d) not in (5, 6)          -- every working day (not Friday or Saturday)
    when 'WPR' then extract(dow from d) = p_day                   -- weekly, on the chosen weekday
    when 'MPR' then extract(day from d) = p_day                   -- monthly, on the chosen day
    when 'QPR' then extract(day from d) = p_day and extract(month from d) in (1, 4, 7, 10)
    when 'YPR' then extract(day from d) = p_day and extract(month from d) = 1
    else false end
$$;

-- The two deadlines before p_at and the next one after it.
-- One report is needed between two deadlines: it is on time if submitted after the previous deadline and by this one.
create or replace function public.report_deadlines(p_type text, p_day int, p_time time, p_at timestamptz,
  out prev_deadline timestamptz, out last_deadline timestamptz, out next_deadline timestamptz)
language sql stable as $$
  with c as (
    select (d + p_time) at time zone 'Asia/Riyadh' as x
      from generate_series(-800, 400) i
      cross join lateral (select (p_at at time zone 'Asia/Riyadh')::date + i as d) dd
     where public.report_due_on(p_type, p_day, d))
  select (select x from c where x <= p_at order by x desc offset 1 limit 1),
         (select max(x) from c where x <= p_at),
         (select min(x) from c where x > p_at)
$$;

-- Where every required report stands now. state:
--   late       the last deadline passed with no report, and none has come in since
--   due_today  the next deadline is today and nothing is in for it yet
--   done       a report is in for the current period
--   ok         the last one was on time; the next isn't due today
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
       where d.project_id = s.project_id and d.doc_type = s.doc_type and d.submitted_at is not null) sub
$$;
revoke all on function public.report_status_all() from anon, public, authenticated;

-- The same for the website: JAK staff, projects they can see.
create or replace function public.report_status(p_project uuid default null)
returns table (project_id uuid, doc_type text, due_day int, due_time time, last_deadline timestamptz,
               next_deadline timestamptz, last_submitted timestamptz, state text, engineers uuid[])
language sql stable security definer set search_path = public as $$
  select r.* from public.report_status_all() r
   where public.is_internal() and public.can_see_project(r.project_id) and (p_project is null or r.project_id = p_project)
$$;
revoke all on function public.report_status(uuid) from anon, public;
grant execute on function public.report_status(uuid) to authenticated;

-- ===================================================================== reminders

create table if not exists public.report_reminders (
  project_id uuid not null references public.projects(id) on delete cascade,
  doc_type text not null,
  profile_id uuid not null references public.profiles(id) on delete cascade,
  kind text not null check (kind in ('due_today', 'late')),
  sent_on date not null,
  primary key (project_id, doc_type, profile_id, kind, sent_on)
);
alter table public.report_reminders enable row level security;
revoke all on public.report_reminders from anon, authenticated;

-- Runs every hour; from 08:00 Saudi time on working days it reminds each responsible engineer once a day.
create or replace function public.send_report_reminders() returns int
language plpgsql security definer set search_path = public as $$
declare
  here timestamp := now() at time zone 'Asia/Riyadh';
  r record;
  who uuid;
  name text;
  title text;
  body text;
  n int := 0;
begin
  if extract(hour from here) < 8 or extract(isodow from here) in (5, 6) then return 0; end if;
  for r in select s.*, p.code as project_code, t.name as type_name
             from public.report_status_all() s
             join public.projects p on p.id = s.project_id and p.status = 'active'
             join public.doc_types t on t.code = s.doc_type
            where s.state in ('late', 'due_today') loop
    foreach who in array r.engineers loop
      insert into public.report_reminders (project_id, doc_type, profile_id, kind, sent_on)
      values (r.project_id, r.doc_type, who, r.state, here::date)
      on conflict do nothing;
      if found then
        name := r.project_code || ' ' || r.type_name;
        if r.state = 'late' then
          title := 'Late: ' || name;
          body := 'It was due ' || to_char(r.last_deadline at time zone 'Asia/Riyadh', 'Dy DD Mon, HH24:MI')
                  || '. Please submit it in flowTracker.';
        else
          title := 'Due today: ' || name;
          body := 'Due by ' || to_char(r.next_deadline at time zone 'Asia/Riyadh', 'HH24:MI') || ' today.';
        end if;
        insert into public.notices (user_id, title, body, link)
        values (who, title, body, 'reports:' || r.project_id || ':' || r.doc_type);
        perform public.queue_email(who, 'reminder', title, body, '/reports?project=' || r.project_id || '&type=' || r.doc_type || '&status=all');
        n := n + 1;
      end if;
    end loop;
  end loop;
  delete from public.report_reminders where sent_on < here::date - 60;
  return n;
end $$;
revoke all on function public.send_report_reminders() from anon, public, authenticated;

select cron.unschedule(jobid) from cron.job where jobname = 'flowtracker-report-reminders';
select cron.schedule('flowtracker-report-reminders', '5 * * * *', 'select public.send_report_reminders()');
