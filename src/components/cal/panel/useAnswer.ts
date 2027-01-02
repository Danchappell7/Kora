/* KANBO — Calendar: Yes, Maybe or No to an invitation. Whoever asked is told at once, and a No takes the event off the days: so it's said what was
   answered and to whom it went, with the way back to the answer there was before, or that there's none. One press is one answer. */
import { useCallback, useRef } from "react";
import type { ExternalEvent } from "../../../data/types";
import { reasonOf } from "../../../lib/cal/api";
import { nameOf, sameEmail } from "../../../lib/cal/people";
import type { CalendarData } from "../../../lib/cal/types";
import type { useToast } from "../../Toast";
import type { AskHow, CalPerson } from "../parts";
import { wrong } from "./useEdits";

type Said = "yes" | "maybe" | "no";
export function useAnswer(o: { data: CalendarData; ask: AskHow; toast: ReturnType<typeof useToast>; done(said: string, back: () => void): void; /** it can't be taken back; tell: says what was done */ final(said: string, tell: () => void): void; now(id: string): ExternalEvent | undefined; people: CalPerson[]; /** the ones said no to are on the days too */ declined: boolean; /** shows them, and this one */ show(e: ExternalEvent): void }) {
  const latest = useRef(o); latest.current = o; const going = useRef(new Set<string>());
  return useCallback(async (e: ExternalEvent, a: Said, note?: string): Promise<boolean> => {
    const { ask, toast, people } = latest.current; if (going.current.has(e.id) || (e.mine === a && note === undefined)) return false;
    going.current.add(e.id);
    try {
      const how = await ask(e, "answer"); if (!how) return false;
      const was = e.mine, mine = e.attendees?.find((x) => x.self)?.note, host = e.attendees?.find((x) => x.organizer && !x.self), outlook = e.provider === "microsoft";
      await latest.current.data.answer(e, a, { ...how, tell: true, ...(note === undefined ? {} : { note }) });
      const name = host ? people.find((x) => sameEmail(x.email, host.email))?.name || nameOf(host) : "Whoever asked";
      const answered = `You said ${a} to ${how.which === "all" ? "all of " : ""}“${e.title || "No title"}”`, said = `${answered}. ${name} has been told.`;
      // (of all of a series nobody knows what each day had before)
      if (was && was !== "asked" && how.which !== "all") latest.current.done(said, () => {
        const it = latest.current.now(e.id) ?? e;
        // (the word that went with it was for this answer: the one from before is there again, or none)
        latest.current.data.answer(it, was, { ...how, tell: true, ...(note !== undefined || mine ? { note: mine ?? "" } : {}) })
          .catch((x) => toast.error(outlook && reasonOf(x) === "gone" ? `Outlook has taken “${e.title || "No title"}” off your calendar. Open the invitation in Outlook to answer it again.` : wrong(x)));
      });
      // (there was no answer, and none can't be sent again: it can be looked at, and answered otherwise. Outlook takes it off the calendar itself)
      else latest.current.final(answered, () => {
        if (a === "no" && !outlook && !latest.current.declined) toast.action(said, "Show it", () => latest.current.show(latest.current.now(e.id) ?? e), {}); else toast.success(said);
      });
      return true;
    } catch (x) { toast.error(wrong(x)); return false; } finally { going.current.delete(e.id); }
  }, []);
}
