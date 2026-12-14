// JAK - flowTracker: the only way the website reaches SharePoint.
// It checks every request against the same database rules as the rest of the app (acting as the signed-in person),
// then uses the "JAK flowTracker Files" app registration, which may write to the flowTracker site only (Sites.Selected).
//
// Secrets (Supabase → Edge Functions → Secrets): MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET, SP_SITE_ID.
// SUPABASE_URL, SUPABASE_ANON_KEY and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
//
// Actions (POST JSON { action, ... }):
//   upload        { file_id }              → { uploadUrl, chunkSize }   the browser then sends the file straight to SharePoint
//   complete      { file_id, item_id }     → { ok }                     records the uploaded item after checking it
//   open          { file_id }              → { url }                    short-lived download link
//   delete        { file_id }              → { ok }                     removes the record; the file goes to the site's recycle bin
//   file-document { document_id }          → { ok }                     after submit: renames the "Draft …" folder to the number
//   setup-project { project_id }           → { ok }                     creates the project's folders (staff)
//   ping          {}                       → { site, webUrl }           checks the connection (admins)
//   migrate       { limit? }               → { moved, failed, remaining } moves files from Supabase storage (admins)
//   chunk         (file piece as the body; x-file-id, x-upload-url, x-content-range headers) → { status, item }
//                 backup for upload: forwards one piece when the browser can't reach SharePoint itself

import { createClient, type SupabaseClient } from 'npm:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const SUPABASE_URL = env('SUPABASE_URL');
const ANON_KEY = env('SUPABASE_ANON_KEY') || env('SB_PUBLISHABLE_KEY');
const SERVICE_KEY = env('SUPABASE_SERVICE_ROLE_KEY') || env('SB_SECRET_KEY');
const MS = { tenant: env('MS_TENANT_ID'), client: env('MS_CLIENT_ID'), secret: env('MS_CLIENT_SECRET'), site: env('SP_SITE_ID') };
const ORIGINS = ['https://app.jadahalkhozama.com', 'http://localhost:5173'];
const CHUNK = 320 * 1024 * 16; // 5 MiB; SharePoint wants multiples of 320 KiB
const GRAPH = env('GRAPH_URL') || 'https://graph.microsoft.com/v1.0'; // overridable for local tests only
const LOGIN = env('MS_LOGIN_URL') || 'https://login.microsoftonline.com';
const UPLOAD_HOSTS = (env('SP_UPLOAD_HOSTS') || '.sharepoint.com').split(',');
const DRIVE = `/sites/${MS.site}/drive`;

class HttpError extends Error {
  constructor(public status: number, message: string) { super(message); }
}
const fail = (status: number, message: string): never => { throw new HttpError(status, message); };

// ------------------------------------------------------------------ Microsoft Graph

let token: { value: string; expires: number } | null = null;

