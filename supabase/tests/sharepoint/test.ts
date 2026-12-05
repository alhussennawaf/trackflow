// Runs the real Edge Function against fake Microsoft Graph and Supabase servers and walks through every action.
// deno run --node-modules-dir=none -A supabase/tests/sharepoint/test.ts
import { db, tree } from './fake.ts';

for (const [k, v] of Object.entries({
  SUPABASE_URL: 'http://localhost:9999', SUPABASE_ANON_KEY: 'anon-key', SUPABASE_SERVICE_ROLE_KEY: 'service-key',
  MS_TENANT_ID: 'TENANT', MS_CLIENT_ID: 'CLIENT', MS_CLIENT_SECRET: 'SECRET', SP_SITE_ID: 'SITE',
  GRAPH_URL: 'http://localhost:9999/graph/v1.0', MS_LOGIN_URL: 'http://localhost:9999/login', SP_UPLOAD_HOSTS: 'localhost:9999',
})) Deno.env.set(k, v);
await import('../../functions/sharepoint/index.ts');
await new Promise((r) => setTimeout(r, 300));

let failures = 0;
const ok = (cond: unknown, label: string, extra?: unknown) => {
  console.log(`${cond ? 'ok  ' : 'FAIL'} ${label}${cond ? '' : ' ' + JSON.stringify(extra)}`);
  if (!cond) failures++;
};
async function call(action: string, args: Record<string, unknown> = {}, jwt = 'user-jwt') {
  const res = await fetch('http://localhost:8000', {
    method: 'POST', headers: { Authorization: `Bearer ${jwt}`, 'Content-Type': 'application/json', Origin: 'https://app.jadahalkhozama.com' },
    body: JSON.stringify({ action, ...args }),
  });
  return { status: res.status, body: await res.json(), cors: res.headers.get('Access-Control-Allow-Origin') };
}
// the same chunk loop as web/src/lib/api.ts
async function send(uploadUrl: string, chunkSize: number, size: number) {
  const file = new Blob([new Uint8Array(size).fill(7)]);
  let item: { id?: string } = {};
  for (let start = 0; start < file.size || start === 0; start += chunkSize) {
    const end = Math.min(start + chunkSize, file.size);
    const res = await fetch(uploadUrl, { method: 'PUT', headers: { 'Content-Range': `bytes ${start}-${Math.max(end - 1, 0)}/${file.size}` }, body: file.slice(start, end) });
    if (!res.ok) throw new Error(`chunk failed ${res.status} ${await res.text()}`);
    if (res.status === 200 || res.status === 201) item = await res.json();
    if (end >= file.size) break;
  }
  return item.id!;
}

const ping = await call('ping');
ok(ping.status === 200 && ping.body.site === 'JAK flowTracker Documents', 'ping reaches the site', ping);
ok(ping.cors === 'https://app.jadahalkhozama.com', 'answers the website (CORS)');
ok((await call('ping', {}, 'bad-jwt')).status === 401, 'refuses requests without a valid sign-in');
ok((await call('nope')).status === 400, 'refuses unknown actions');

// a 7 MB drawing: two pieces
const up = await call('upload', { file_id: 'f1' });
ok(up.status === 200 && up.body.chunkSize % (320 * 1024) === 0, 'upload gives a one-time link and a valid piece size', up);
const i1 = await send(up.body.uploadUrl, up.body.chunkSize, 7_000_000);
const done = await call('complete', { file_id: 'f1', item_id: i1 });
ok(done.status === 200 && db.files.find((f) => f.id === 'f1')!.sp_item_id === i1, 'complete records the SharePoint item', done);
ok(tree().includes('/ZAC/01 Project files/Drawings/Site plan.dwg (7000000)'), 'the drawing is in ZAC/01 Project files/Drawings', tree());
ok((await call('complete', { file_id: 'f1', item_id: i1 })).status === 409, 'a finished upload cannot be completed again');
ok((await call('upload', { file_id: 'f3' })).status === 403, 'only the person who added a file can upload it');

const open = await call('open', { file_id: 'f1' });
ok(open.status === 200 && open.body.url === `https://dl.example/${i1}`, 'open returns a download link', open);
ok((await call('open', { file_id: 'missing' })).status === 404, 'a file the person cannot see does not exist for them');

