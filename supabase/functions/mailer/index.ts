// JAK - flowTracker: sends the emails waiting in public.email_outbox from the JAK Microsoft 365 mailbox.
// Called every minute by pg_cron (public.kick_mailer) while an email is waiting; it is not called from the website.
// Deploy with "Verify JWT" OFF: the caller must instead send the x-mailer-secret header.
//
// Secrets (Supabase → Edge Functions → Secrets):
//   MS_TENANT_ID, MS_CLIENT_ID, MS_CLIENT_SECRET   already there for SharePoint
//   MS_MAIL_SENDER   the mailbox emails are sent from, e.g. flowtracker@jadahalkhozama.com
//   MAILER_SECRET    the value kept in Vault as "mailer_secret"
//   APP_URL          optional, default https://app.jadahalkhozama.com
// SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY are provided by Supabase.
//
// The app may send only as MS_MAIL_SENDER: Exchange "RBAC for Applications" limits its Mail.Send to that mailbox.

import { createClient } from 'npm:@supabase/supabase-js@2';

const env = (k: string) => Deno.env.get(k) ?? '';
const MS = { tenant: env('MS_TENANT_ID'), client: env('MS_CLIENT_ID'), secret: env('MS_CLIENT_SECRET') };
const SENDER = env('MS_MAIL_SENDER');
const SECRET = env('MAILER_SECRET');
const APP_URL = (env('APP_URL') || 'https://app.jadahalkhozama.com').replace(/\/+$/, '');
const GRAPH = 'https://graph.microsoft.com/v1.0';

type Email = { id: number; kind: 'request' | 'reminder'; to_email: string; to_name: string; subject: string; body: string; link: string; attempts: number };

const json = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

// constant-time compare, so the secret can't be guessed a character at a time
function same(a: string, b: string) {
  const x = new TextEncoder().encode(a), y = new TextEncoder().encode(b);
  let diff = x.length ^ y.length;
  for (let i = 0; i < Math.max(x.length, y.length); i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

async function graphToken() {
  const res = await fetch(`https://login.microsoftonline.com/${MS.tenant}/oauth2/v2.0/token`, {
    method: 'POST',
    body: new URLSearchParams({ grant_type: 'client_credentials', client_id: MS.client, client_secret: MS.secret, scope: 'https://graph.microsoft.com/.default' }),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(`Microsoft sign-in failed: ${body.error_description ?? body.error ?? res.status}`);
  return body.access_token as string;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

// Only links inside the app: the path must start with a single "/".
const appLink = (path: string) => (/^\/(?!\/)[\w\-./?=&%]*$/.test(path) ? APP_URL + path : APP_URL);

function html(e: Email) {
  const first = (e.to_name || '').split(' ')[0];
  const foot = e.kind === 'request'
    ? 'You get these emails when something in flowTracker is waiting for you or has been answered. To stop them, open the bell in flowTracker and untick "Email me".'
    : 'Report reminders follow the JAK progress-report policy for this project and can\'t be turned off.';
  return `<!doctype html><html><body style="margin:0;background:#f4f6fa;font-family:Segoe UI,Arial,sans-serif;color:#1c2536">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0"><tr><td align="center" style="padding:24px 12px">
<table role="presentation" width="560" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #dde3ec;border-radius:10px">
<tr><td style="padding:18px 24px;border-bottom:3px solid #1f3a64;font-weight:700;color:#1f3a64">JAK · flowTracker</td></tr>
<tr><td style="padding:22px 24px">
<p style="margin:0 0 12px">${first ? `Hello ${esc(first)},` : 'Hello,'}</p>
<p style="margin:0 0 8px;font-size:17px;font-weight:600">${esc(e.subject)}</p>
${e.body ? `<p style="margin:0 0 18px;white-space:pre-line;color:#44506a">${esc(e.body)}</p>` : ''}
<a href="${esc(appLink(e.link))}" style="display:inline-block;background:#1f3a64;color:#ffffff;text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600">Open in flowTracker</a>
</td></tr>
<tr><td style="padding:14px 24px;border-top:1px solid #dde3ec;font-size:12px;color:#6b7690">${esc(foot)}</td></tr>
</table></td></tr></table></body></html>`;
}

async function send(token: string, e: Email) {
  const res = await fetch(`${GRAPH}/users/${encodeURIComponent(SENDER)}/sendMail`, {
    method: 'POST',
    headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      message: {
        subject: `flowTracker: ${e.subject}`,
        body: { contentType: 'HTML', content: html(e) },
        toRecipients: [{ emailAddress: { address: e.to_email, name: e.to_name || undefined } }],
      },
      saveToSentItems: true,
    }),
  });
  if (!res.ok) {
    const b = await res.json().catch(() => ({}));
    throw new Error(`${res.status} ${b?.error?.code ?? ''} ${b?.error?.message ?? ''}`.trim());
  }
}

Deno.serve(async (req) => {
  if (req.method !== 'POST') return json(405, { error: 'POST only' });
  if (!SECRET || !same(req.headers.get('x-mailer-secret') ?? '', SECRET)) return json(401, { error: 'Not allowed' });
  if (!MS.tenant || !MS.client || !MS.secret || !SENDER) return json(503, { error: 'Email is not set up yet: add MS_MAIL_SENDER and the MS_* secrets.' });

  const db = createClient(env('SUPABASE_URL'), env('SUPABASE_SERVICE_ROLE_KEY'), { auth: { persistSession: false } });
  const { data, error } = await db.rpc('claim_emails', { p_limit: 25 });
  if (error) return json(500, { error: error.message });
  const emails = (data ?? []) as Email[];
  if (!emails.length) return json(200, { sent: 0, failed: 0 });

  let token: string;
  try { token = await graphToken(); } catch (e) {
    const msg = String((e as Error).message).slice(0, 500);
    await db.from('email_outbox').update({ last_error: msg }).in('id', emails.map((m) => m.id));
    return json(502, { error: msg });
  }

  let sent = 0, failed = 0;
  for (const e of emails) {
    try {
      await send(token, e);
      await db.from('email_outbox').update({ sent_at: new Date().toISOString(), last_error: null }).eq('id', e.id);
      sent++;
    } catch (err) {
      await db.from('email_outbox').update({ last_error: String((err as Error).message).slice(0, 500) }).eq('id', e.id);
      failed++;
    }
  }
  return json(200, { sent, failed });
});
