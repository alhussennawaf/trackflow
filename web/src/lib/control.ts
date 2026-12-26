// Shared calculations for the Document control page (board, history, reports). Dates are Saudi dates (UTC+3).
import type { RefData } from './api';
import { DONE_STATUSES, OPEN_STATUSES } from './labels';
import type { Doc } from './types';

export const riyadhDay = (s: string | null | undefined) =>
  s ? new Date(new Date(s).getTime() + 3 * 3600_000).toISOString().slice(0, 10) : '';
export const todayDay = () => riyadhDay(new Date().toISOString());

const D = (s: string) => new Date(s + 'T00:00:00Z');
const iso = (d: Date) => d.toISOString().slice(0, 10);
export const addDays = (s: string, n: number) => iso(new Date(D(s).getTime() + n * 86_400_000));

// ------------------------------------------------------------------ review buckets

// Where a document stands, as the review codes the team uses. Pending = still waiting for JAK.
export const BUCKETS = [
  { key: 'A', label: 'A · Approved', color: '#15803d' },
  { key: 'AB', label: 'AB · Conditional', color: '#0f766e' },
  { key: 'B', label: 'B · Approved as noted', color: '#0369a1' },
  { key: 'E', label: 'E · Informed', color: '#526077' },
  { key: 'C', label: 'C · Revise & resubmit', color: '#b45309' },
  { key: 'D', label: 'D · Rejected', color: '#c62828' },
  { key: 'done', label: 'Replied or closed', color: '#6d28d9' },
  { key: 'pending', label: 'Pending', color: '#4f46e5' },
] as const;
export type Bucket = (typeof BUCKETS)[number]['key'];

export function bucketOf(d: Doc): Bucket {
  if (d.review_code) return d.review_code;
  if (d.status === 'revise_resubmit') return 'C';
  if (d.status === 'rejected') return 'D';
  if (DONE_STATUSES.includes(d.status) || d.status === 'superseded') return 'done';
  return 'pending';
}
export const countBuckets = (docs: Doc[]) => {
  const c = Object.fromEntries(BUCKETS.map((b) => [b.key, 0])) as Record<Bucket, number>;
  for (const d of docs) c[bucketOf(d)]++;
  return c;
};
export const approved = (c: Record<Bucket, number>) => c.A + c.AB + c.B;
export const returned = (c: Record<Bucket, number>) => c.C + c.D;
// approval rate among documents that got an A to D code
export const approvalRate = (c: Record<Bucket, number>) => {
  const n = approved(c) + returned(c);
  return n ? Math.round((approved(c) / n) * 100) : null;
};
export const isReplied = (d: Doc) => !!(d.replied_at || d.responded_at) || bucketOf(d) !== 'pending';

// ------------------------------------------------------------------ board

export type Lane = 'assign' | 'review' | 'resubmit' | 'closed';
export const LANES: { key: Lane; title: string; hint: string }[] = [
  { key: 'assign', title: 'To assign', hint: 'Submitted, no reviewing engineer yet' },
  { key: 'review', title: 'Under review', hint: 'With the engineer, awaiting reply' },
  { key: 'resubmit', title: 'Contractor to resubmit', hint: 'Sent back, no new revision yet' },
  { key: 'closed', title: 'Closed', hint: 'Approved, informed, replied or closed' },
];

export function laneOf(d: Doc, ref: RefData, kindOf: (d: Doc) => string | undefined): Lane | null {
  if (d.status === 'draft' || d.status === 'superseded' || d.status === 'cancelled') return null;
  const kind = kindOf(d);
  if (ref.revisable.some((r) => r.review_kind === kind && r.status === d.status)) return 'resubmit';
  if (OPEN_STATUSES.includes(d.status)) return d.reviewer_id ? 'review' : 'assign';
  return 'closed';
}

// ------------------------------------------------------------------ periods for history and reports

export type Grain = 'day' | 'week' | 'month' | 'year';

// The period (from, to inclusive) that contains a day. Weeks start on Sunday.
export function periodOf(grain: Grain, day: string): { from: string; to: string } {
  const d = D(day), y = d.getUTCFullYear(), m = d.getUTCMonth();
  if (grain === 'day') return { from: day, to: day };
  if (grain === 'week') { const from = addDays(day, -d.getUTCDay()); return { from, to: addDays(from, 6) }; }
  if (grain === 'month') return { from: iso(new Date(Date.UTC(y, m, 1))), to: iso(new Date(Date.UTC(y, m + 1, 0))) };
  return { from: `${y}-01-01`, to: `${y}-12-31` };
}
export const previousPeriod = (grain: Grain, p: { from: string }) => periodOf(grain, addDays(p.from, -1));
export const nextPeriod = (grain: Grain, p: { to: string }) => periodOf(grain, addDays(p.to, 1));

export function periodLabel(grain: Grain, p: { from: string; to: string }) {
  const f = D(p.from), t = D(p.to);
  const o = (d: Date, x: Intl.DateTimeFormatOptions) => d.toLocaleDateString('en-GB', { timeZone: 'UTC', ...x });
  if (grain === 'day') return o(f, { weekday: 'short', day: 'numeric', month: 'short', year: 'numeric' });
  if (grain === 'week') return `${o(f, { day: 'numeric', month: 'short' })} – ${o(t, { day: 'numeric', month: 'short', year: 'numeric' })}`;
  if (grain === 'month') return o(f, { month: 'long', year: 'numeric' });
  return String(f.getUTCFullYear());
}

// Consecutive periods covering from..to.
export function periodsBetween(grain: Grain, from: string, to: string, max = 400) {
  const out: { from: string; to: string }[] = [];
  for (let p = periodOf(grain, from); p.from <= to && out.length < max; p = nextPeriod(grain, p)) out.push(p);
  return out;
}

export const inRange = (day: string, p: { from: string; to: string }) => !!day && day >= p.from && day <= p.to;

// Short label for chart axes.
export function periodShort(grain: Grain, p: { from: string }) {
  const f = D(p.from);
  const o = (x: Intl.DateTimeFormatOptions) => f.toLocaleDateString('en-GB', { timeZone: 'UTC', ...x });
  if (grain === 'month') return o({ month: 'short', year: '2-digit' });
  if (grain === 'year') return String(f.getUTCFullYear());
  return o({ day: 'numeric', month: 'short' });
}

// Average days from submitted to replied, for documents that have a reply (one decimal), or null.
export function avgResponse(docs: Doc[]): number | null {
  const spans = docs
    .map((d) => ({ s: d.submitted_at, r: d.replied_at ?? d.responded_at }))
    .filter((x) => x.s && x.r)
    .map((x) => (new Date(x.r!).getTime() - new Date(x.s!).getTime()) / 86_400_000)
    .filter((n) => n >= 0);
  return spans.length ? Math.round((spans.reduce((a, b) => a + b, 0) / spans.length) * 10) / 10 : null;
}
export const fmtDays = (n: number | null) => (n === null ? '—' : `${n} d`);

// Different document numbers (all revisions of one number count once).
export const uniqueDocs = (docs: Doc[]) => new Set(docs.map((d) => d.root_id ?? d.id)).size;
