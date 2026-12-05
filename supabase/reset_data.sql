-- JAK - flowTracker: reset to a clean start.
-- PERMANENTLY deletes all projects, outside companies, outside users and their logins, invitations,
-- documents, comments, file records, tasks, risks, notifications, numbering counters and the audit log.
-- Keeps: JAK staff accounts and their roles, the JAK company, company settings,
-- document types and workflows, trades, sub-trades and the standard levels.
-- Not undoable. Run it in the Supabase SQL Editor; it runs all-or-nothing.
-- Uploaded files themselves are not removed here: empty the "files" bucket in Storage afterwards.

begin;

truncate public.doc_comments, public.doc_links, public.files, public.tasks, public.risks, public.notices,
         public.invitations, public.project_members, public.doc_counters, public.documents;

delete from public.levels where project_id is not null;   -- project-specific areas
delete from public.projects;

-- outside users: removing the login removes their profile too
delete from auth.users where id in (select id from public.profiles where kind = 'external');
delete from public.companies where kind <> 'internal';

truncate public.audit_log;   -- also clears the entries the deletes above just wrote

commit;

-- what is left
select (select count(*) from public.projects) as projects,
       (select count(*) from public.companies) as companies,
       (select count(*) from public.profiles where kind = 'internal') as jak_staff,
       (select count(*) from public.profiles where kind = 'external') as outside_users,
       (select count(*) from public.documents) as documents;
