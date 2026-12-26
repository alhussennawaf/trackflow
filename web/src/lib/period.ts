// Quick periods for the registers. Weeks start on Sunday (Saudi work week). Dates are yyyy-mm-dd.
export const PERIODS = [
  ['', 'All dates'], ['today', 'Today'], ['week', 'This week'], ['lastweek', 'Last week'], ['month', 'This month'],
  ['lastmonth', 'Last month'], ['3months', 'Last 3 months'], ['year', 'This year'], ['custom', 'Chosen dates'],
] as const;

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d));

export function periodRange(p: string, today = new Date(Date.now() + 3 * 3600_000)): { from: string; to: string } | null {
  const y = today.getUTCFullYear(), m = today.getUTCMonth(), d = today.getUTCDate(), wd = today.getUTCDay();
  switch (p) {
    case 'today': return { from: iso(today), to: iso(today) };
    case 'week': return { from: iso(utc(y, m, d - wd)), to: iso(utc(y, m, d - wd + 6)) };
    case 'lastweek': return { from: iso(utc(y, m, d - wd - 7)), to: iso(utc(y, m, d - wd - 1)) };
    case 'month': return { from: iso(utc(y, m, 1)), to: iso(utc(y, m + 1, 0)) };
    case 'lastmonth': return { from: iso(utc(y, m - 1, 1)), to: iso(utc(y, m, 0)) };
    case '3months': return { from: iso(utc(y, m - 2, 1)), to: iso(utc(y, m + 1, 0)) };
    case 'year': return { from: iso(utc(y, 0, 1)), to: iso(utc(y, 11, 31)) };
    default: return null;
  }
}

// Whole days between two timestamps (Saudi dates), or null.
export function daysBetween(a: string | null, b: string | null) {
  if (!a || !b) return null;
  const day = (s: string) => Math.floor((new Date(s).getTime() + 3 * 3600_000) / 86_400_000);
  return day(b) - day(a);
}
