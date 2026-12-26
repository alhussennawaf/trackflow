import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { errorText, must, supabase } from './supabase';
import type {
  Comment, Company, Doc, DocType, FileRow, Invitation, Level, Member, Milestone, Notice, ProgressRow, OrgSettings, Profile, Project, Revisable, Risk,
  SubTrade, Task, Trade, Transition,
} from './types';

// ------------------------------------------------------------------ reference data (small tables, loaded once)

export type RefData = {
  docTypes: DocType[];
  transitions: Transition[];
  revisable: Revisable[];
  trades: Trade[];
  subTrades: SubTrade[];
  levels: Level[];
  companies: Company[];
  projects: Project[];
  profiles: Profile[];
  members: Member[];
};

export function useRefData() {
  return useQuery({
    queryKey: ['ref'],
    staleTime: 60_000,
    queryFn: async (): Promise<RefData> => {
      const [docTypes, transitions, revisable, trades, subTrades, levels, companies, projects, profiles, members] = await Promise.all([
        supabase.from('doc_types').select('*').eq('active', true).order('sort').then(must),
        supabase.from('doc_transitions').select('*').then(must),
        supabase.from('doc_revisable').select('*').then(must),
        supabase.from('trades').select('*').order('sort').then(must),
        supabase.from('sub_trades').select('*').order('sort').then(must),
        supabase.from('levels').select('*').order('sort').then(must),
        supabase.from('companies').select('*').order('name').then(must),
        supabase.from('projects').select('*').order('code').then(must),
        supabase.from('profiles').select('*').order('full_name').then(must),
        supabase.from('project_members').select('project_id, profile_id').then(must),
      ]);
      return { docTypes, transitions, revisable, trades, subTrades, levels, companies, projects, profiles, members } as RefData;
    },
  });
}

export const byId = <T extends { id: string }>(rows: T[] | undefined, id: string | null | undefined) =>
  id ? rows?.find((r) => r.id === id) : undefined;

// ------------------------------------------------------------------ documents

export type DocFilter = {
  page?: 'requests' | 'reports'; projectId?: string; status?: string; type?: string; q?: string; mine?: string;
  company?: string; trade?: string; code?: string; from?: string; to?: string; basis?: 'submitted' | 'replied';
};

const OPEN_LIST = ['submitted', 'under_review', 'responded', 'returned', 'on_hold', 'revise_resubmit'];
const todayRiyadh = () => new Date(Date.now() + 3 * 3600_000).toISOString().slice(0, 10);
// a date in Saudi time (UTC+3) as the start of that day in UTC
const dayStart = (d: string) => new Date(new Date(d + 'T00:00:00Z').getTime() - 3 * 3600_000).toISOString();
const nextDayStart = (d: string) => new Date(new Date(d + 'T00:00:00Z').getTime() + 21 * 3600_000).toISOString();

export function useDocuments(f: DocFilter, types: DocType[] | undefined) {
  return useQuery({
    queryKey: ['documents', f],
    enabled: !!types,
    queryFn: async () => {
      let q = supabase.from('documents').select('*').order('updated_at', { ascending: false }).limit(2000);
      if (f.page && types) q = q.in('doc_type', types.filter((t) => t.page === f.page).map((t) => t.code));
      if (f.projectId) q = q.eq('project_id', f.projectId);
      if (f.type) q = q.eq('doc_type', f.type);
      if (f.company) q = q.eq('company_id', f.company);
      if (f.trade) q = q.eq('trade_code', f.trade);
      if (f.code) q = q.eq('status', f.code);
      const dateCol = f.basis === 'replied' ? 'replied_at' : 'submitted_at';
      if (f.from) q = q.gte(dateCol, dayStart(f.from));
      if (f.to) q = q.lt(dateCol, nextDayStart(f.to));
      if (f.status === 'open') q = q.in('status', OPEN_LIST);
      else if (f.status === 'overdue') q = q.in('status', OPEN_LIST).lt('due_date', todayRiyadh());
      else if (f.status === 'drafts') q = q.eq('status', 'draft');
      else if (f.status === 'done') q = q.in('status', ['approved', 'approved_conditional', 'approved_as_noted', 'informed', 'replied', 'paid', 'closed', 'rejected', 'cancelled']);
      else if (f.status === 'all') { /* everything, including superseded revisions */ }
      else q = q.neq('status', 'superseded');
      if (f.q) q = q.or(`ref.ilike.%${f.q}%,title.ilike.%${f.q}%`);
      return must(await q) as Doc[];
    },
  });
}

