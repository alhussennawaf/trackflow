import { useEffect, useMemo, useRef, useState, type KeyboardEvent } from 'react';

export type Option = { value: string; label: string; group?: string };

// A dropdown with a search box. Options with a group are shown under a heading that folds open and closed;
// typing in the search box opens every group that has a match.
export function SearchSelect({ id, value, onChange, options, placeholder, emptyOption, disabled, className, ariaLabel }: {
  id?: string;
  value: string;
  onChange: (value: string) => void;
  options: Option[];
  placeholder: string;      // shown when nothing is chosen
  emptyOption?: string;     // an option for '' (e.g. "All types"); leave out when a choice is required
  disabled?: boolean;
  className?: string;
  ariaLabel?: string;
}) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState('');
  const [shut, setShut] = useState<Set<string>>(new Set()); // groups folded by the user
  const [hi, setHi] = useState(0);
  const box = useRef<HTMLDivElement>(null);
  const search = useRef<HTMLInputElement>(null);
  const list = useRef<HTMLUListElement>(null);

  const selected = options.find((o) => o.value === value);
  const groups = useMemo(() => [...new Set(options.map((o) => o.group).filter(Boolean))] as string[], [options]);

  // close on a click outside
  useEffect(() => {
    if (!open) return;
    const away = (e: MouseEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false); };
    document.addEventListener('mousedown', away);
    return () => document.removeEventListener('mousedown', away);
  }, [open]);

  const start = () => {
    if (disabled) return;
    setQ('');
    // fold every group except the one holding the current choice
    setShut(new Set(groups.filter((g) => g !== selected?.group)));
    setOpen(true);
    setTimeout(() => search.current?.focus(), 0);
  };

  const words = q.trim().toLowerCase().split(/\s+/).filter(Boolean);
  const match = (o: Option) => words.every((w) => `${o.label} ${o.group ?? ''}`.toLowerCase().includes(w));
  const hits = options.filter(match);
  const isShut = (g: string) => !words.length && shut.has(g);

  // the rows on screen, in order: [group heading | option]
  type Row = { kind: 'group'; group: string; n: number } | { kind: 'option'; option: Option };
  const rows: Row[] = [];
  if (emptyOption && !words.length) rows.push({ kind: 'option', option: { value: '', label: emptyOption } });
  for (const o of hits.filter((o) => !o.group)) rows.push({ kind: 'option', option: o });
  for (const g of groups) {
    const inGroup = hits.filter((o) => o.group === g);
    if (!inGroup.length) continue;
    rows.push({ kind: 'group', group: g, n: inGroup.length });
    if (!isShut(g)) for (const o of inGroup) rows.push({ kind: 'option', option: o });
  }
  const picks = rows.flatMap((r, i) => (r.kind === 'option' ? [i] : []));

  useEffect(() => { setHi(picks[0] ?? 0); }, [q]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { list.current?.querySelector('.hi')?.scrollIntoView({ block: 'nearest' }); }, [hi]);

  const choose = (v: string) => { onChange(v); setOpen(false); };
  const fold = (g: string) => setShut((s) => { const n = new Set(s); if (n.has(g)) n.delete(g); else n.add(g); return n; });

  const keys = (e: KeyboardEvent) => {
    const at = picks.indexOf(hi);
    if (e.key === 'ArrowDown') { e.preventDefault(); setHi(picks[Math.min(at + 1, picks.length - 1)] ?? hi); }
    else if (e.key === 'ArrowUp') { e.preventDefault(); setHi(picks[Math.max(at - 1, 0)] ?? hi); }
    else if (e.key === 'Enter') { e.preventDefault(); const r = rows[hi]; if (r?.kind === 'option') choose(r.option.value); }
    else if (e.key === 'Escape') { e.preventDefault(); setOpen(false); }
  };

  return (
    <div className={`ss${className ? ` ${className}` : ''}`} ref={box}>
      <button id={id} type="button" className="ss-button" disabled={disabled} aria-haspopup="listbox" aria-expanded={open}
        aria-label={ariaLabel} onClick={() => (open ? setOpen(false) : start())}
        onKeyDown={(e) => { if (!open && (e.key === 'ArrowDown' || e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); start(); } }}>
        <span className={selected || (emptyOption && !value) ? '' : 'muted'}>{selected?.label ?? (emptyOption && !value ? emptyOption : placeholder)}</span>
        <span aria-hidden className="ss-arrow">▾</span>
      </button>
      {open && (
        <div className="ss-pop">
          <input ref={search} type="search" className="ss-search" placeholder="Search…" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={keys} aria-label="Search the list" />
          <ul className="ss-list" role="listbox" ref={list}>
            {rows.map((r, i) => r.kind === 'group' ? (
              <li key={`g-${r.group}`}>
                <button type="button" className="ss-group" onClick={() => fold(r.group)} aria-expanded={!isShut(r.group)}>
                  <span aria-hidden>{isShut(r.group) ? '▸' : '▾'}</span> {r.group} <small className="muted">{r.n}</small>
                </button>
              </li>
            ) : (
              <li key={`o-${r.option.value}`} role="option" aria-selected={r.option.value === value}>
                <button type="button" className={`ss-option${r.option.group ? ' in-group' : ''}${i === hi ? ' hi' : ''}${r.option.value === value ? ' on' : ''}`}
                  onMouseEnter={() => setHi(i)} onClick={() => choose(r.option.value)}>
                  {r.option.label}
                </button>
              </li>
            ))}
            {!rows.length && <li className="ss-none muted">No matches</li>}
          </ul>
        </div>
      )}
    </div>
  );
}
