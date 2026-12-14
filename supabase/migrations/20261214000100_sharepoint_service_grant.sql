-- JAK - flowTracker backend, part 8: let the "sharepoint" Edge Function record where a file is kept.
-- This project does not give the service role table rights by default, so the function could upload to SharePoint
-- but not save the SharePoint item on the file ("permission denied for table files"). It only reads files and
-- sets store / sp_item_id / sp_web_url; nothing else is granted.

grant select, update (store, sp_item_id, sp_web_url) on public.files to service_role;
