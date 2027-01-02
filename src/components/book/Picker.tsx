/* ============================================================
   KANBO — a booking link's page: choosing a time. A month with the
   days that have any, the times of the day that's chosen, and the
   zone they're in. What's asked of the server is a month at a time.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { hoursOf, lengthWords, weekBegins, zoneChoices, type Answer, type BookingPage, type Failed } from "../../lib/booking";
import { addDays, addMonths, clock, dayAt, dayFull, instantOf, minuteAt, monthFull, monthGrid, monthOf, weekdayShort } from "../../lib/cal/days";
import { Icon } from "../primitives/Icon";
import { Button, IconButton } from "../primitives/kit";

export interface Span { start: number; end: number }
/** What's free in a month: asked again when the month, the zone or the length changes, and when somebody comes back to the page. */
export interface Times {
  month: string; go(month: string): void;
  /** null: on its way */
  times: number[] | null;
  page: BookingPage | null;
  failure: Failed | null;
  again(): void;
}
const firstOf = (day: string) => `${monthOf(day)}-01`;
/** The months there can be a time in, for whoever is looking: the link's days are in its own zone, and its first or last may be in another month here. */
export const monthsOf = (p: Pick<BookingPage, "first" | "last" | "zone">, zone: string) => ({
  first: firstOf(dayAt(Math.max(Date.now(), instantOf(p.first, 0, p.zone)), zone)), last: firstOf(dayAt(instantOf(addDays(p.last, 1), 0, p.zone) - 1, zone)),
});
export function useTimes(ask: (s: Span) => Promise<Answer<{ page: BookingPage | null; times?: string[] }>>, zone: string, on = true): Times {
  const [month, setMonth] = useState(() => firstOf(dayAt(Date.now(), zone)));
  const [got, setGot] = useState<{ for: string; times: number[] } | null>(null), [page, setPage] = useState<BookingPage | null>(null), [failure, setFailure] = useState<Failed | null>(null);
  const [n, setN] = useState(0), key = `${month}|${zone}`, latest = useRef(ask), skips = useRef(3), at = useRef(0);
  latest.current = ask;
  // (another length: the same month, asked anew)
  useEffect(() => { setGot(null); }, [ask]);
  useEffect(() => {
    if (!on) return;
    let alive = true;
    void latest.current({ start: instantOf(month, 0, zone), end: instantOf(addMonths(month, 1), 0, zone) }).then((r) => {
      if (!alive) return;
      at.current = Date.now();
      if (!r.ok) { setFailure(r); return; }
      const times = (r.times ?? []).map((t) => Date.parse(t));
      setFailure(null); setPage(r.page);
      // it opens where there's something to choose: later this year, if that's where the first time is
      if (r.page && !times.length && skips.current-- > 0) {
        const all = monthsOf(r.page, zone), next = all.first > month ? all.first : addMonths(month, 1);
        if (next <= all.last) { setMonth(next); return; }
      }
      setGot({ for: `${month}|${zone}`, times });
    });
    return () => { alive = false; };
  }, [month, zone, ask, n, on]);
  const again = useCallback(() => setN((x) => x + 1), []);
  // the page was left open and looked at again: what was free then may not be
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible" && at.current && Date.now() - at.current > 120_000) again(); };
    document.addEventListener("visibilitychange", back); window.addEventListener("online", again);
    return () => { document.removeEventListener("visibilitychange", back); window.removeEventListener("online", again); };
  }, [again]);
  return { month, go: (m) => { skips.current = 0; setMonth(m); }, times: got?.for === key ? got.times : null, page, failure, again };
}