// an attachment on a draft MIR
const up2 = await call('upload', { file_id: 'f2' });
const i2 = await send(up2.body.uploadUrl, up2.body.chunkSize, 1000);
ok((await call('complete', { file_id: 'f2', item_id: i1 })).status === 400, 'complete refuses an item that is not this upload');
ok((await call('complete', { file_id: 'f2', item_id: i2 })).status === 200, 'the draft attachment is recorded');
ok(tree().includes('/ZAC/02 Contractors/ADD - Address MEP/Incoming/MIR/Draft d1aaaaaa/mix design-.pdf (1000)'), 'draft files go to a Draft folder, with a safe name', tree());

// submitted: the folder takes the number
db.docRef = 'ZAC-MIR-ADD-PL-WS-GL-001-0';
ok((await call('file-document', { document_id: 'd1aaaaaa-0000-0000-0000-000000000000' })).status === 200, 'file-document runs after submit');
ok(tree().includes('/ZAC/02 Contractors/ADD - Address MEP/Incoming/MIR/ZAC-MIR-ADD-PL-WS-GL-001-0/mix design-.pdf (1000)')
   && !tree().some((t) => t.includes('Draft d1aaaaaa')), 'the Draft folder is renamed to the reference number', tree());
const open2 = await call('open', { file_id: 'f2' });
ok(open2.body.url === `https://dl.example/${i2}`, 'the file still opens after the folder was renamed');

ok((await call('setup-project', { project_id: 'p1' })).status === 200
   && ['/ZAC/01 Project files/Specifications/', '/ZAC/01 Project files/Photos/', '/ZAC/02 Contractors/'].every((t) => tree().includes(t)), 'setup-project creates the folders', tree());

ok((await call('delete', { file_id: 'f3' })).status === 403, "cannot delete someone else's file");
ok((await call('delete', { file_id: 'f1' })).status === 200 && !tree().some((t) => t.includes('Site plan')) && !db.files.some((f) => f.id === 'f1'),
   'delete removes the record and the SharePoint file');

// backup route: the pieces go through the function (as the website does when the browser is blocked)
async function sendViaServer(fileId: string, uploadUrl: string, chunkSize: number, size: number, url = uploadUrl) {
  const file = new Blob([new Uint8Array(size).fill(3)]);
  let item: { id?: string } | null = null;
  for (let start = 0; start < size; start += chunkSize) {
    const end = Math.min(start + chunkSize, size);
    const res = await fetch('http://localhost:8000', {
      method: 'POST',
      headers: { Authorization: 'Bearer user-jwt', 'Content-Type': 'application/octet-stream', 'x-action': 'chunk', 'x-file-id': fileId,
                 'x-upload-url': url, 'x-content-range': `bytes ${start}-${end - 1}/${size}` },
      body: file.slice(start, end),
    });
    const b = await res.json();
    if (!res.ok) return { status: res.status, error: b.error };
    item = b.item ?? item;
  }
  return { status: 200, item };
}
const up6 = await call('upload', { file_id: 'f6' });
ok((await sendViaServer('f6', up6.body.uploadUrl, up6.body.chunkSize, 6_000_000, 'https://evil.example/upload/x')).status === 400,
   'the backup route only forwards to SharePoint upload links');
const via = await sendViaServer('f6', up6.body.uploadUrl, up6.body.chunkSize, 6_000_000);
ok(via.status === 200 && via.item?.id, 'a 6 MB file uploads through the backup route', via);
ok((await call('complete', { file_id: 'f6', item_id: via.item!.id })).status === 200 && tree().includes('/ZAC/01 Project files/Drawings/via server.pdf (6000000)'),
   'and is recorded like a direct upload', tree());

// move existing files out of Supabase storage
const mig = await call('migrate', { limit: 5 });
ok(mig.status === 200 && mig.body.moved === 1 && mig.body.failed.length === 1 && mig.body.failed[0].name === 'lost.pdf' && mig.body.remaining === 1,
   'migrate moves what it can and reports what it cannot', mig);
const f4 = db.files.find((f) => f.id === 'f4')!;
ok(f4.store === 'sharepoint' && f4.sp_item_id && tree().includes('/ZAC/01 Project files/Drawings/old spec.pdf (5000000)') && !db.storage.has('files/f4/old_spec.pdf'),
   'a moved file is in SharePoint, recorded, and removed from Supabase storage', { f4, tree: tree() });
ok((await call('open', { file_id: 'f4' })).body.url === `https://dl.example/${f4.sp_item_id}`, 'a moved file opens from SharePoint');

console.log('\n' + tree().join('\n'));
console.log(failures ? `\n${failures} FAILED` : '\nAll Edge Function checks passed.');
Deno.exit(failures ? 1 : 0);
