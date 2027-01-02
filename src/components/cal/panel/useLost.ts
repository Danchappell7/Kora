/* KANBO — Calendar: a change that was on its way when the page was loaded again, or whose answer got lost. It may have been saved, so the calendar
   is asked before anything is said of it: saved, it's forgotten; changed from one of a series on, its days have other ids, so it's looked for by its
   name and time. Where nobody can tell, that's said, and it never becomes something new: that could be there twice. */
import { useCallback, useEffect, useRef, useState } from "react";
import type { ExternalEvent } from "../../../data/types";
import { reasonOf } from "../../../lib/cal/api";
import { dayAt, instantOf } from "../../../lib/cal/days";
import { formOf, whenOfForm } from "../../../lib/cal/fields";
import { eventCalendarKey } from "../../../lib/calendars";
import { useToast } from "../../Toast";
import type { DetailProps } from "../parts";
import { cameOf, cameOut, stillOpen, unknown, unsavedOf, useUnsaved, type Unsaved } from "./unsaved";
import { wrong } from "./useEdits";

/** the one event in the same calendar that's called what was sent, at the time that was sent */
function alike(u: Unsaved, events: ExternalEvent[]): ExternalEvent | null {
  const say = (f: NonNullable<Unsaved["out"]>) => JSON.stringify([f.title.trim(), whenOfForm(f)]), key = eventCalendarKey(u.e), is = say(u.out!);
  const some = events.filter((e) => e.id !== u.e.id && eventCalendarKey(e) === key && say(formOf(e, u.zone)) === is); return some.length === 1 ? some[0] : null;
}
/** the page has been drawn again, with what has just come. (Gone meanwhile, nothing more happens: the next one looks) */
export function useDrawn(): () => Promise<void> {
  const [, draw] = useState(0), after = useRef<(() => void)[]>([]);
  useEffect(() => { after.current.splice(0).forEach((f) => f()); });
  return useCallback(() => new Promise<void>((ok) => { after.current.push(ok); draw((n) => n + 1); }), []);
}
/** show: brings an event up, on its day. Gives back what "Go on" does with one of these */
export function useLost(p: DetailProps, show: (e: ExternalEvent) => void): (u: Unsaved) => Promise<void> {
  const toast = useToast(), latest = useRef({ p, show }); latest.current = { p, show }; const all = useUnsaved(), asked = useRef(new Set<string>()), drawn = useDrawn();
  const look = useCallback(async (u: Unsaved, pressed: boolean) => {
    const { id } = u.e, name = `“${u.e.title || "No title"}”`, data = () => latest.current.p.data; let got: ExternalEvent | null = null, no: unknown = null;
    if (pressed) { const o = u.out!, day = o.allDay ? o.day : dayAt(instantOf(o.day, o.minute, o.zone), latest.current.p.zone); if (!latest.current.p.days.includes(day)) { latest.current.p.onGo(day); await drawn(); } }
    try { got = await data().details(u.e); if (got === u.e) got = null; } catch (x) {
      if (reasonOf(x) !== "gone") no = x;
      else { await data().refresh(); await drawn(); const e = alike(u, data().events); if (e) try { got = await data().details(e); } catch (y) { no = y; } }
    }
    const now = unsavedOf(id); if (!now?.out) return;   // (thrown away, or saved again, meanwhile)
    const came = got && cameOf(now, got);
    if (got && (came !== null || pressed)) {
      if (came) cameOut(id, got); else stillOpen(id, got);
      const { chosen, waiting } = latest.current.p; if (pressed || (got.id !== id && !chosen.length && !waiting)) latest.current.show(got);
      return;
    }
    unknown(id); if (!pressed) return;
    if (no) { toast.error(wrong(no)); return; }
    const f = now.form, words = [f.title, f.location, f.notes].map((x) => x.trim()).filter(Boolean).join("\n");
    toast.action(`Kanbo can't find ${name} there. Copy what you typed, and put it in the right event yourself.`, "Copy it", () => { navigator.clipboard.writeText(words).then(() => toast.success("Copied what you typed"), () => toast.error("Couldn't copy that.")); }, { ms: 10000 });
  }, [drawn, toast]);
  const known = p.known !== false;
  useEffect(() => { if (known) for (const u of all.values()) if (u.lost === "due" && !asked.current.has(u.e.id)) { asked.current.add(u.e.id); void look(u, false).finally(() => { asked.current.delete(u.e.id); }); } }, [all, known, look]);
  return useCallback((u) => look(u, true), [look]);
}
