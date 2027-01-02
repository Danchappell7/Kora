/* KANBO — Calendar: an event with everything about it: a list of events leaves out how each repeats, and very long notes. Asked once for each version of it, and
   quietly: what there is already is shown meanwhile. */
import { useEffect, useMemo, useState } from "react";
import type { ExternalEvent } from "../../../data/types";
import type { CalendarData } from "../../../lib/cal/types";

const known = new Map<string, ExternalEvent>();
/** notes: they're in it, they're being fetched, or that didn't work (then `again` asks once more). Until they're here nobody may write over them */
export interface Detailed { e: ExternalEvent; notes: "here" | "coming" | "lost"; again(): void }
const keyOf = (e: ExternalEvent) => `${e.id}|${e.etag ?? `${e.start}|${e.end}|${e.title}`}`;
export function useDetails(e: ExternalEvent, data: CalendarData): Detailed {
  const [, drawn] = useState(0), [lost, setLost] = useState<string | null>(null), [tries, setTries] = useState(0), key = keyOf(e), { details } = data, all = known.get(key), need = data.writes && e.repeat === undefined;
  useEffect(() => {
    if (!need || known.has(key)) return;
    let on = true;
    details(e).then((got) => { if (known.size > 300) known.clear(); known.set(key, got); if (on) drawn((n) => n + 1); }, () => { if (on) setLost(key); });
    return () => { on = false; };
  }, [key, need, details, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  // (the list's copy is the newer one wherever both say something)
  const whole = useMemo(() => (all && need ? { ...all, ...Object.fromEntries(Object.entries(e).filter(([, v]) => v !== undefined)) } as ExternalEvent : e), [all, need, e]);
  return { e: whole, notes: !need || all || e.description !== undefined ? "here" : lost === key ? "lost" : "coming", again: () => { setLost(null); setTries((n) => n + 1); } };
}
