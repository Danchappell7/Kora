/* ============================================================
   KANBO — Calendar: teammates' busy times beside yours. Somebody
   picked is looked at for now, and Esc takes them away again; a
   pinned one stays (prefs.beside). What's shown is what their
   calendar lets your account see: often only that they're busy.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CalPrefs } from "../../../lib/cal/prefs";
import { sameEmail } from "../../../lib/cal/people";
import type { BusyBlock, CalendarData } from "../../../lib/cal/types";
import type { CalPerson } from "../parts";

export interface Mate {
  email: string; name: string; id?: string; color: string; pinned: boolean;
  /** null: still being asked; false: their calendar isn't shared with any of your accounts; "failed": it couldn't be asked just now */
  shown: boolean | null | "failed";
}
export interface Mates {
  all: Mate[]; blocks: BusyBlock[];
  add(email: string): void; drop(email: string): void; pin(email: string, on: boolean): void;
  /** the ones looked at for now go. false: there were none */
  clear(): boolean;
}
/** (told apart from each other, and from most calendars; none is the signal red) */
const COLOURS = ["#0e7490", "#b45309", "#7c3aed", "#15803d", "#be185d", "#4d7c0f", "#1d4ed8", "#a16207"];
type Seen = { shown: boolean; busy: { start: number; end: number; title?: string }[] } | "failed";

export function useMates(data: CalendarData, prefs: CalPrefs, onPrefs: (p: Partial<CalPrefs>) => void, people: CalPerson[], from: string, to: string): Mates {
  const [now, setNow] = useState<string[]>([]), [seen, setSeen] = useState(new Map<string, Seen>()), asked = useRef(new Set<string>());
  const emails = useMemo(() => [...new Set([...prefs.beside, ...now].map((e) => e.toLowerCase()))], [prefs.beside, now]), { busy } = data, ready = data.accounts.length > 0;
  // (a day, and everybody's answers with it, is kept for five minutes: going back and forth asks nothing)
  const [round, setRound] = useState(0);
  useEffect(() => { if (!emails.length) return; const t = setInterval(() => { asked.current.clear(); setRound((n) => n + 1); }, 300_000); return () => clearInterval(t); }, [emails.length]);
  useEffect(() => {
    if (!ready) return;
    const key = (e: string) => `${e}|${from}|${to}`, want = emails.filter((e) => !asked.current.has(key(e))); if (!want.length) return;
    want.forEach((e) => asked.current.add(key(e)));
    const keep = (of: (e: string) => Seen) => setSeen((was) => { const next = new Map(was); for (const e of want) next.set(key(e), of(e)); return next; });
    busy(want, from, to).then((got) => keep((e) => { const g = got.find((x) => sameEmail(x.email, e)); return g ? { shown: g.shown, busy: g.busy } : { shown: false, busy: [] }; }),
      () => { want.forEach((e) => asked.current.delete(key(e))); keep(() => "failed"); });
  }, [emails, from, to, busy, ready, round]);
  const all = useMemo(() => emails.map((email, i): Mate => {
    const who = people.find((p) => sameEmail(p.email, email)), s = seen.get(`${email}|${from}|${to}`);
    return { email, name: who?.name || email, id: who?.id, color: COLOURS[i % COLOURS.length], pinned: prefs.beside.some((b) => sameEmail(b, email)), shown: !s ? null : s === "failed" ? "failed" : s.shown };
  }), [emails, people, seen, from, to, prefs.beside]);
  // (until these days are known, what was asked for the ones before is what there is: the days they share stay as they were)
  const last = useRef(new Map<string, Seen>());
  const blocks = useMemo(() => all.flatMap((m, at) => {
    const now = seen.get(`${m.email}|${from}|${to}`), s = now && now !== "failed" ? now : last.current.get(m.email);
    if (s) last.current.set(m.email, s);
    return !s || s === "failed" ? [] : s.busy.filter((b) => b.end > b.start).map((b, i): BusyBlock => ({ kind: "busy", id: `busy-${m.email}-${i}`, who: m.name, title: b.title || "Busy", color: m.color, start: b.start, end: b.end, allDay: b.end - b.start >= 86_400_000, movable: false, lane: [at, all.length] }));
  }), [all, seen, from, to]);
  return {
    all, blocks,
    add: useCallback((email) => setNow((was) => (was.some((e) => sameEmail(e, email)) ? was : [...was, email.toLowerCase()].slice(-12))), []),
    drop: useCallback((email) => { setNow((was) => was.filter((e) => !sameEmail(e, email))); if (prefs.beside.some((e) => sameEmail(e, email))) onPrefs({ beside: prefs.beside.filter((e) => !sameEmail(e, email)) }); }, [prefs.beside, onPrefs]),
    pin: useCallback((email, on) => { setNow((was) => (on ? was : [...was.filter((e) => !sameEmail(e, email)), email.toLowerCase()])); onPrefs({ beside: on ? [...prefs.beside.filter((e) => !sameEmail(e, email)), email.toLowerCase()].slice(0, 20) : prefs.beside.filter((e) => !sameEmail(e, email)) }); }, [prefs.beside, onPrefs]),
    clear: useCallback(() => { const some = now.some((e) => !prefs.beside.some((b) => sameEmail(b, e))); if (some) setNow([]); return some; }, [now, prefs.beside]),
  };
}