async function graphToken() {
  if (token && token.expires > Date.now() + 60_000) return token.value;
  if (!MS.tenant || !MS.client || !MS.secret || !MS.site) fail(503, 'SharePoint is not set up yet. Add the MS_* and SP_SITE_ID secrets in Supabase.');
  const res = await fetch(`${LOGIN}/${MS.tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: MS.client, client_secret: MS.secret, scope: 'https://graph.microsoft.com/.default' }),
  });
  const body = await res.json();
  if (!res.ok) fail(502, `Microsoft sign-in failed: ${body.error_description ?? body.error ?? res.status}`);
  token = { value: body.access_token, expires: Date.now() + body.expires_in * 1000 };
  return token.value;
}

// Calls Graph; returns null for 404 when allowed, throws a readable error otherwise.
async function graph<T = Record<string, unknown>>(path: string, init: RequestInit = {}, allow404 = false): Promise<T | null> {
  const res = await fetch(GRAPH + path, {
    ...init,
    headers: { Authorization: `Bearer ${await graphToken()}`, ...(init.body && typeof init.body === 'string' ? { 'Content-Type': 'application/json' } : {}), ...init.headers },
  });
  if (res.status === 404 && allow404) return null;
  if (res.status === 204) return {} as T;
  const text = await res.text();
  const body = text ? JSON.parse(text) : {};
  if (!res.ok) {
    const e = new HttpError(res.status === 409 ? 409 : 502, `SharePoint: ${body.error?.message ?? res.status}`);
    throw e;
  }
  return body as T;
}

type Item = { id: string; name: string; size?: number; webUrl?: string; folder?: unknown; parentReference?: { id?: string } };
const enc = (segments: string[]) => segments.map(encodeURIComponent).join('/');

// Same rules as public.sp_name() in the database.
const spName = (s: string) =>
  s.replace(/["*:<>?/\\|#%]+/g, '-').replace(/\s+/g, ' ').replace(/^[ .]+|[ .]+$/g, '').slice(0, 100) || '_';

const folderIds = new Map<string, string>();

// Returns the folder's item id, creating any missing folders on the way.
async function ensureFolder(segments: string[]): Promise<string> {
  if (!segments.length) return (await graph<Item>(`${DRIVE}/root?$select=id`))!.id;
  const key = segments.join('/');
  const known = folderIds.get(key);
  if (known) return known;
  let item = await graph<Item>(`${DRIVE}/root:/${enc(segments)}?$select=id,folder`, {}, true);
  if (!item) {
    const parent = await ensureFolder(segments.slice(0, -1));
    try {
      item = await graph<Item>(`${DRIVE}/items/${parent}/children`, {
        method: 'POST',
        body: JSON.stringify({ name: segments.at(-1), folder: {}, '@microsoft.graph.conflictBehavior': 'fail' }),
      });
    } catch (e) {
      if (!(e instanceof HttpError && e.status === 409)) throw e;
      item = await graph<Item>(`${DRIVE}/root:/${enc(segments)}?$select=id,folder`); // someone else just created it
    }
  }
  folderIds.set(key, item!.id);
  return item!.id;
}

async function uploadSession(parentId: string, name: string) {
  const s = await graph<{ uploadUrl: string }>(`${DRIVE}/items/${parentId}:/${encodeURIComponent(spName(name))}:/createUploadSession`, {
    method: 'POST',
    body: JSON.stringify({ item: { '@microsoft.graph.conflictBehavior': 'rename' } }),
  });
  return s!.uploadUrl;
}

// ------------------------------------------------------------------ requests

type Ctx = { user: SupabaseClient; svc: SupabaseClient; uid: string; body: Record<string, unknown>; raw?: ArrayBuffer };
type FileRow = { id: string; name: string; size: number; store: string; sp_item_id: string | null; uploaded_by: string; storage_path: string };

const str = (v: unknown, name: string) => (typeof v === 'string' && v ? v : fail(400, `Missing ${name}`)) as string;

// The file as the person sees it: if the database rules hide it, it doesn't exist for them.
async function visibleFile(c: Ctx) {
  const { data, error } = await c.user.from('files').select('*').eq('id', str(c.body.file_id, 'file_id')).maybeSingle();
  if (error) fail(500, error.message);
  return (data as FileRow | null) ?? fail(404, 'File not found');
}

async function fileFolder(c: Ctx, fileId: string) {
  const { data, error } = await c.svc.rpc('sp_file_folder', { p_file: fileId });
  if (error || !data) fail(500, error?.message ?? 'No folder for this file');
  return data as string[];
}

async function myProfile(c: Ctx) {
  const { data } = await c.user.from('profiles').select('kind, role').eq('id', c.uid).maybeSingle();
  return (data as { kind: string; role: string } | null) ?? fail(403, 'No access');
}

// A file being uploaded by this person to SharePoint and not finished yet.
async function pendingUpload(c: Ctx) {
  const f = await visibleFile(c);
  if (f.uploaded_by !== c.uid) fail(403, 'Only the person who added the file can upload it');
  if (f.store !== 'sharepoint') fail(400, 'This file is not kept in SharePoint');
  if (f.sp_item_id) fail(409, 'This file is already uploaded');
  return f;
}

const actions: Record<string, (c: Ctx) => Promise<unknown>> = {
  async upload(c) {
    const f = await pendingUpload(c);
    const parent = await ensureFolder(await fileFolder(c, f.id));
    return { uploadUrl: await uploadSession(parent, f.name), chunkSize: CHUNK };
  },

  async complete(c) {
    const f = await pendingUpload(c);
    const parent = await ensureFolder(await fileFolder(c, f.id));
    const item = await graph<Item>(`${DRIVE}/items/${encodeURIComponent(str(c.body.item_id, 'item_id'))}?$select=id,name,size,webUrl,parentReference`, {}, true);
    // the item must be the uploaded file, in this file's folder
    if (!item || item.parentReference?.id !== parent || Number(item.size) !== Number(f.size)) fail(400, 'The uploaded file does not match');
    const { error } = await c.svc.from('files').update({ sp_item_id: item!.id, sp_web_url: item!.webUrl ?? null }).eq('id', f.id).is('sp_item_id', null);
    if (error) fail(500, error.message);
    return { ok: true };
  },

  async open(c) {
    const f = await visibleFile(c);
    if (!f.sp_item_id) fail(409, 'This file is still uploading');
    // no $select: with it SharePoint may leave out the download link or rename it to @content.downloadUrl
    const item = await graph<Record<string, string>>(`${DRIVE}/items/${f.sp_item_id}`, {}, true);
    if (!item) fail(404, 'The file is no longer in SharePoint');
    const url = item!['@microsoft.graph.downloadUrl'] ?? item!['@content.downloadUrl'];
    return { url: url ?? fail(502, 'SharePoint did not give a download link for this file') };
  },

  async delete(c) {
    // the database decides who may delete (the uploader or a manager)
    const { data, error } = await c.user.from('files').delete().eq('id', str(c.body.file_id, 'file_id')).select().maybeSingle();
    if (error) fail(500, error.message);
    const f = (data as FileRow | null) ?? fail(403, 'You cannot delete this file');
    if (f.sp_item_id) await graph(`${DRIVE}/items/${f.sp_item_id}`, { method: 'DELETE' }, true); // to the recycle bin
    return { ok: true };
  },

  async 'file-document'(c) {
    const id = str(c.body.document_id, 'document_id');
    const { data: doc } = await c.user.from('documents').select('id, ref').eq('id', id).maybeSingle();
    if (!doc?.ref) return { ok: true }; // not visible, or still a draft
    const { data, error } = await c.svc.rpc('sp_document_folder', { p_doc: id });
    if (error || !data) fail(500, error?.message ?? 'No folder for this document');
    const target = data as string[];
    const draft = [...target.slice(0, -1), `Draft ${id.slice(0, 8)}`];
    const draftItem = await graph<Item>(`${DRIVE}/root:/${enc(draft)}?$select=id`, {}, true);
    if (!draftItem) return { ok: true }; // no attachments uploaded as a draft
    const existing = await graph<Item>(`${DRIVE}/root:/${enc(target)}?$select=id`, {}, true);
    if (!existing) {
      await graph(`${DRIVE}/items/${draftItem.id}`, { method: 'PATCH', body: JSON.stringify({ name: target.at(-1) }) });
    } else {
      // the numbered folder exists already: move the draft's files into it
      const kids = await graph<{ value: Item[] }>(`${DRIVE}/items/${draftItem.id}/children?$select=id,name`);
      for (const k of kids!.value) {
        await graph(`${DRIVE}/items/${k.id}?@microsoft.graph.conflictBehavior=rename`, {
          method: 'PATCH', body: JSON.stringify({ parentReference: { id: existing.id } }),
        });
      }
      await graph(`${DRIVE}/items/${draftItem.id}`, { method: 'DELETE' }, true);
    }
    return { ok: true };
  },

  async 'setup-project'(c) {
    if ((await myProfile(c)).kind !== 'internal') fail(403, 'Staff only');
    const id = str(c.body.project_id, 'project_id');
    const { data: p } = await c.user.from('projects').select('id').eq('id', id).maybeSingle();
    if (!p) fail(404, 'Project not found');
    const { data } = await c.svc.rpc('sp_project_folder', { p_project: id });
    const root = data as string[];
    for (const f of ['Drawings', 'Specifications', 'Contracts', 'Correspondence', 'Photos', 'Other']) await ensureFolder([...root, '01 Project files', f]);
    await ensureFolder([...root, '02 Contractors']);
    return { ok: true };
  },

  // After a file moved to another folder in the app: put its SharePoint item in the matching folder.
  async 'sync-file'(c) {
    if ((await myProfile(c)).kind !== 'internal') fail(403, 'Staff only');
    const f = await visibleFile(c);
    if (f.store !== 'sharepoint' || !f.sp_item_id) return { ok: true };
    const parent = await ensureFolder(await fileFolder(c, f.id));
    const item = await graph<Item>(`${DRIVE}/items/${f.sp_item_id}?$select=id,parentReference`, {}, true);
    if (!item) fail(404, 'The file is no longer in SharePoint');
    if (item!.parentReference?.id !== parent) {
      await graph(`${DRIVE}/items/${f.sp_item_id}?@microsoft.graph.conflictBehavior=rename`, {
        method: 'PATCH', body: JSON.stringify({ parentReference: { id: parent } }),
      });
    }
    return { ok: true };
  },

  // After a project folder was renamed in the app: rename the SharePoint folder too (its files go with it).
  async 'rename-folder'(c) {
    const me = await myProfile(c);
    if (me.kind !== 'internal' || !['admin', 'manager'].includes(me.role)) fail(403, 'Managers only');
    const id = str(c.body.project_id, 'project_id');
    const from = str(c.body.from, 'from');
    const to = str(c.body.to, 'to');
    const parentOf = (p: string) => p.split('/').slice(0, -1).join('/');
    if (parentOf(from) !== parentOf(to)) fail(400, 'Only the folder name can change');
    // only follow a rename the database has already made
    const { data: now } = await c.user.from('project_folders').select('path').eq('project_id', id).in('path', [from, to]);
    const paths = (now ?? []).map((r: { path: string }) => r.path);
    if (!paths.includes(to) || paths.includes(from)) fail(409, 'Rename the folder in the app first');
    const { data } = await c.svc.rpc('sp_project_folder', { p_project: id });
    const base = [...(data as string[]), '01 Project files'];
    const at = (p: string) => `${DRIVE}/root:/${enc([...base, ...p.split('/').map(spName)])}?$select=id`;
    const old = await graph<Item>(at(from), {}, true);
    if (!old) return { ok: true }; // never created in SharePoint: it will be made with the new name
    if (await graph<Item>(at(to), {}, true)) return { ok: true, note: 'A SharePoint folder with the new name already exists' };
    await graph(`${DRIVE}/items/${old.id}`, { method: 'PATCH', body: JSON.stringify({ name: spName(to.split('/').pop()!) }) });
    folderIds.clear(); // cached folder ids under the old name are stale
    return { ok: true };
  },

  async ping(c) {
    if ((await myProfile(c)).role !== 'admin') fail(403, 'Admins only');
    const site = await graph<{ displayName: string; webUrl: string }>(`/sites/${MS.site}?$select=displayName,webUrl`);
    await ensureFolder([]); // can open the document library
    return { site: site!.displayName, webUrl: site!.webUrl };
  },

  async migrate(c) {
    if ((await myProfile(c)).role !== 'admin') fail(403, 'Admins only');
    const limit = Math.min(Number(c.body.limit) || 5, 20);
    const { data: rows, error } = await c.svc.from('files').select('*').eq('store', 'supabase').order('created_at').limit(limit);
    if (error) fail(500, error.message);
    let moved = 0;
    const failed: { name: string; error: string }[] = [];
    for (const f of rows as FileRow[]) {
      try {
        const dl = await c.svc.storage.from('files').download(f.storage_path);
        if (dl.error || !dl.data) throw new Error('missing from storage');
        const blob = dl.data;
        const parent = await ensureFolder(await fileFolder(c, f.id));
        let item: Item;
        if (blob.size < 4 * 1024 * 1024) {
          item = (await graph<Item>(`${DRIVE}/items/${parent}:/${encodeURIComponent(spName(f.name))}:/content?@microsoft.graph.conflictBehavior=rename`, {
            method: 'PUT', body: blob,
          }))!;
        } else {
          const url = await uploadSession(parent, f.name);
          let res: Response | null = null;
          for (let start = 0; start < blob.size; start += CHUNK) {
            const end = Math.min(start + CHUNK, blob.size);
            res = await fetch(url, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${end - 1}/${blob.size}` }, body: blob.slice(start, end) });
            if (!res.ok) throw new Error(`upload failed (${res.status})`);
          }
          item = await res!.json();
        }
        const up = await c.svc.from('files').update({ store: 'sharepoint', sp_item_id: item.id, sp_web_url: item.webUrl ?? null }).eq('id', f.id);
        if (up.error) throw new Error(up.error.message);
        await c.svc.storage.from('files').remove([f.storage_path]);
        moved++;
      } catch (e) {
        failed.push({ name: f.name, error: e instanceof Error ? e.message : String(e) });
      }
    }
    const { count } = await c.svc.from('files').select('id', { count: 'exact', head: true }).eq('store', 'supabase');
    return { moved, failed, remaining: count ?? 0 };
  },

  // Backup route when the browser can't send a piece to SharePoint itself: it sends it here and this passes it on.
  async chunk(c) {
    await pendingUpload(c);
    const url = new URL(str(c.body.upload_url, 'upload_url'));
    // only ever forward to SharePoint's own upload links
    const hostOk = UPLOAD_HOSTS.some((h) => url.host === h.replace(/^\./, '') || url.host.endsWith(h));
    if (!hostOk || (url.protocol !== 'https:' && !env('SP_UPLOAD_HOSTS'))) fail(400, 'Not a SharePoint upload link');
    const res = await fetch(url, { method: 'PUT', headers: { 'Content-Range': str(c.body.range, 'range') }, body: c.raw ?? fail(400, 'Missing file piece') });
    const text = await res.text();
    if (!res.ok) fail(502, `SharePoint refused the upload (${res.status})`);
    return { status: res.status, item: res.status === 200 || res.status === 201 ? JSON.parse(text) : null };
  },
};

