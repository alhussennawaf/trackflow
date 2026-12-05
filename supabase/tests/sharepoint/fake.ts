// Fake Microsoft login + Graph (one drive) + Supabase (auth, a few REST tables and RPCs) for testing the Edge Function.
type Item = { id: string; name: string; parent: string | null; folder: boolean; size: number; data?: Uint8Array };
const items = new Map<string, Item>([['root', { id: 'root', name: 'root', parent: null, folder: true, size: 0 }]]);
let n = 0;
const sessions = new Map<string, { parent: string; name: string; parts: Uint8Array[]; got: number }>();
const DOC = 'd1aaaaaa-0000-0000-0000-000000000000';
export const db = {
  files: [
    { id: 'f1', name: 'Site plan.dwg', size: 7_000_000, store: 'sharepoint', sp_item_id: null as string | null, uploaded_by: 'u1', storage_path: 'files/f1/a', document_id: null },
    { id: 'f2', name: 'mix design?.pdf', size: 1000, store: 'sharepoint', sp_item_id: null as string | null, uploaded_by: 'u1', storage_path: 'files/f2/b', document_id: DOC },
    { id: 'f3', name: 'other.pdf', size: 10, store: 'sharepoint', sp_item_id: null as string | null, uploaded_by: 'someone-else', storage_path: 'files/f3/c', document_id: null },
    { id: 'f4', name: 'old spec.pdf', size: 5_000_000, store: 'supabase', sp_item_id: null as string | null, uploaded_by: 'u1', storage_path: 'files/f4/old_spec.pdf', document_id: null },
    { id: 'f5', name: 'lost.pdf', size: 3, store: 'supabase', sp_item_id: null as string | null, uploaded_by: 'u1', storage_path: 'files/f5/lost.pdf', document_id: null },
    { id: 'f6', name: 'via server.pdf', size: 6_000_000, store: 'sharepoint', sp_item_id: null as string | null, uploaded_by: 'u1', storage_path: 'files/f6/v', document_id: null },
  ],
  docRef: null as string | null,
  storage: new Map<string, Uint8Array>([['files/f4/old_spec.pdf', new Uint8Array(5_000_000).fill(1)]]),
  calls: [] as string[],
};
const docFolder = () => ['ZAC', '02 Contractors', 'ADD - Address MEP', 'Incoming', 'MIR', db.docRef ?? `Draft ${DOC.slice(0, 8)}`];
const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'Content-Type': 'application/json' } });
const child = (parent: string, name: string) => [...items.values()].find((i) => i.parent === parent && i.name.toLowerCase() === name.toLowerCase());
const resolve = (segs: string[]) => {
  let cur = items.get('root')!;
  for (const s of segs) { const c = child(cur.id, s); if (!c) return null; cur = c; }
  return cur;
};
const pathOf = (i: Item): string => (i.parent ? `${pathOf(items.get(i.parent)!)}/${i.name}` : '');
const view = (i: Item) => ({ id: i.id, name: i.name, size: i.size, webUrl: `https://sp.example${pathOf(i)}`, parentReference: { id: i.parent }, ...(i.folder ? { folder: {} } : {}), '@microsoft.graph.downloadUrl': `https://dl.example/${i.id}` });
const freeName = (parent: string, name: string) => {
  if (!child(parent, name)) return name;
  const dot = name.lastIndexOf('.'); let k = 1;
  while (child(parent, `${name.slice(0, dot)} ${k}${name.slice(dot)}`)) k++;
  return `${name.slice(0, dot)} ${k}${name.slice(dot)}`;
};
export const tree = () => [...items.values()].filter((i) => i.id !== 'root').map((i) => pathOf(i) + (i.folder ? '/' : ` (${i.size})`)).sort();

