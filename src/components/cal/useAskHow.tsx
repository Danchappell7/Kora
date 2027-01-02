/* ============================================================
   KANBO — Calendar: "this one, or all of them?" and "email the
   guests?", asked once before an event is changed. Nothing is asked
   where there's nothing to choose. What's done to several at once
   asks in the same moment, and gets one question with one answer. What
   the server wants to be sure of first is asked here too.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { ExternalEvent } from "../../data/types";
import { guestsHear } from "../../lib/cal/fields";
import { isYours, nameOf, othersIn, sameEmail } from "../../lib/cal/people";
import type { EventInput, SendHow, Which } from "../../lib/cal/types";
import { Button, Sheet } from "../primitives";
import type { AskHow } from "./parts";
import "./panels.css";

type What = Parameters<AskHow>[1];
type Answer = Awaited<ReturnType<AskHow>>;
interface One { e: ExternalEvent; what: What; patch?: Partial<EventInput>; because?: string; say(a: Answer): void }

const heard = ({ e, what, patch }: Omit<One, "say">) => what !== "answer" && (!patch || guestsHear(patch)) && (othersIn(e).length > 0 || !!patch?.people?.length);
/** how it repeats can't be changed for one of them alone; an answer, or another calendar, goes for one or for all. Nor can somebody else's
 *  meeting be changed or ended from a day on: that would end it for everybody in it */
const choices = (some: Omit<One, "say">[]): Which[] => {
  const whole = some[0].what === "answer" || some[0].what === "calendar" || some.some((x) => x.e.series && !isYours(x.e));
  return (["this", "following", "all"] as const).filter((w) => (w === "this" ? !some.some((x) => x.patch?.repeat !== undefined) : w === "all" || !whole));
};
const WORDS: Record<Which, string> = { this: "Only this one", following: "This one and those after it", all: "All of them" };
/** Outlook tells the guests whatever's asked of it */
const byOutlook = ({ e }: Pick<One, "e">) => e.provider === "microsoft";
/** whoever wasn't in it before */
const newIn = ({ e, patch }: Omit<One, "say">) => (patch?.people ?? []).filter((p) => !(e.attendees ?? []).some((a) => sameEmail(a.email, p.email)));
const list = (names: string[], many: string) => (names.length > 2 ? many : names.join(" and "));
/** A word with a deletion: only Outlook has somewhere for it. It goes with a cancellation of your own, or with your no; cutting a series short says nothing. */
const takesNote = ({ e, what }: Omit<One, "say">, which: Which) => what === "remove" && e.provider === "microsoft" && which !== "following" && (e.attendees?.some((a) => a.organizer && a.self) ? othersIn(e).length > 0 : !!e.mine);
const DOES: Record<What, string> = { change: "Save", move: "Move", calendar: "Move", remove: "Delete", answer: "Answer" };

export function useAskHow(): { ask: AskHow; asking: ReactNode } {
  const wait = useRef<One[]>([]), [now, setNow] = useState<One[] | null>(null), live = useRef<One[] | null>(null), later = useRef<One[][]>([]), here = useRef(true);
  const show = useCallback((some: One[] | null) => { live.current = some; setNow(some); }, []);
  const ask = useCallback<AskHow>((e, what, patch, because) => new Promise((say) => {
    if (!here.current) { say(null); return; }
    if (!because && !e.series && !heard({ e, what, patch })) { say({ which: "this", tell: false }); return; }
    wait.current.push({ e, what, patch, because, say });
    // (a question from the server comes when it comes: it takes no other's place, and none takes its)
    if (wait.current.length === 1) queueMicrotask(() => { const some = wait.current, was = live.current; wait.current = []; if (was && (was[0].because || some[0].because)) { later.current.push(some); return; } was?.forEach((x) => x.say(null)); show(some); });
  }), [show]);
  useEffect(() => { here.current = true; return () => { here.current = false; [live.current ?? [], ...later.current, wait.current].flat().forEach((x) => x.say(null)); live.current = null; later.current = []; wait.current = []; }; }, []);
  const done = (a: Answer) => { const was = now; show(later.current.shift() ?? null); was?.forEach((x) => x.say(a && { ...a, which: x.e.series ? a.which : "this", tell: heard(x) ? a.tell || byOutlook(x) : false })); };
  return { ask, asking: now && (now[0].because ? <Sure some={now} onDone={done} /> : <Ask some={now} onDone={done} />) };
}

/** Nothing has been done yet: whether to go on, now that they know what goes with it. */
function Sure({ some, onDone }: { some: One[]; onDone(a: Answer): void }) {
  const first = useRef<HTMLDivElement | null>(null), title = some.length === 1 ? `Change “${some[0].e.title || "No title"}” all the same?` : "Change these all the same?";
  return (
    <Sheet open onClose={() => onDone(null)} label={title} title={title} width={400} initialFocus={first} footer={<><Button variant="ghost" onClick={() => onDone(null)}>Cancel</Button><Button variant="primary" onClick={() => onDone({})}>Go on</Button></>}>
      <div className="kcp-asks" tabIndex={-1} ref={first}>{some.map((x, i) => <p key={i}>{some.length > 1 && <b>{x.e.title || "No title"}: </b>}{x.because}</p>)}</div>
    </Sheet>
  );
}