// Everything submitted (every revision), for the Document control board, history and reports.
// JAK's internal progress reports are left out: they have their own page.
export function useControlDocs(projectId: string, types: DocType[] | undefined) {
  return useQuery({
    queryKey: ['documents', 'control', projectId],
    enabled: !!types,
    queryFn: async () => {
      const codes = (types ?? []).filter((t) => !t.internal_only).map((t) => t.code);
      let q = supabase.from('documents').select('*').neq('status', 'draft').in('doc_type', codes)
        .order('submitted_at', { ascending: false }).limit(5000);
      if (projectId) q = q.eq('project_id', projectId);
      return must(await q) as Doc[];
    },
  });
}

// A project's timeline (milestones) and planned vs actual progress updates.
export function useProjectPlan(projectId: string | undefined) {
  return useQuery({
    queryKey: ['project-plan', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const [milestones, progress] = await Promise.all([
        supabase.from('project_milestones').select('*').eq('project_id', projectId!).order('sort').order('planned_start').then(must),
        supabase.from('project_progress').select('*').eq('project_id', projectId!).order('as_of').then(must),
      ]);
      return {
        milestones: milestones as Milestone[],
        progress: (progress as ProgressRow[]).map((p) => ({ ...p, planned_pct: Number(p.planned_pct), actual_pct: Number(p.actual_pct) })),
      };
    },
  });
}

// ------------------------------------------------------------------ progress-report policy (JAK staff)

export type ReportState = 'late' | 'due_today' | 'done' | 'ok';
export type ReportStatus = {
  project_id: string; doc_type: string; due_day: number; due_time: string;
  last_deadline: string | null; next_deadline: string | null; last_submitted: string | null;
  state: ReportState; engineers: string[];
};
export type ReportSchedule = { project_id: string; doc_type: string; due_day: number; due_time: string };

// Where each required progress report stands, for the projects the person can see.
export function useReportStatus(enabled: boolean) {
  return useQuery({
    queryKey: ['report-status'],
    enabled,
    queryFn: async () => must(await supabase.rpc('report_status', { p_project: null })) as ReportStatus[],
  });
}

export function useReportPolicy(projectId: string | undefined) {
  return useQuery({
    queryKey: ['report-policy', projectId],
    enabled: !!projectId,
    queryFn: async () => {
      const [schedules, engineers] = await Promise.all([
        supabase.from('report_schedules').select('project_id, doc_type, due_day, due_time').eq('project_id', projectId!).then(must),
        supabase.from('report_engineers').select('profile_id').eq('project_id', projectId!).order('created_at').then(must),
      ]);
      return { schedules: schedules as ReportSchedule[], engineers: (engineers as { profile_id: string }[]).map((e) => e.profile_id) };
    },
  });
}

const POLICY_KEYS = (projectId: string) => [['report-policy', projectId], ['report-status']];

export function useSaveSchedule(projectId: string) {
  return useAction(async (s: { doc_type: string; required: boolean; due_day: number; due_time: string }) => {
    if (!s.required) return must(await supabase.from('report_schedules').delete().eq('project_id', projectId).eq('doc_type', s.doc_type));
    return must(await supabase.from('report_schedules')
      .upsert({ project_id: projectId, doc_type: s.doc_type, due_day: s.due_day, due_time: s.due_time }, { onConflict: 'project_id,doc_type' }));
  }, POLICY_KEYS(projectId));
}

