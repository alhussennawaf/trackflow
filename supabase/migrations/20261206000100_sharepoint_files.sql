-- JAK - flowTracker backend, part 7: keep files in SharePoint.
-- The files table stays the single place that decides who may see a file; only where the bytes live changes.
-- store = 'supabase': the private Supabase bucket (part 2). store = 'sharepoint': the JAK flowTracker SharePoint site,
-- reached only through the "sharepoint" Edge Function, which checks the person's access first.
-- org_settings.file_store decides where new uploads go, so SharePoint can be switched on once it is set up.

alter table public.org_settings add column file_store text not null default 'supabase'
  check (file_store in ('supabase', 'sharepoint'));

alter table public.files add column store text not null default 'supabase' check (store in ('supabase', 'sharepoint'));
alter table public.files add column sp_item_id text;    -- SharePoint drive item, set by the Edge Function once uploaded
alter table public.files add column sp_web_url text;

-- New files go to the store chosen in the settings; the app can't pick the store or claim a SharePoint item.
create function public.files_store() returns trigger language plpgsql as $$
begin
  if current_user not in ('authenticated', 'anon') then return new; end if;
  new.store := coalesce((select file_store from public.org_settings where id = 'org'), 'supabase');
  new.sp_item_id := null; new.sp_web_url := null;
  return new;
end $$;
create trigger store before insert on public.files for each row execute function public.files_store();

-- ---------------------------------------------------------------- SharePoint folder layout
--   <PROJECT>/01 Project files/<folder>/                                   project files (Files page)
--   <PROJECT>/02 Contractors/<CO> - <name>/Incoming|Outgoing/<TYPE>/<REF>/  document attachments
--   Companies/<CO> - <name>/                                                          company files
-- Incoming: raised by the company. Outgoing: sent by JAK. A draft's folder is "Draft <id>" until it gets its number.

-- A safe SharePoint folder or file name.
create function public.sp_name(p text) returns text language sql immutable as $$
  select coalesce(nullif(left(btrim(regexp_replace(regexp_replace(coalesce(p, ''), '["*:<>?/\\|#%]+', '-', 'g'), '\s+', ' ', 'g'), ' .'), 100), ''), '_')
$$;

create function public.sp_project_folder(p_project uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select array[public.sp_name(code)] from public.projects where id = p_project   -- the code never changes once used
$$;

create function public.sp_document_folder(p_doc uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select public.sp_project_folder(d.project_id) || array[
           '02 Contractors',
           public.sp_name(c.code || ' - ' || c.name),
           case when public.doc_from_jak(d) then 'Outgoing' else 'Incoming' end,
           d.doc_type,
           case when d.ref is null then 'Draft ' || left(d.id::text, 8) else public.sp_name(d.ref) end]
  from public.documents d join public.companies c on c.id = d.company_id
  where d.id = p_doc
$$;

-- The folder a file belongs in.
create function public.sp_file_folder(p_file uuid) returns text[]
language sql stable security definer set search_path = public as $$
  select case
    when f.document_id is not null then public.sp_document_folder(f.document_id)
    when f.project_id is not null then public.sp_project_folder(f.project_id)
                                       || array['01 Project files', public.sp_name(coalesce(nullif(f.folder, ''), 'Other'))]
    else (select array['Companies', public.sp_name(c.code || ' - ' || c.name)] from public.companies c where c.id = f.company_id)
  end
  from public.files f where f.id = p_file
$$;

-- Only the Edge Function (service role) uses these.
revoke all on function public.sp_name(text), public.sp_project_folder(uuid), public.sp_document_folder(uuid),
  public.sp_file_folder(uuid) from anon, authenticated, public;
grant execute on function public.sp_name(text), public.sp_project_folder(uuid), public.sp_document_folder(uuid),
  public.sp_file_folder(uuid), public.doc_from_jak(public.documents) to service_role;
