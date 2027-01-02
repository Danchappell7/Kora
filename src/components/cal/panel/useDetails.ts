/* KANBO — Calendar: an event with everything about it: a list of events leaves out how each repeats, and very long notes. Asked once for each version of it, and
   quietly: what there is already is shown meanwhile. */
import { useEffect, useMemo, useRef, useState } from "react";
import type { ExternalEvent } from "../../../data/types";
import type { CalendarData } from "../../../lib/cal/types";

/** the whole of each, as it was last here: of which version (none: it's what was sent) */
const known = new Map<string, { key: string; e: ExternalEvent }>();
const keyOf = (e: ExternalEvent) => `${e.id}|${e.etag ?? `${e.start}|${e.end}|${e.title}`}`;
const know = (key: string, e: ExternalEvent) => { if (known.size > 300) known.clear(); known.set(e.id, { key, e }); };
/** longer than this they aren't in a list (calRead.ts). Shorter ones that aren't in it have been taken out */
const LONG = 4000;
const long = (e: Pick<ExternalEvent, "description"> | undefined) => (e?.description && e.description.length > LONG ? e.description : undefined);
/** (the list's copy is the newer one: only what it leaves out is taken from the other) */
const over = (all: ExternalEvent, e: ExternalEvent): ExternalEvent => ({ ...e, description: e.description ?? all.description, repeat: e.repeat ?? all.repeat });

/** It was saved, or moved, and the answer doesn't say everything: what was known of it still is, with what was sent */
export function passOn(from: string | null, made: ExternalEvent, sent?: Pick<ExternalEvent, "description" | "repeat">): ExternalEvent {
  const was = sent ?? (from ? known.get(from)?.e : undefined), full = { ...made, description: made.description ?? (sent ? sent.description : long(was)), repeat: made.repeat ?? was?.repeat };
  // (never fetched, and nothing said about them: they may be very long ones)
  if (was && (!from || known.has(from) || full.description !== undefined)) know("", full);
  return full;
}

export interface Detailed {
  e: ExternalEvent;
  /** they're in it, they're being fetched, or that didn't work (then `again` asks once more). Until they've been here once nobody may write over them */
  notes: "here" | "coming" | "lost"; again(): void;
  /** the notes shown may not be the newest: whoever writes over them looks first. null: they are */
  newest: (() => Promise<ExternalEvent>) | null;
}
/** mine: as somebody had begun to change it when this opened. typed: its notes too, so the box they're in stays whatever is fetched */
export function useDetails(e: ExternalEvent, data: CalendarData, mine?: ExternalEvent, typed = false): Detailed {
  const [, drawn] = useState(0), [lost, setLost] = useState<string | null>(null), [tries, setTries] = useState(0), key = keyOf(e), { details } = data, it = known.get(e.id), need = data.writes && e.repeat === undefined, here = it?.key === key;
  useEffect(() => {
    if (!need || known.get(e.id)?.key === key) return;
    let on = true;
    details(e).then((got) => { know(key, { ...got, id: e.id }); if (on) drawn((n) => n + 1); }, () => { if (on) setLost(key); });
    return () => { on = false; };
  }, [key, need, details, tries]); // eslint-disable-line react-hooks/exhaustive-deps
  const [begun] = useState(mine), last = it?.e ?? begun, whole = useMemo(() => {
    if (!need || !last) return e;
    if (here) return over(last, e);
    // (until the newest is here, what a list never says is as it was)
    return { ...e, description: e.description ?? long(last), ...(e.series && e.series === last.series ? { repeat: last.repeat } : {}) };
  }, [last, here, need, e]);
  const unseen = need && !here && e.description === undefined, been = useRef(false); if (!unseen || it?.key === "" || typed) been.current = true;
  return {
    e: whole, notes: been.current ? "here" : lost === key ? "lost" : "coming", again: () => { setLost(null); setTries((n) => n + 1); },
    newest: unseen ? async () => { const got = { ...await details(e), id: e.id }; know(key, got); return over(got, e); } : null,
  };
}