export function useSetEngineer(projectId: string) {
  return useAction(async (e: { profile_id: string; on: boolean }) => must(e.on
    ? await supabase.from('report_engineers').insert({ project_id: projectId, profile_id: e.profile_id })
    : await supabase.from('report_engineers').delete().eq('project_id', projectId).eq('profile_id', e.profile_id)), POLICY_KEYS(projectId));
}

// ------------------------------------------------------------------ email preference

export function useEmailPref(userId: string | undefined) {
  return useQuery({
    queryKey: ['email-pref', userId],
    enabled: !!userId,
    queryFn: async () => (must(await supabase.from('profiles').select('email_requests').eq('id', userId!).single()) as { email_requests: boolean }).email_requests,
  });
}

export function useSetEmailPref(userId: string | undefined) {
  return useAction(async (on: boolean) => must(await supabase.rpc('set_email_requests', { p_on: on })), [['email-pref', userId ?? '']]);
}

export function useDocument(id: string | undefined) {
  return useQuery({
    queryKey: ['document', id],
    enabled: !!id,
    queryFn: async () => must(await supabase.from('documents').select('*').eq('id', id!).maybeSingle()) as Doc | null,
  });
}

export function useRevisions(rootId: string | null | undefined) {
  return useQuery({
    queryKey: ['revisions', rootId],
    enabled: !!rootId,
    queryFn: async () =>
      must(await supabase.from('documents').select('id, ref, revision, status, review_code, submitted_at').eq('root_id', rootId!).order('revision', { ascending: false })) as Pick<Doc, 'id' | 'ref' | 'revision' | 'status' | 'review_code' | 'submitted_at'>[],
  });
}

export function useComments(docId: string | undefined) {
  return useQuery({
    queryKey: ['comments', docId],
    enabled: !!docId,
    queryFn: async () => must(await supabase.from('doc_comments').select('*').eq('document_id', docId!).order('created_at')) as Comment[],
  });
}

// ------------------------------------------------------------------ files

export function useFiles(filter: { documentId?: string; projectId?: string; companyId?: string }) {
  return useQuery({
    queryKey: ['files', filter],
    queryFn: async () => {
      let q = supabase.from('files').select('*').order('created_at', { ascending: false });
      if (filter.documentId) q = q.eq('document_id', filter.documentId);
      if (filter.projectId) q = q.eq('project_id', filter.projectId);
      if (filter.companyId) q = q.eq('company_id', filter.companyId);
      return must(await q) as FileRow[];
    },
  });
}

// Folders JAK staff created in a project (paths like 'Drawings/Schematic Design - SD/AMEC').
export function useProjectFolders(projectId: string, enabled: boolean) {
  return useQuery({
    queryKey: ['project-folders', projectId],
    enabled: enabled && !!projectId,
    queryFn: async () =>
      must(await supabase.from('project_folders').select('id, path').eq('project_id', projectId)) as { id: string; path: string }[],
  });
}

export async function createFolder(a: { project_id: string; path: string }) {
  must(await supabase.from('project_folders').insert(a));
}

export async function deleteFolder(id: string) {
  must(await supabase.from('project_folders').delete().eq('id', id));
}

// Renames in the app, then in SharePoint. Returns a warning if only the app could be changed.
export async function renameFolder(a: { project_id: string; from: string; to: string }): Promise<string | null> {
  must(await supabase.rpc('rename_project_folder', { p_project: a.project_id, p_from: a.from, p_to: a.to }));
  try { await sharepoint('rename-folder', a); return null; }
  catch (e) { return `Renamed in the app, but the SharePoint folder kept its old name (${errorText(e)}). Files still open normally.`; }
}

// Moves a project file to another folder, then moves it in SharePoint too.
export async function moveFile(f: FileRow, folder: string): Promise<string | null> {
  must(await supabase.rpc('move_file', { p_file: f.id, p_folder: folder }));
  if (f.store !== 'sharepoint') return null;
  try { await sharepoint('sync-file', { file_id: f.id }); return null; }
  catch (e) { return `Moved in the app, but not in SharePoint (${errorText(e)}). The file still opens normally.`; }
}

