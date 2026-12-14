import { useReportPolicy, useRefData, useSaveSchedule, useSetEngineer } from '../lib/api';
import { ROLE_LABEL } from '../lib/labels';
import { errorText } from '../lib/supabase';
import { PROGRESS_TYPES } from './HomeCharts';
import { useToast } from './ui';

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const DEFAULTS: Record<string, { due_day: number; due_time: string }> = {
  DPR: { due_day: 1, due_time: '10:00' },
  WPR: { due_day: 0, due_time: '12:00' },
  MPR: { due_day: 5, due_time: '10:00' },
  QPR: { due_day: 10, due_time: '10:00' },
  YPR: { due_day: 15, due_time: '10:00' },
};
const DAY_TEXT: Record<string, string> = { MPR: 'of every month', QPR: 'of January, April, July and October', YPR: 'of January' };

// A project's progress-report policy: which internal reports are required, when, and who writes them.
// Saved as soon as something changes (managers only; the database checks it too).
export function ReportPolicy({ projectId }: { projectId: string }) {
  const ref = useRefData();
  const policy = useReportPolicy(projectId);
  const save = useSaveSchedule(projectId);
  const setEngineer = useSetEngineer(projectId);
  const toast = useToast();
  const fail = (e: unknown) => toast(errorText(e), 'bad');

  const staff = (ref.data?.profiles ?? []).filter((p) => p.kind === 'internal' && p.active
    && ref.data!.members.some((m) => m.project_id === projectId && m.profile_id === p.id));
  const engineers = policy.data?.engineers ?? [];

  return (
    <fieldset className="checks report-policy">
      <legend>Progress reports (JAK internal)</legend>
      <p className="muted small">Saved as soon as you change something. The engineers below get a reminder in the app and by email on the due day if nothing is in yet, and every working day once a report is late. Times are Saudi time; Friday and Saturday are not working days.</p>
      {PROGRESS_TYPES.map((t) => {
        const s = policy.data?.schedules.find((x) => x.doc_type === t.code);
        const v = s ? { due_day: s.due_day, due_time: s.due_time.slice(0, 5) } : DEFAULTS[t.code];
        const put = (patch: Partial<typeof v>, required = true) =>
          save.mutateAsync({ doc_type: t.code, required, ...v, ...patch }).catch(fail);
        return (
          <div key={t.code} className="policy-row">
            <label className="check">
              <input type="checkbox" checked={!!s} disabled={policy.isLoading || save.isPending} onChange={(e) => put({}, e.target.checked)} />
              {t.name} <span className="muted">· {t.code}</span>
            </label>
            {s && (
              <span className="policy-when">
                {t.code === 'DPR' && <>due the next working day by</>}
                {t.code === 'WPR' && (
                  <>due every{' '}
                    <select aria-label="Weekly report due day" value={v.due_day} onChange={(e) => put({ due_day: +e.target.value })}>
                      {WEEKDAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}
                    </select>{' '}by</>
                )}
                {DAY_TEXT[t.code] && (
                  <>due on day{' '}
                    <input aria-label={`${t.name} report due day`} type="number" min={1} max={28} value={v.due_day} style={{ width: '4.2rem' }}
                      onChange={(e) => { const n = Math.min(28, Math.max(1, Math.round(+e.target.value || 1))); if (n !== v.due_day) put({ due_day: n }); }} />{' '}
                    {DAY_TEXT[t.code]} by</>
                )}{' '}
                <input aria-label={`${t.name} report due time`} type="time" value={v.due_time}
                  onChange={(e) => { if (e.target.value && e.target.value !== v.due_time) put({ due_time: e.target.value }); }} />
              </span>
            )}
          </div>
        );
      })}

      <p className="policy-sub"><strong>Responsible engineers</strong> <span className="muted small">(JAK staff on this project; tick one or more)</span></p>
      {!staff.length && <p className="muted small">Add JAK staff to the project above and save first.</p>}
      {staff.map((p) => (
        <label key={p.id} className="check">
          <input type="checkbox" checked={engineers.includes(p.id)} disabled={policy.isLoading || setEngineer.isPending}
            onChange={(e) => setEngineer.mutateAsync({ profile_id: p.id, on: e.target.checked }).catch(fail)} />
          {p.full_name || p.email} <span className="muted">· {ROLE_LABEL[p.role]}</span>
        </label>
      ))}
    </fieldset>
  );
}