function Ask({ some, onDone }: { some: One[]; onDone(a: Answer): void }) {
  const { what } = some[0], series = some.filter((x) => x.e.series), told = some.filter(heard), can = choices(some), [which, setWhich] = useState<Which>(can[0]), [tell, setTell] = useState(true), [note, setNote] = useState(""), first = useRef<HTMLElement | null>(null);
  const one = some.length === 1 ? some[0].e : null, n = one ? othersIn(one).length || some[0].patch?.people?.length || 0 : 0, guests = one ? (n === 1 ? "the guest" : `the ${n} guests`) : "their guests";
  const byThem = told.filter(byOutlook), others = told.filter((x) => !byOutlook(x)), said = what === "remove" && !!one?.mine && !!one.attendees?.some((a) => a.organizer && !a.self);   // (said: taking it away is a no to whoever asked)
  const title = `${what === "remove" ? "Delete" : what === "move" || what === "calendar" ? "Move" : what === "answer" ? "Answer" : "Save"} ${one ? `“${one.title || "No title"}”` : `${some.length} events`}`;
  const noted = !!one && takesNote(some[0], which), once = which === "all" && some.some((x) => x.e.series && x.patch?.repeat === null);
  const how: SendHow = { which: series.length ? which : "this", tell: others.length > 0 && tell };
  // somebody's asked in: that's an invitation for them, and only a change for the others
  const fresh = one ? newIn(some[0]) : [], them = list(fresh.map(nameOf), `the ${fresh.length} new guests`), rest = one ? othersIn(one).filter((a) => some[0].patch?.people?.some((p) => sameEmail(p.email, a.email))).length : 0, alone = Object.keys(some[0].patch ?? {}).length === 1;
  const also = rest === 0 ? "" : rest === 1 ? "the other guest" : `the ${rest} others`, off = which !== "this" && some.some((x) => x.e.moved && x.patch?.when);
  return (
    <Sheet open onClose={() => onDone(null)} label={title} title={title} width={400} initialFocus={first}
      footer={<><Button variant="ghost" onClick={() => onDone(null)}>Cancel</Button><Button variant={what === "remove" ? "danger" : "primary"} onClick={() => onDone({ ...how, ...(noted && note.trim() ? { note: note.trim() } : {}) })}>{DOES[what]}</Button></>}>
      {/* (never at the button that does it: the Enter that asked, held a moment longer, would be the answer) */}
      <div className="kcp-asks" tabIndex={-1} ref={(el) => { first.current = el && (el.querySelector<HTMLElement>("input:checked") ?? el); }}>
        {series.length > 0 && <div role="radiogroup" aria-label="Which ones"><p>{one ? "This one is part of a series." : "Some of these are part of a series."}</p>{can.map((w) => <label key={w}><input type="radio" name="kcp-which" checked={which === w} onChange={() => setWhich(w)} />{WORDS[w]}</label>)}</div>}
        {once && <p className="kcp-hint" role="status">The earlier ones go too: only this one is left. You can't undo that.</p>}
        {off && <p className="kcp-hint" role="status">{one ? "This one isn't at the series' own time. The others move by as much as you moved it, and it goes back in line with them." : "Some of these aren't at their series' own time. The others move by as much as you moved those, and those go back in line with them."}</p>}
        {others.length > 0 && !said && <label><input type="checkbox" checked={tell} onChange={(e) => setTell(e.target.checked)} />{fresh.length ? `Email ${them} an invitation${also && `, and tell ${also}`}` : byThem.length ? "Email the guests of those in Google Calendar about it" : `Email ${guests} about it`}</label>}
        {others.length > 0 && !said && fresh.length > 0 && !tell && <p className="kcp-hint" role="status">{them[0].toUpperCase() + them.slice(1)} won't get an invitation.</p>}
        {byThem.length > 0 && !said && <p className="kcp-hint">{fresh.length ? `Outlook emails ${them} an invitation${also && !alone ? `, and tells ${also}` : ""}.` : others.length ? `Outlook emails the guests of ${list(byThem.map((x) => `“${x.e.title || "No title"}”`), `the ${byThem.length} events it has`)} about it.` : `Outlook emails ${guests} about it.`} It can't be told not to.</p>}
        {said && <p className="kcp-hint">It goes from your calendar, and whoever asked you sees that you've said no.</p>}
        {noted && <input className="kfield" aria-label="A note for them" placeholder="A note for them (you needn't)" maxLength={500} value={note} onChange={(e) => setNote(e.target.value)} />}
      </div>
    </Sheet>
  );
}
