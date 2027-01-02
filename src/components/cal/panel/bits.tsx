/* KANBO — Calendar panels: the small pieces they share. */
import { useEffect, useId, useMemo, useRef, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { IconName } from "../../../data/types";
import { clock } from "../../../lib/cal/days";
import { lengthWords, readClock, typedClock, zoneChoices, zoneName, zoneOffset } from "../../../lib/cal/words";
import { Icon, Kbd } from "../../primitives";
import { Popover, type PopoverAlign } from "../../primitives/Popover";

/** What's in the box somebody is in goes into the form now, as it does when they leave it: before the form is sent */
export function letGo(): void {
  const el = document.activeElement; if (!(el instanceof HTMLElement) || el === document.body) return;
  flushSync(() => el.blur()); if (el.isConnected) el.focus({ preventScroll: true });
}

/** A time that couldn't be read is still in its box: nothing is sent before that's put right, or it would be sent with the old one. Goes to it */
export function unread(): boolean {
  const el = document.querySelector<HTMLInputElement>('.kcp-time[aria-invalid="true"]'); el?.focus(); return !!el;
}

/** A name that's typed and hasn't been picked is no guest yet: whoever it can only mean is asked in (PeopleField says who that is). Otherwise
 *  nothing is sent without them: goes to the box, which says so */
export const asked: { now: (() => boolean) | null } = { now: null };
export const unasked = (): boolean => { const ok = asked.now ? flushSync(asked.now) : true; return !ok; };

/** A number. It can be emptied and typed again: what's in it counts once it is one */
export function NumberField({ value, max, label, onChange }: { value: number; max: number; label: string; onChange(n: number): void }) {
  const [text, setText] = useState<string | null>(null), read = (v: string) => { const n = Math.round(+v); return v.trim() && n >= 1 ? Math.min(max, n) : null; };
  return <input className="kfield kcp-num" data-size="sm" type="number" min={1} max={max} aria-label={label} value={text ?? value} onChange={(e) => { setText(e.target.value); const n = read(e.target.value); if (n !== null && n !== value) onChange(n); }} onBlur={() => setText(null)} />;
}

/** what a move to another account does */
export const AWAY = "In another account it's made again there and deleted here. Guests are asked again.";
/** one line of a menu. on: one of several that can be picked, and whether it is */
export function Item({ on, many, icon, kbd, tone, note, disabled, onClick, children }: { on?: boolean; many?: boolean; icon?: IconName; kbd?: string; tone?: "danger"; note?: ReactNode; disabled?: boolean; onClick(): void; children: ReactNode }) {
  return (
    <button type="button" className="kmenu-item" role={on === undefined ? "menuitem" : many ? "menuitemcheckbox" : "menuitemradio"} aria-checked={on} data-tone={tone} disabled={disabled} onClick={onClick}>
      {icon && <Icon name={icon} size={16} sw={1.75} />}<span className="kcp-itemtext">{children}</span>
      {note != null && <span className="kcp-itemnote">{note}</span>}{kbd && <Kbd>{kbd}</Kbd>}{on && <Icon name="check" size={14} sw={2} className="kmenu-check" />}
    </button>
  );
}

/** a word with a small arrow that opens a menu. What's picked closes it */
export function Pick({ label, text, icon, children, align = "start", disabled, quiet, width = 200 }: { label: string; text: ReactNode; icon?: IconName; children(close: () => void): ReactNode; align?: PopoverAlign; disabled?: boolean; quiet?: boolean; width?: number }) {
  const [open, setOpen] = useState(false), ref = useRef<HTMLButtonElement>(null);
  if (disabled) return <span className="kcp-pick" data-still="true"><span className="sr-only">{label}: </span>{icon && <Icon name={icon} size={14} sw={1.75} />}<span className="kcp-picktext">{text}</span></span>;
  return (
    <>
      <button ref={ref} type="button" className="kcp-pick" data-quiet={quiet || undefined} aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        <span className="sr-only">{label}: </span>{icon && <Icon name={icon} size={14} sw={1.75} />}<span className="kcp-picktext">{text}</span><Icon name="chevronDown" size={12} sw={2} />
      </button>
      <Popover open={open} anchorRef={ref} onClose={() => setOpen(false)} label={label} align={align} minWidth={width} maxHeight={420}>{children(() => setOpen(false))}</Popover>
    </>
  );
}

/** a part of a panel that folds away */
export function Fold({ name, title, folded, onFold, action, children }: { name: string; title: ReactNode; folded: readonly string[]; onFold(next: string[]): void; action?: ReactNode; children: ReactNode }) {
  const shut = folded.includes(name);
  return (
    <section className="kcp-fold">
      <div className="kcp-foldhead">
        <h3><button type="button" aria-expanded={!shut} onClick={() => onFold(shut ? folded.filter((x) => x !== name) : [...folded, name])}><Icon name={shut ? "chevronRight" : "chevronDown"} size={12} sw={2} /><span>{title}</span></button></h3>{action}
      </div>
      {!shut && children}
    </section>
  );
}

/** A time. Typed as people write one ("9", "2.15pm", "half 2"), or picked from a list; on a phone, its own wheel. What can't be read stays in
 *  the box and says so. from: this is an end, and the list says how long each makes it. */
export function TimeField({ value, onChange, label, twelve, narrow, from, disabled }: { value: number; onChange(minute: number): void; label: string; twelve: boolean; narrow: boolean; from?: number; disabled?: boolean }) {
  const [text, setText] = useState<string | null>(null), [bad, setBad] = useState(false), [open, setOpen] = useState(false), why = useId(), ref = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const times = useMemo(() => Array.from({ length: from === undefined ? 96 : 48 }, (_, i) => (from === undefined ? i * 15 : from + (i < 4 ? (i + 1) * 15 : (i - 1) * 30)) % 1440), [from]);
  useEffect(() => { if (open) list.current?.querySelector('[data-at="true"]')?.scrollIntoView?.({ block: "center" }); }, [open]);
  const shown = clock(value, twelve), near = times.reduce((a, t) => (Math.abs(t - value) < Math.abs(a - value) ? t : a), times[0]);
  const back = () => { setText(null); setBad(false); setOpen(false); };
  const keep = () => {
    const m = text?.trim() ? typedClock(text, from) : value;
    if (m === null) { setBad(true); setOpen(false); return; }
    back(); if (m !== value) onChange(m);
  };
  if (disabled) return <span className="kcp-time" data-still="true"><span className="sr-only">{label}: </span>{shown}</span>;
  if (narrow) return <input type="time" className="kfield kcp-time" aria-label={label} value={clock(value)} onChange={(e) => { const m = readClock(e.target.value); if (m !== null) onChange(m); }} />;
  return (
    <>
      <input ref={ref} className="kfield kcp-time" data-size="sm" aria-label={label} aria-invalid={bad || undefined} aria-describedby={bad ? why : undefined} value={text ?? shown} inputMode="text" autoComplete="off" spellCheck={false}
        onFocus={(e) => { e.target.select(); }} onClick={() => setOpen(true)} onChange={(e) => { setText(e.target.value); setBad(false); setOpen(false); }} onBlur={keep}
        onKeyDown={(e) => {
          if (e.key === "Enter") { e.preventDefault(); if (text !== null) keep(); else setOpen((o) => !o); }
          else if (e.key === "Escape" && (text !== null || open)) { e.stopPropagation(); back(); }
          else if (e.key === "ArrowUp" || e.key === "ArrowDown") { e.preventDefault(); back(); onChange((value + (e.key === "ArrowUp" ? 1425 : 15)) % 1440); }
        }} />
      <Popover open={open} anchorRef={ref} onClose={() => setOpen(false)} role="listbox" label={label} autoFocus={false} minWidth={from === undefined ? 96 : 150} maxHeight={240}>
        <div ref={list}>{times.map((t, i) => (
          <button key={i} type="button" className="kmenu-item kcp-timeopt" role="option" tabIndex={-1} aria-selected={t === value} data-at={t === near} onClick={() => { back(); if (t !== value) onChange(t); }}>
            {clock(t, twelve)}{from !== undefined && <>{" "}<span className="kcp-itemnote">{lengthWords((t - from + 1440) % 1440 || 1440)}</span></>}
          </button>))}</div>
      </Popover>
      {bad && <span id={why} role="alert" className="kcp-timebad">Kanbo can’t read that as a time. Try 14:30 or 2.30pm.</span>}
    </>
  );
}

/** ↓ and ↑ through what a box has found, Enter for the one it's at */
export function useList<T>(found: T[], take: (x: T) => void) {
  const [raw, setRaw] = useState(0), [moved, setMoved] = useState(false), at = Math.min(raw, Math.max(0, found.length - 1)), setAt = (n: number) => { setRaw(n); setMoved(false); };
  return {
    at, setAt, /** an arrow has been used: the one it's at was meant */ moved,
    onKey(e: KeyboardEvent): boolean {
      if (!found.length) return false;
      if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); setRaw((at + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length); setMoved(true); return true; }
      if (e.key === "Enter") { e.preventDefault(); take(found[at]); setAt(0); return true; }
      return false;
    },
  };
}

