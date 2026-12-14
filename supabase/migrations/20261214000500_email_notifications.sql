-- Email notifications.
-- Every bell notice about a document ("waiting for you" or "answered") is also emailed, unless the person
-- turned request emails off. Report reminders (next migration) are always emailed.
-- Emails wait in email_outbox; the "mailer" Edge Function sends them from the JAK Microsoft 365 mailbox.
-- A pg_cron job calls the mailer every minute while something is waiting.

-- ===================================================================== preference

alter table public.profiles add column if not exists email_requests boolean not null default true;

-- Each person switches their own request emails on or off.
create or replace function public.set_email_requests(p_on boolean) returns void
language sql security definer set search_path = public as $$
  update public.profiles set email_requests = coalesce(p_on, true) where id = auth.uid()
$$;
revoke all on function public.set_email_requests(boolean) from anon, public;
grant execute on function public.set_email_requests(boolean) to authenticated;

-- ===================================================================== outbox

create table if not exists public.email_outbox (
  id bigint generated always as identity primary key,
  kind text not null check (kind in ('request', 'reminder')),
  to_user uuid references public.profiles(id) on delete cascade,
  to_email text not null,
  to_name text not null default '',
  subject text not null,
  body text not null default '',
  link text not null default '',           -- path in the app, e.g. /documents/<id>
  created_at timestamptz not null default now(),
  sent_at timestamptz,
  attempts int not null default 0,
  claimed_at timestamptz,                  -- when the mailer last took it
  last_error text
);
create index if not exists email_outbox_waiting_idx on public.email_outbox (created_at) where sent_at is null;

-- Nobody reads the outbox from the website; only the mailer (service role) does.
alter table public.email_outbox enable row level security;
revoke all on public.email_outbox from anon, authenticated;
grant select, update (sent_at, last_error) on public.email_outbox to service_role;

-- The mailer takes up to p_limit waiting emails. A taken email is not taken again for 5 minutes,
-- so two runs never send the same one; a failing email is retried every 5 minutes, 5 times at most.
create or replace function public.claim_emails(p_limit int default 25) returns setof public.email_outbox
language sql security definer set search_path = public as $$
  update public.email_outbox o set attempts = o.attempts + 1, claimed_at = now()
   where o.id in (
     select id from public.email_outbox
      where sent_at is null and attempts < 5 and (claimed_at is null or claimed_at < now() - interval '5 minutes')
      order by created_at limit greatest(1, least(p_limit, 50))
      for update skip locked)
  returning o.*
$$;
revoke all on function public.claim_emails(int) from anon, public, authenticated;
grant execute on function public.claim_emails(int) to service_role;

-- Queue one email for a person (skips inactive people and people without an address).
create or replace function public.queue_email(p_user uuid, p_kind text, p_subject text, p_body text, p_link text) returns void
language sql security definer set search_path = public as $$
  insert into public.email_outbox (kind, to_user, to_email, to_name, subject, body, link)
  select p_kind, p.id, p.email, p.full_name, left(p_subject, 250), left(coalesce(p_body, ''), 2000), coalesce(p_link, '')
    from public.profiles p
   where p.id = p_user and p.active and p.email like '%@%'
     and (p_kind <> 'request' or p.email_requests)
$$;
revoke all on function public.queue_email(uuid, text, text, text, text) from anon, public, authenticated;

-- Every document notice becomes an email too.
create or replace function public.email_notice() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  if new.link like 'document:%' then
    perform public.queue_email(new.user_id, 'request', new.title, new.body, '/documents/' || split_part(new.link, ':', 2));
  end if;
  return new;
end $$;
drop trigger if exists email on public.notices;
create trigger email after insert on public.notices for each row execute function public.email_notice();

-- JAK's own company has no outside users to tell: internal documents (e.g. progress reports)
-- must not notify every JAK member of the project when they are answered.
create or replace function public.notify_company(p_company uuid, p_project uuid, p_title text, p_body text, p_link text) returns void
language sql security definer set search_path = public as $$
  insert into public.notices (user_id, title, body, link)
  select p.id, p_title, p_body, p_link
  from public.profiles p join public.project_members m on m.profile_id = p.id and m.project_id = p_project
  where p.company_id = p_company and p.active and p.id is distinct from auth.uid()
    and exists (select 1 from public.companies c where c.id = p_company and c.kind <> 'internal')
$$;

-- Old sent emails are removed after 90 days.
create or replace function public.prune_email_outbox() returns void
language sql security definer set search_path = public as $$
  delete from public.email_outbox where sent_at < now() - interval '90 days' or (sent_at is null and attempts >= 5 and created_at < now() - interval '30 days')
$$;
revoke all on function public.prune_email_outbox() from anon, public, authenticated;

-- ===================================================================== schedule (pg_cron + pg_net)

create extension if not exists pg_cron;
create extension if not exists pg_net with schema extensions;

-- The mailer only answers calls that carry this secret. It is made here, kept in Vault,
-- and you copy it once into the Edge Function secrets as MAILER_SECRET.
do $$
begin
  if not exists (select 1 from vault.secrets where name = 'mailer_secret') then
    perform vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'mailer_secret', 'flowTracker mailer');
  end if;
end $$;

-- Calls the mailer only when an email is waiting.
create or replace function public.kick_mailer() returns void
language plpgsql security definer set search_path = public as $$
begin
  if exists (select 1 from public.email_outbox where sent_at is null and attempts < 5
               and (claimed_at is null or claimed_at < now() - interval '5 minutes')) then
    perform net.http_post(
      url := 'https://kibabgonkatgrafokjcn.supabase.co/functions/v1/mailer',
      headers := jsonb_build_object('content-type', 'application/json',
        'x-mailer-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'mailer_secret')),
      body := '{}'::jsonb,
      timeout_milliseconds := 20000);
  end if;
end $$;
revoke all on function public.kick_mailer() from anon, public, authenticated;

select cron.unschedule(jobid) from cron.job where jobname in ('flowtracker-mailer', 'flowtracker-email-prune');
select cron.schedule('flowtracker-mailer', '* * * * *', 'select public.kick_mailer()');
select cron.schedule('flowtracker-email-prune', '30 2 * * *', 'select public.prune_email_outbox()');
