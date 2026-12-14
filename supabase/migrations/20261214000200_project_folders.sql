-- JAK - flowTracker backend, part 9: nested project folders.
-- A project file's folder is a path such as 'Drawings/Schematic Design - SD/AMEC'.
-- project_folders keeps folders JAK staff create, so a folder exists (and shows) before its first file.
-- Contractors only see the folders that hold files shared with them; this table stays JAK-only.

create table public.project_folders (
  id uuid primary key default gen_random_uuid(),
  project_id uuid not null references public.projects (id) on delete cascade,
  path text not null check (
    length(path) <= 400
    and path ~ '^[^/]+(/[^/]+)*$'                 -- names separated by '/', none empty
    and path !~ '(^|/)\s|\s($|/)'                  -- no spaces at the start or end of a name
    and path !~ '["*:<>?\\|#%]'),                  -- characters SharePoint does not allow
  created_by uuid not null default auth.uid(),
  created_at timestamptz not null default now(),
  unique (project_id, path)
);

alter table public.project_folders enable row level security;
create policy "read" on public.project_folders for select to authenticated
  using (public.is_internal() and public.can_see_project(project_id));
create policy "staff add" on public.project_folders for insert to authenticated
  with check (public.is_internal() and public.can_see_project(project_id) and created_by = auth.uid());
create policy "managers remove" on public.project_folders for delete to authenticated
  using (public.is_manager() and public.can_see_project(project_id));
grant select, insert, delete on public.project_folders to authenticated;

create trigger audit after insert or update or delete on public.project_folders
  for each row execute function public.audit();

-- SharePoint: each part of the folder path becomes its own SharePoint folder.
create or replace function public.sp_file_folder(p_file uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select case
    when f.document_id is not null then public.sp_document_folder(f.document_id)
    when f.project_id is not null then public.sp_project_folder(f.project_id) || array['01 Project files']
      || (select array_agg(public.sp_name(s) order by n)
            from unnest(string_to_array(coalesce(nullif(f.folder, ''), 'Other'), '/')) with ordinality as t (s, n))
    else (select array['Companies', public.sp_name(c.code || ' - ' || c.name)] from public.companies c where c.id = f.company_id)
  end
  from public.files f where f.id = p_file
$$;