const still = () => typeof window.matchMedia === "function" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
export function Picker({ t, page, zone, onZone, twelve, length, now, onPick }: {
  t: Times; page: BookingPage; zone: string; onZone(z: string): void; twelve: boolean; length: number;
  /** when a booking that's being moved is now: it isn't offered as a new time */
  now?: number;
  onPick(start: number): void;
}) {
  const [day, setDay] = useState<string | null>(null), grid = useRef<HTMLDivElement>(null), list = useRef<HTMLDivElement>(null), begins = useMemo(weekBegins, []);
  const byDay = useMemo(() => { const m = new Map<string, number[]>(); for (const x of t.times ?? []) if (x !== now) { const d = dayAt(x, zone); m.set(d, [...(m.get(d) ?? []), x]); } return m; }, [t.times, zone, now]);
  const days = useMemo(() => [...byDay.keys()], [byDay]), chosen = day && byDay.has(day) ? day : days[0] ?? null, today = dayAt(Date.now(), zone);
  const { first, last } = monthsOf(page, zone), none = t.times !== null && !days.length;
  const choose = (d: string) => {
    setDay(d);
    // (on a phone the times are under the month)
    requestAnimationFrame(() => { const el = list.current, box = el?.getBoundingClientRect(); if (el && box && box.top > window.innerHeight - 180) el.scrollIntoView?.({ block: "start", behavior: still() ? "auto" : "smooth" }); });
  };
  const keys = (e: KeyboardEvent) => {
    const by = ({ ArrowLeft: -1, ArrowRight: 1, ArrowUp: -7, ArrowDown: 7 } as Record<string, number>)[e.key]; if (!by || !chosen) return;
    e.preventDefault();
    // to the next day that has any times, that way; up and down to the same weekday when it has
    const to = Math.abs(by) === 7 && byDay.has(addDays(chosen, by)) ? addDays(chosen, by) : by > 0 ? days.find((d) => d > chosen && (by === 1 || d >= addDays(chosen, 7))) : [...days].reverse().find((d) => d < chosen && (by === -1 || d <= addDays(chosen, -7)));
    if (to) { setDay(to); grid.current?.querySelector<HTMLElement>(`[data-day="${to}"]`)?.focus(); }
  };
  return (
    <div className="kbook-pick">
      <section className="kbook-month" aria-label="Choose a day" aria-busy={t.times === null || undefined}>
        <header className="kbook-month-head">
          <h2 className="kbook-h2" aria-live="polite">{monthFull(t.month)}</h2>
          <IconButton icon="chevronLeft" label="The month before" disabled={t.month <= first} onClick={() => t.go(addMonths(t.month, -1))} />
          <IconButton icon="chevronRight" label="The month after" disabled={t.month >= last} onClick={() => t.go(addMonths(t.month, 1))} />
        </header>
        <div className="kbook-grid" ref={grid} onKeyDown={keys} data-wait={t.times === null || undefined}>
          {monthGrid(t.month, begins).slice(0, 7).map((d) => <span key={d} className="kbook-wd" aria-hidden="true">{weekdayShort(d)}</span>)}
          {monthGrid(t.month, begins).map((d) => monthOf(d) !== monthOf(t.month) ? <span key={d} aria-hidden="true" /> : (
            <button key={d} type="button" className="kbook-day" data-day={d} data-today={d === today || undefined} disabled={!byDay.has(d)} aria-pressed={d === chosen} tabIndex={d === chosen ? 0 : -1}
              aria-label={`${dayFull(d)}${byDay.has(d) ? "" : ", nothing free"}`} onClick={() => choose(d)}>{Number(d.slice(8))}</button>
          ))}
        </div>
        {none && (
          <div className="kbook-none">
            <p>{now ? "There’s no other free time" : "Nothing is free"} in {monthFull(t.month).split(" ")[0]}.</p>
            {t.month < last && <Button size="sm" iconRight="arrowRight" onClick={() => t.go(addMonths(t.month, 1))}>{monthFull(addMonths(t.month, 1))}</Button>}
          </div>
        )}
        <Zone zone={zone} onZone={onZone} theirs={page.zone} twelve={twelve} />
      </section>
      <section className="kbook-times" ref={list} aria-label="Choose a time" aria-live="polite">
        {t.failure && t.times === null ? (
          <div className="kbook-none"><p>{t.failure.message}</p><Button size="sm" icon="refresh" onClick={t.again}>Try again</Button></div>
        ) : t.times === null ? (
          <><span className="kskel kbook-skel-h" /><p className="sr-only">Looking for free times…</p>{[0, 1, 2, 3, 4].map((i) => <span key={i} className="kskel kbook-skel" />)}</>
        ) : chosen ? (
          <>
            <h2 className="kbook-h2">{dayFull(chosen)}</h2>
            <div className="kbook-list">
              {byDay.get(chosen)!.map((x) => <button key={x} type="button" className="kbook-time" aria-label={`${hoursOf(x, x + length * 60_000, zone, twelve)}, ${lengthWords(length)}`} onClick={() => onPick(x)}>{clock(minuteAt(x, zone), twelve)}</button>)}
            </div>
          </>
        ) : null}
      </section>
    </div>
  );
}

/** The zone the times are said in: where they are, unless they say otherwise. */
function Zone({ zone, onZone, theirs, twelve }: { zone: string; onZone(z: string): void; theirs: string; twelve: boolean }) {
  const [all, setAll] = useState(() => [{ id: zone, label: zone }]);
  // (hundreds of them: after the page is there)
  useEffect(() => { const t = setTimeout(() => setAll(zoneChoices(twelve, zone, theirs)), 50); return () => clearTimeout(t); }, [zone, theirs, twelve]);
  const label = all.find((z) => z.id === zone)?.label ?? zone;
  return (
    <label className="kbook-zone">
      <Icon name="clock" size={14} sw={1.75} />
      <span className="sr-only">The times are in this time zone:</span>
      <span className="kbook-zone-name" aria-hidden="true">{label}</span><Icon name="chevronDown" size={14} sw={1.75} />
      <select value={zone} onChange={(e) => onZone(e.target.value)}>{all.map((z) => <option key={z.id} value={z.id}>{z.label}</option>)}</select>
    </label>
  );
}