export function useOrgSettings() {
  return useQuery({
    queryKey: ['org-settings'],
    staleTime: 60_000,
    queryFn: async () => must(await supabase.from('org_settings').select('*').eq('id', 'org').single()) as OrgSettings,
  });
}

// Calls the "sharepoint" Edge Function, which checks access and talks to SharePoint (see supabase/functions/sharepoint).
export async function sharepoint<T = { ok: true }>(action: string, args: Record<string, unknown> = {}): Promise<T> {
  const { data, error } = await supabase.functions.invoke('sharepoint', { body: { action, ...args } });
  if (error) {
    // show the function's own message rather than "non-2xx status code"
    const body = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(body?.error ?? error.message);
  }
  return data as T;
}

export const MAX_SUPABASE_FILE = 50 * 1024 * 1024;
export const MAX_SHAREPOINT_FILE = 2 * 1024 * 1024 * 1024;

// Create the file record first (the database decides where it is stored and checks permission), then upload.
export async function uploadFile(
  file: File,
  owner: { document_id?: string; project_id?: string; company_id?: string; visibility?: FileRow['visibility']; shared_company_id?: string | null; folder?: string },
) {
  const row = must(
    await supabase
      .from('files')
      .insert({ name: file.name, mime: file.type, size: file.size, ...owner })
      .select()
      .single(),
  ) as FileRow;
  try {
    const max = row.store === 'sharepoint' ? MAX_SHAREPOINT_FILE : MAX_SUPABASE_FILE;
    if (file.size > max) throw new Error(`${file.name} is larger than ${max / 1024 / 1024} MB.`);
    if (row.store === 'sharepoint') await uploadToSharePoint(row, file);
    else {
      const up = await supabase.storage.from('files').upload(row.storage_path, file, { contentType: file.type || undefined, upsert: false });
      if (up.error) throw up.error;
    }
  } catch (e) {
    await supabase.from('files').delete().eq('id', row.id);
    throw e;
  }
  return row;
}

// The browser sends the file straight to SharePoint in 5 MB pieces through a one-time upload link.
// If the browser isn't allowed to reach SharePoint, the pieces go through the Edge Function instead.
let viaServer = false;

async function uploadToSharePoint(row: FileRow, file: File) {
  const { uploadUrl, chunkSize } = await sharepoint<{ uploadUrl: string; chunkSize: number }>('upload', { file_id: row.id });
  let item: { id?: string } | null = null;
  for (let start = 0; start < file.size || start === 0; start += chunkSize) {
    const end = Math.min(start + chunkSize, file.size);
    const range = `bytes ${start}-${Math.max(end - 1, 0)}/${file.size}`;
    item = await sendPiece(row.id, uploadUrl, range, file.slice(start, end)) ?? item;
    if (end >= file.size) break;
  }
  if (!item?.id) throw new Error('SharePoint did not confirm the upload.');
  await sharepoint('complete', { file_id: row.id, item_id: item.id });
}

// Sends one piece; returns the SharePoint item once the last piece is in.
async function sendPiece(fileId: string, uploadUrl: string, range: string, piece: Blob): Promise<{ id?: string } | null> {
  if (!viaServer) {
    let res: Response | null = null;
    try {
      res = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': range }, body: piece });
    } catch {
      viaServer = true; // blocked by the browser (no answer at all): use the server route from now on
    }
    if (res) {
      if (!res.ok) {
        await fetch(uploadUrl, { method: 'DELETE' }).catch(() => undefined);
        throw new Error(`Upload to SharePoint failed (${res.status}).`);
      }
      return res.status === 200 || res.status === 201 ? await res.json() : null;
    }
  }
  const { data, error } = await supabase.functions.invoke('sharepoint', {
    body: piece,
    headers: { 'Content-Type': 'application/octet-stream', 'x-action': 'chunk', 'x-file-id': fileId, 'x-upload-url': uploadUrl, 'x-content-range': range },
  });
  if (error) {
    const body = await (error as { context?: Response }).context?.json?.().catch(() => null);
    throw new Error(body?.error ?? error.message);
  }
  return (data as { item: { id?: string } | null }).item;
}