/** every zone there is, by its town, with the time there now */
export function ZoneMenu({ open, anchorRef, onClose, now, twelve, onPick, chosen, align = "start", first, names }: { open: boolean; anchorRef: RefObject<HTMLElement>; onClose(): void; now: number; twelve: boolean; onPick(zone: string): void; chosen: string[]; align?: PopoverAlign; /** these before all the others, until something is typed; and what somebody calls them */ first?: string[]; names?: Record<string, string> }) {
  const [q, setQ] = useState(""), box = useRef<HTMLInputElement>(null), list = useRef<HTMLDivElement>(null);
  const top = first?.join(" ") ?? "", found = useMemo(() => {
    if (!open) return [];
    const all = zoneChoices(q, now), own = q || !top ? [] : top.split(" ").map((zone) => ({ zone, name: zoneName(zone), offset: zoneOffset(zone, now) }));
    return [...own, ...all.filter((z) => !own.some((o) => o.zone === z.zone))].slice(0, q ? 60 : 600);
  }, [open, q, now, top]);
  const pick = (z: { zone: string }) => { onPick(z.zone); setQ(""); onClose(); }, keys = useList(found, pick);
  useEffect(() => { if (open) list.current?.querySelector('[data-at="true"]')?.scrollIntoView?.({ block: "nearest" }); }, [keys.at, open]);
  const time = (zone: string) => new Intl.DateTimeFormat("en-GB", { timeZone: zone, hour: "numeric", minute: "2-digit", hour12: twelve }).format(now);
  return (
    <Popover open={open} anchorRef={anchorRef} onClose={() => { setQ(""); onClose(); }} role="dialog" label="Choose a time zone" minWidth={272} initialFocus={box} align={align} style={{ overflow: "hidden" }}>
      <input ref={box} className="kfield kcp-find" data-variant="search" aria-label="Find a time zone" placeholder="City or country" value={q} onChange={(e) => { setQ(e.target.value); keys.setAt(0); }} onKeyDown={(e) => { keys.onKey(e); }} role="combobox" aria-expanded="true" aria-controls="kcp-zones" aria-activedescendant={found.length ? `kcp-zone-${keys.at}` : undefined} />
      <div ref={list} id="kcp-zones" role="listbox" aria-label="Time zones" className="kcp-zones">
        {found.map((z, i) => (
          <button key={z.zone} id={`kcp-zone-${i}`} type="button" className="kmenu-item" role="option" tabIndex={-1} aria-selected={chosen.includes(z.zone)} data-at={i === keys.at} onClick={() => pick(z)}>
            <span className="kcp-itemtext">{names?.[z.zone] ?? z.name}</span><span className="kcp-itemnote">{z.offset}</span><span className="kcp-itemnote kcp-itemtime">{time(z.zone)}</span>
          </button>))}
        {!found.length && <p className="kcp-none">Nothing called that. Try the biggest city nearby.</p>}
      </div>
    </Popover>
  );
}
export const zoneLabel = (zone: string, at: number) => `${zoneName(zone)} (${zoneOffset(zone, at)})`;
