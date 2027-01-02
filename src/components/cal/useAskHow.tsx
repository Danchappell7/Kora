/* ============================================================
   KANBO — Calendar: "this one, or all of them?" and "email the
   guests?", asked once before an event is changed. Nothing is asked
   where there's nothing to choose. What's done to several at once
   asks in the same moment, and gets one question with one answer.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ExternalEvent } from "../../data/types";
import { guestsHear } from "../../lib/cal/fields";
import { othersIn } from "../../lib/cal/people";
import type { EventInput, SendHow, Which } from "../../lib/cal/types";
import { Button, Sheet } from "../primitives";
import type { AskHow } from "./parts";
import "./panels.css";

type What = Parameters<AskHow>[1];
type Answer = Awaited<ReturnType<AskHow>>;
interface One { e: ExternalEvent; what: What; patch?: Partial<EventInput>; say(a: Answer): void }

const heard = ({ e, what, patch }: Omit<One, "say">) => what !== "answer" && (!patch || guestsHear(patch)) && (othersIn(e).length > 0 || !!patch?.people?.length);
/** how it repeats can't be changed for one of them alone; an answer, or another calendar, goes for one or for all */
const choices = (some: Omit<One, "say">[]): Which[] => (some.some((x) => x.patch?.repeat !== undefined) ? ["following", "all"] : some[0].what === "answer" || some[0].what === "calendar" ? ["this", "all"] : ["this", "following", "all"]);
const WORDS: Record<Which, string> = { this: "Only this one", following: "This one and those after it", all: "All of them" };
const DOES: Record<What, string> = { change: "Save", move: "Move", calendar: "Move", remove: "Delete", answer: "Answer" };

export function useAskHow(): { ask: AskHow; asking: ReactNode } {
  const wait = useRef<One[]>([]), [now, setNow] = useState<One[] | null>(null);
  const ask = useCallback<AskHow>((e, what, patch) => new Promise((say) => {
    if (!e.series && !heard({ e, what, patch })) { say({ which: "this", tell: false }); return; }
    wait.current.push({ e, what, patch, say });
    if (wait.current.length === 1) queueMicrotask(() => { const some = wait.current; wait.current = []; setNow((was) => { was?.forEach((x) => x.say(null)); return some; }); });
  }), []);
  const live = useRef(now); live.current = now;
  useEffect(() => () => { live.current?.forEach((x) => x.say(null)); }, []);
  const done = (a: Answer) => { now?.forEach((x) => x.say(a && { ...a, which: x.e.series ? a.which : "this", tell: heard(x) ? a.tell : false })); setNow(null); };
  return { ask, asking: now && <Ask some={now} onDone={done} /> };
}

function Ask({ some, onDone }: { some: One[]; onDone(a: Answer): void }) {
  const { what } = some[0], series = some.filter((x) => x.e.series), told = some.filter(heard), can = choices(some), [which, setWhich] = useState<Which>(can[0]), [tell, setTell] = useState(true), [note, setNote] = useState(""), first = useRef<HTMLElement | null>(null);
  const one = some.length === 1 ? some[0].e : null, n = one ? othersIn(one).length || some[0].patch?.people?.length || 0 : 0, guests = one ? (n === 1 ? "the guest" : `the ${n} guests`) : "their guests";
  const outlook = told.length > 0 && told.every((x) => x.e.provider === "microsoft"), google = told.some((x) => x.e.provider !== "microsoft"), said = what === "remove" && !!one?.attendees?.some((a) => a.organizer && !a.self);   // (said: taking it away is a no to whoever asked)
  const title = `${what === "remove" ? "Delete" : what === "move" || what === "calendar" ? "Move" : what === "answer" ? "Answer" : "Save"} ${one ? `“${one.title || "No title"}”` : `${some.length} events`}`;
  const how: SendHow = { which: series.length ? which : "this", tell: told.length ? tell || outlook : false };
  return (
    <Sheet open onClose={() => onDone(null)} label={title} title={title} width={400} initialFocus={first}
      footer={<><Button variant="ghost" onClick={() => onDone(null)}>Cancel</Button><Button variant={what === "remove" ? "danger" : "primary"} onClick={() => onDone({ ...how, ...(note.trim() ? { note: note.trim() } : {}) })}>{DOES[what]}</Button></>}>
      {/* (never at the button that does it: the Enter that asked, held a moment longer, would be the answer) */}
      <div className="kcp-asks" tabIndex={-1} ref={(el) => { first.current = el && (el.querySelector<HTMLElement>("input:checked") ?? el); }}>
        {series.length > 0 && <div role="radiogroup" aria-label="Which ones"><p>{one ? "This one is part of a series." : "Some of these are part of a series."}</p>{can.map((w) => <label key={w}><input type="radio" name="kcp-which" checked={which === w} onChange={() => setWhich(w)} />{WORDS[w]}</label>)}</div>}
        {google && !said && <label><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} />Email {guests} about it</label>}
        {told.length > 0 && outlook && !said && <p className="kcp-hint">Outlook emails {guests} about it. It can't be told not to.</p>}
        {said && <p className="kcp-hint">It goes from your calendar, and whoever asked you sees that you've said no.</p>}
        {said && google && <input className="kfield" aria-label="A note for them" placeholder="A note for them (you needn't)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </div>
    </Sheet>
  );
}
