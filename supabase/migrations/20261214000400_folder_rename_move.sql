-- JAK - flowTracker backend, part 11: rename project folders and move project files between folders.
-- Both run here so the rules hold whatever the app sends; the "sharepoint" Edge Function then makes
-- SharePoint match (rename-folder, sync-file).

-- 'Drawings/Schematic Design - SD' -> 'Drawings'; a top-level folder -> ''
create function public.folder_parent(p text) returns text language sql immutable as $$
  select case when position('/' in p) > 0 then regexp_replace(p, '/[^/]*$', '') else '' end
$$;

-- p is the folder itself or inside it
create function public.folder_within(p text, folder text) returns boolean language sql immutable as $$
  select p = folder or left(p, length(folder) + 1) = folder || '/'
$$;

-- Managers rename a folder they created (not one of the six standard ones); everything inside it follows.
create function public.rename_project_folder(p_project uuid, p_from text, p_to text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not (public.is_manager() and public.can_see_project(p_project)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  p_to := btrim(regexp_replace(coalesce(p_to, ''), '\s+', ' ', 'g'));
  if p_from in ('Drawings', 'Specifications', 'Contracts', 'Correspondence', 'Photos', 'Other') then
    raise exception 'The standard folders cannot be renamed';
  end if;
  if p_to = p_from then return; end if;
  if public.folder_parent(p_to) <> public.folder_parent(p_from) then
    raise exception 'Only the folder name can change';
  end if;
  if not exists (select 1 from public.project_folders where project_id = p_project and public.folder_within(path, p_from))
     and not exists (select 1 from public.files where project_id = p_project and document_id is null and public.folder_within(folder, p_from)) then
    raise exception 'Folder not found';
  end if;
  if exists (select 1 from public.project_folders where project_id = p_project and public.folder_within(path, p_to))
     or exists (select 1 from public.files where project_id = p_project and document_id is null and public.folder_within(folder, p_to))
     or p_to in ('Drawings', 'Specifications', 'Contracts', 'Correspondence', 'Photos', 'Other') then
    raise exception 'A folder with that name already exists';
  end if;

  -- the renamed paths cannot clash: nothing exists under the new name (checked above)
  update public.project_folders set path = p_to || substr(path, length(p_from) + 1)
   where project_id = p_project and public.folder_within(path, p_from);
  -- a folder that only existed through its files gets a row; either way the table checks the new name
  insert into public.project_folders (project_id, path, created_by)
  select p_project, p_to, auth.uid()
   where not exists (select 1 from public.project_folders where project_id = p_project and path = p_to);
  update public.files set folder = p_to || substr(folder, length(p_from) + 1)
   where project_id = p_project and document_id is null and public.folder_within(folder, p_from);
end $$;

-- JAK staff move a project file to another folder of the same project.
create function public.move_file(p_file uuid, p_folder text) returns void
language plpgsql security definer set search_path = public as $$
declare f public.files;
begin
  select * into f from public.files where id = p_file;
  if f.id is null or f.document_id is not null or f.project_id is null then raise exception 'Only project files can be moved'; end if;
  if not (public.is_internal() and public.can_see_project(f.project_id)) then
    raise exception 'not allowed' using errcode = '42501';
  end if;
  if not (p_folder in ('Drawings', 'Specifications', 'Contracts', 'Correspondence', 'Photos', 'Other')
          or exists (select 1 from public.project_folders where project_id = f.project_id and public.folder_within(path, p_folder))
          or exists (select 1 from public.files where project_id = f.project_id and document_id is null and public.folder_within(folder, p_folder))) then
    raise exception 'Folder not found';
  end if;
  update public.files set folder = p_folder where id = p_file;
end $$;

revoke all on function public.folder_parent(text), public.folder_within(text, text),
  public.rename_project_folder(uuid, text, text), public.move_file(uuid, text) from anon, public;
grant execute on function public.folder_parent(text), public.folder_within(text, text),
  public.rename_project_folder(uuid, text, text), public.move_file(uuid, text) to authenticated;