Deno.serve({ port: 9999, onListen() {} }, async (req) => {
  const u = new URL(req.url);
  const p = decodeURIComponent(u.pathname);
  db.calls.push(`${req.method} ${p}`);
  // ---- Microsoft login
  if (p.startsWith('/login/')) return json({ access_token: 'tok', expires_in: 3600 });
  // ---- upload session target (no auth header, like the real thing)
  if (p.startsWith('/upload/')) {
    const s = sessions.get(p.slice(8))!;
    if (req.method === 'DELETE') { sessions.delete(p.slice(8)); return new Response(null, { status: 204 }); }
    const [, a, b, total] = /bytes (\d+)-(\d+)\/(\d+)/.exec(req.headers.get('Content-Range')!)!;
    const body = new Uint8Array(await req.arrayBuffer());
    if (Number(a) !== s.got || body.length !== Number(b) - Number(a) + 1) return json({ error: { message: 'bad range' } }, 416);
    if ((Number(b) + 1) % (320 * 1024) !== 0 && Number(b) + 1 !== Number(total)) return json({ error: { message: 'chunk not multiple of 320 KiB' } }, 400);
    s.parts.push(body); s.got += body.length;
    if (s.got < Number(total)) return json({ nextExpectedRanges: [`${s.got}-`] }, 202);
    const it: Item = { id: `i${++n}`, name: freeName(s.parent, s.name), parent: s.parent, folder: false, size: s.got };
    items.set(it.id, it);
    return json(view(it), 201);
  }
  // ---- Graph
  if (p.startsWith('/graph/')) {
    if (req.headers.get('Authorization') !== 'Bearer tok') return json({ error: { message: 'no token' } }, 401);
    const g = p.slice('/graph/v1.0'.length);
    if (g === '/sites/SITE') return json({ displayName: 'JAK flowTracker Documents', webUrl: 'https://sp.example/sites/flowtracker' });
    const d = g.replace('/sites/SITE/drive', '');
    if (d === '/root') return json(view(items.get('root')!));
    if (d.startsWith('/root:/')) { const i = resolve(d.slice(7).split('/')); return i ? json(view(i)) : json({ error: { message: 'itemNotFound' } }, 404); }
    let m = /^\/items\/([^/:]+)\/children$/.exec(d);
    if (m && req.method === 'POST') {
      const b = await req.json();
      if (child(m[1], b.name)) return json({ error: { message: 'nameAlreadyExists' } }, 409);
      const it: Item = { id: `i${++n}`, name: b.name, parent: m[1], folder: true, size: 0 }; items.set(it.id, it); return json(view(it), 201);
    }
    if (m && req.method === 'GET') return json({ value: [...items.values()].filter((i) => i.parent === m![1]).map(view) });
    m = /^\/items\/([^/:]+):\/(.+):\/createUploadSession$/.exec(d);
    if (m) { const sid = `s${++n}`; sessions.set(sid, { parent: m[1], name: m[2], parts: [], got: 0 }); return json({ uploadUrl: `http://localhost:9999/upload/${sid}` }); }
    m = /^\/items\/([^/:]+)$/.exec(d);
    if (m) {
      const it = items.get(m[1]);
      if (!it) return json({ error: { message: 'itemNotFound' } }, 404);
      if (req.method === 'GET') return json(view(it));
      if (req.method === 'DELETE') { items.delete(it.id); return new Response(null, { status: 204 }); }
      if (req.method === 'PATCH') { const b = await req.json(); if (b.name) it.name = b.name; if (b.parentReference) it.parent = b.parentReference.id; return json(view(it)); }
    }
    return json({ error: { message: `fake graph: no route ${req.method} ${d}` } }, 400);
  }
  // ---- Supabase
  if (p === '/auth/v1/user') return req.headers.get('Authorization') === 'Bearer user-jwt' ? json({ id: 'u1', aud: 'authenticated' }) : json({ msg: 'bad jwt' }, 401);
  const one = (rows: unknown[]) => (req.headers.get('Accept') ?? '').includes('vnd.pgrst.object') ? (rows.length ? json(rows[0]) : json({ message: 'none' }, 406)) : json(rows);
  if (p.startsWith('/storage/v1/object/')) {
    if (req.method === 'DELETE') { const b = await req.json(); for (const k of b.prefixes) db.storage.delete(k); return json([]); }
    const key = p.replace(/^\/storage\/v1\/object\/(authenticated\/)?files\//, ''); // bucket "files", then the object name
    const data = db.storage.get(key);
    return data ? new Response(data, { headers: { 'Content-Type': 'application/octet-stream' } }) : json({ message: 'Object not found' }, 404);
  }
  if (p === '/rest/v1/files' && !u.searchParams.get('id')) {
    const rows = db.files.filter((f) => f.store === u.searchParams.get('store')?.replace('eq.', ''));
    const limit = Number(u.searchParams.get('limit') ?? rows.length);
    return new Response(req.method === 'HEAD' ? null : JSON.stringify(rows.slice(0, limit)), { headers: { 'Content-Type': 'application/json', 'Content-Range': `0-${rows.length - 1}/${rows.length}` } });
  }
  if (p === '/rest/v1/files') {
    const id = u.searchParams.get('id')?.replace('eq.', '');
    const svc = req.headers.get('Authorization') === 'Bearer service-key';
    // "RLS": the user sees f1, f2 (and f3, uploaded by someone else); the deleted ones disappear
    const rows = db.files.filter((f) => f.id === id);
    if (req.method === 'GET') return one(rows);
    if (req.method === 'PATCH') {
      if (!svc) return json({ message: 'rls' }, 403);
      const b = await req.json();
      for (const r of rows) if (!(u.searchParams.get('sp_item_id') === 'is.null' && r.sp_item_id)) Object.assign(r, b);
      return new Response(null, { status: 204 });
    }
    if (req.method === 'DELETE') {
      const del = rows.filter((r) => r.uploaded_by === 'u1');
      db.files = db.files.filter((f) => !del.includes(f));
      return one(del);
    }
  }
  if (p === '/rest/v1/profiles') return one([{ kind: 'internal', role: 'admin' }]);
  if (p === '/rest/v1/projects') return one([{ id: 'p1' }]);
  if (p === '/rest/v1/documents') return one([{ id: DOC, ref: db.docRef }]);
  if (p === '/rest/v1/rpc/sp_file_folder') { const b = await req.json(); return json(b.p_file === 'f2' ? docFolder() : ['ZAC', '01 Project files', 'Drawings']); }
  if (p === '/rest/v1/rpc/sp_document_folder') return json(docFolder());
  if (p === '/rest/v1/rpc/sp_project_folder') return json(['ZAC']);
  return json({ message: `fake supabase: no route ${req.method} ${p}` }, 400);
});