export async function openFile(f: FileRow) {
  // open the tab first: browsers block pop-ups opened after waiting for the server
  const tab = window.open('', '_blank');
  try {
    let url: string;
    if (f.store === 'sharepoint') url = (await sharepoint<{ url: string }>('open', { file_id: f.id })).url;
    else {
      const { data, error } = await supabase.storage.from('files').createSignedUrl(f.storage_path, 120, { download: f.name });
      if (error) throw error;
      url = data.signedUrl;
    }
    if (tab) { tab.opener = null; tab.location.href = url; } else window.location.href = url;
  } catch (e) {
    tab?.close();
    throw e;
  }
}

export async function deleteFile(f: FileRow) {
  if (f.store === 'sharepoint') {
    await sharepoint('delete', { file_id: f.id });
    return;
  }
  await supabase.storage.from('files').remove([f.storage_path]);
  must(await supabase.from('files').delete().eq('id', f.id));
}

// After a draft is submitted, its SharePoint folder "Draft …" is renamed to the new reference number.
export async function fileDocumentInSharePoint(docId: string) {
  const { count } = await supabase.from('files').select('id', { count: 'exact', head: true }).eq('document_id', docId).eq('store', 'sharepoint');
  if (count) await sharepoint('file-document', { document_id: docId }).catch(() => undefined); // the files stay reachable either way
}

// ------------------------------------------------------------------ tasks, risks, notices, invitations

export function useTasks(projectId?: string) {
  return useQuery({
    queryKey: ['tasks', projectId],
    queryFn: async () => {
      let q = supabase.from('tasks').select('*').order('created_at', { ascending: false });
      if (projectId) q = q.eq('project_id', projectId);
      return must(await q) as Task[];
    },
  });
}

export function useRisks(projectId?: string) {
  return useQuery({
    queryKey: ['risks', projectId],
    queryFn: async () => {
      let q = supabase.from('risks').select('*').order('score', { ascending: false });
      if (projectId) q = q.eq('project_id', projectId);
      return must(await q) as Risk[];
    },
  });
}

export function useNotices() {
  return useQuery({
    queryKey: ['notices'],
    refetchInterval: 60_000,
    queryFn: async () => must(await supabase.from('notices').select('*').order('created_at', { ascending: false }).limit(50)) as Notice[],
  });
}

export function useInvitations(enabled: boolean) {
  return useQuery({
    queryKey: ['invitations'],
    enabled,
    queryFn: async () => must(await supabase.from('invitations').select('*').order('created_at', { ascending: false })) as Invitation[],
  });
}

// ------------------------------------------------------------------ mutations helper

// Runs an async action and refreshes the listed caches afterwards.
export function useAction<A, R>(fn: (a: A) => Promise<R>, refresh: string[][]) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: fn,
    onSuccess: () => Promise.all(refresh.map((k) => qc.invalidateQueries({ queryKey: k }))),
  });
}

export const rpc = {
  submit: async (id: string) => {
    const d = must(await supabase.rpc('submit_document', { p_id: id })) as Doc;
    await fileDocumentInSharePoint(id);
    return d;
  },
  act: async (a: { id: string; to: string; reply: string }) =>
    must(await supabase.rpc('act_on_document', { p_id: a.id, p_to: a.to, p_reply: a.reply })) as Doc,
  assign: async (a: { id: string; reviewer: string; due: string | null }) =>
    must(await supabase.rpc('assign_reviewer', { p_id: a.id, p_reviewer: a.reviewer, p_due: a.due })) as Doc,
  newRevision: async (id: string) => must(await supabase.rpc('new_revision', { p_id: id })) as Doc,
  cancel: async (a: { id: string; reason: string }) =>
    must(await supabase.rpc('cancel_document', { p_id: a.id, p_reason: a.reason })) as Doc,
  invite: async (a: { email: string; company: string; name: string; projects: string[]; ends: string }) =>
    must(
      await supabase.rpc('invite_external', { p_email: a.email, p_company: a.company, p_name: a.name, p_projects: a.projects, p_ends: a.ends }),
    ) as Invitation,
};