Deno.serve(async (req) => {
  const origin = req.headers.get('Origin') ?? '';
  const cors = {
    'Access-Control-Allow-Origin': ORIGINS.includes(origin) ? origin : ORIGINS[0],
    'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-action, x-file-id, x-upload-url, x-content-range',
    'Access-Control-Allow-Methods': 'POST, OPTIONS',
    Vary: 'Origin',
  };
  const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });

  try {
    if (req.method !== 'POST') fail(405, 'Use POST');
    folderIds.clear(); // folders can be renamed between requests, so only trust ids found in this one
    const auth = req.headers.get('Authorization') ?? fail(401, 'Sign in first');
    const user = createClient(SUPABASE_URL, ANON_KEY, { global: { headers: { Authorization: auth } }, auth: { persistSession: false } });
    const { data: u } = await user.auth.getUser(auth.replace(/^Bearer /i, ''));
    if (!u.user) fail(401, 'Sign in first');
    const svc = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });
    // JSON for every action, except "chunk", which carries the file piece itself and its details in headers
    const binary = (req.headers.get('Content-Type') ?? '').startsWith('application/octet-stream');
    const body = binary
      ? { action: req.headers.get('x-action'), file_id: req.headers.get('x-file-id'), upload_url: req.headers.get('x-upload-url'), range: req.headers.get('x-content-range') }
      : await req.json().catch(() => ({}));
    const raw = binary ? await req.arrayBuffer() : undefined;
    const run = actions[String(body.action)] ?? fail(400, 'Unknown action');
    return reply(200, await run({ user, svc, uid: u.user!.id, body, raw }));
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (status >= 500) console.error(e);
    return reply(status, { error: e instanceof Error ? e.message : String(e) });
  }
});
