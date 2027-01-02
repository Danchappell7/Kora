/* ============================================================
   KANBO — Calendar: changes to events, from the grid and from the
   panels: what has to be asked is asked, it's sent, and there's a way
   back. The last twenty can be taken back with ⌘Z, one by one, also
   after their message has gone. One is on that list until it's known
   what came of its way back: done, or never to be done, it goes; not
   this time, it's still the last thing.
   ============================================================ */
import { useCallback, useEffect, useRef } from "react";
import type { ExternalEvent } from "../../../data/types";
import { maybe, reasonOf } from "../../../lib/cal/api";
import { asAsked } from "../../../lib/cal/changes";
import { undoPatch } from "../../../lib/cal/fields";
import type { Block, CalendarData, Changed, EventInput, SendHow } from "../../../lib/cal/types";
import { pushUndo, undoPlace } from "../../../lib/undoStack";
import type { useToast } from "../../Toast";
import { othersIn } from "../../../lib/cal/people";
import type { AskHow } from "../parts";
import { carry, takeUnsaved, unsavedOf } from "./unsaved";

/** words for somebody: what was wrong, or that it didn't save */
export const wrong = (e: unknown) => (e instanceof Error && e.message ? e.message : "Couldn't save that. Please try again.");
export const called = (e: ExternalEvent) => `“${e.title || "No title"}”`;
/** What came of taking something back. true: it's as it was. Or what to say, and what's next. over: it can't be done any more; again: it wasn't this
 *  time, or that can't be told and it does no harm twice, so it can be asked for again; lost: that can't be told, and twice would be wrong */
export type Came = true | { words: string; next: "over" | "again" | "lost" };
/** false: it was too late */
export type Back = () => void | boolean | Came | Promise<Came>;
const LATE = "It has gone already, so it can't be taken back.";
/** Takes one thing back by sending it, and says what came of that. null from `send`: a question on the way was answered with no. `o.unsure` is kept from
 *  one try to the next: whoever finds it changed then may be looking at what the first one did */
export async function taking(name: string, send: () => Promise<unknown>, o: { stays?: string; once?: boolean; unsure?: boolean } = {}): Promise<Came> {
  const stays = o.stays ?? `${name} stays as it is now.`;
  try { return (await send()) === null ? { words: stays, next: "again" } : true; } catch (x) {
    const why = reasonOf(x), twice = o.unsure; if (maybe(x)) { o.unsure = true; return { words: wrong(x), next: o.once ? "lost" : "again" }; }
    if (why === "changed") return { words: twice ? `${name} has been taken back already, or changed since. Kanbo left it as it is.` : `${name} has been changed since, so Kanbo left it as it is.`, next: "over" };
    if (why === "gone") return { words: `${name} isn't where it was any more, so there's nothing to take back.`, next: "over" };
    // (after one nobody could tell about it isn't said that it stays)
    return { words: twice ? wrong(x) : `${stays} ${wrong(x)}`, next: why === "unavailable" || why === "reconnect" ? "again" : "over" };
  }
}
/** several ways back in one: those that are done, or never will be, aren't tried a second time */
function altogether(all: Back[]): Back {
  let left = all;
  return () => {
    const tried = left, came = tried.map((b) => b()), sum = (list: Came[]): Came => {
      left = tried.filter((_, i) => { const c = list[i]; return c !== true && c.next === "again"; }); const no = list.flatMap((c) => (c === true ? [] : [c]));
      return !no.length || { words: [...new Set(no.map((c) => c.words))].join(" "), next: left.length ? "again" : no.some((c) => c.next === "lost") ? "lost" : "over" };
    };
    return came.some((c) => c instanceof Promise) ? Promise.all(came).then((list) => sum(list.map(cameOf))) : sum((came as (void | boolean | Came)[]).map(cameOf));
  };
}
const cameOf = (x: void | boolean | Came): Came => (x === false ? { words: LATE, next: "over" } : typeof x === "object" ? x : true);
/** something that was done. back null: it can't be taken back, and nothing from before it either. then: what's said when it is */
interface One { said: string; back: Back | null; place: number; key?: string; then?: string; on?: boolean; /** takes it off the app's own list */ drop?(): void }
/** some days of a series were changed by themselves, and would go back to its own time: nothing is done before that's been said yes to */
const mustAsk = (x: unknown) => reasonOf(x) === "changed_days";
const seriesOf = (e: ExternalEvent, how: SendHow) => (e.series && how.which && how.which !== "this" ? `${e.connectionId}|${e.calendarId}|${e.series}` : null);
/** Several days of one series, answered with more than "only this one": that goes out once, from the earliest of them. */
function once<T extends { e: ExternalEvent; how: SendHow }>(list: T[]): T[] {
  const first = new Map<string, T>();
  for (const x of list) { const k = seriesOf(x.e, x.how), was = k && first.get(k); if (k && (!was || Date.parse(x.e.start) < Date.parse(was.e.start))) first.set(k, x); }
  return list.filter((x) => { const k = seriesOf(x.e, x.how); return !k || first.get(k) === x; });
}
/** a message's own name */
let n = 0;

export function useEdits({ data, ask, toast, zone, now, moved }: { data: CalendarData; ask: AskHow; toast: ReturnType<typeof useToast>; zone: string; /** the event as it is by now: others may have changed it since */ now(id: string): ExternalEvent | undefined; /** it has another id from here on (moved to another calendar, or a series of its own) */ moved?(from: string, to: string): void }) {
  const last = useRef<One[]>([]), latest = useRef({ data, now, moved }); latest.current = { data, now, moved };
  const here = useRef(true); useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  /** the way back that's being sent. true: it's off the list */
  const going = useRef<Promise<boolean> | null>(null);
  const put = useCallback((one: One) => { last.current = [...last.current, one].slice(-20); return one; }, []), off = useCallback((one: One) => { last.current = last.current.filter((x) => x !== one); one.drop?.(); }, []);
  /** Takes one back, from its message or from ⌘Z. What's pressed while another is on its way waits until it's known what came of that: ⌘Z only ever
   *  touches the last thing that was done. (false: it's been said here, or will be, so the app's ⌘Z needn't) */
  const take = useCallback((one: One, quiet: boolean): void | false => {
    if (!last.current.includes(one) || one.on) return;
    /** on the app's own list again, at its place: behind whatever was done after it */
    const offer = () => { one.drop = pushUndo(one.said, () => take(one, true), undefined, one.place); };
    const offered = (words: string) => { toast.action(words, "Undo", () => take(one, true), { ms: 10000, place: one.place, ...(one.key ? { key: one.key } : {}) }); };
    // (the one before it is still the last thing: this one has its message again)
    if (going.current) { void going.current.then((ok) => { if (!last.current.includes(one)) return; if (ok) take(one, false); else if (one.back) offered(one.said); else offer(); }); return false; }
    if (!one.back) { toast.toast(one.said); offer(); return false; }
    const end = (came: Came, soft: boolean): boolean => {
      if (came === true) { off(one); if (!soft) toast.success(one.then ?? `Taken back: ${one.said}`); return true; }
      if (came.next === "again") { offered(came.words); return false; }
      toast.error(came.words); if (came.next === "over") { off(one); return true; }
      one.said = `Kanbo can't tell whether this was taken back: ${one.said}`; one.back = null; offer(); return false;
    };
    const r = one.back();
    if (!(r instanceof Promise)) { const came = cameOf(r); return end(came, quiet) && came === true ? undefined : false; }
    // (sent off: that it's as it was is said when it is)
    one.on = true; const sent = r.catch((x): Came => ({ words: wrong(x), next: "again" })).then((came) => { one.on = false; going.current = null; return end(came, false); }); going.current = sent;
    return false;
  }, [off, toast]);
  /** the way back from something just done. It works once, from its message or from ⌘Z */
  const remember = useCallback((said: string, back: Back) => { const one = put({ said, back, place: undoPlace() }); return () => take(one, true); }, [put, take]);
  /** then: what's said once it's been taken back */
  const done = useCallback((said: string, back: Back, { then, ...o }: { onExpire?: () => void; key?: string; then?: string } = {}): One => { const one = put({ said, back, place: undoPlace(), key: o.key, then }); toast.action(said, "Undo", () => take(one, true), { ms: 10000, ...o }); return one; }, [put, take, toast]);
  /** …and where there's none. ⌘Z says so too, while the app still has older messages to go through and afterwards. tell: what's said now, if it's something else */
  const final = useCallback((said: string, tell?: () => void): One => {
    const one = put({ said: `${said}. That can't be taken back from here.`, back: null, place: undoPlace() });
    if (tell) tell(); else toast.success(one.said); one.drop = pushUndo(one.said, () => take(one, true), undefined, one.place); return one;
  }, [put, take, toast]);
  /** It was sent, and nobody can tell whether it was done: that's the last thing now, and ⌘Z takes back nothing from before it. `what` was to be done */
  const lost = useCallback((what: string, x: unknown, quiet = false): One => final(`Kanbo can't tell whether ${what}`, () => { if (!quiet) toast.error(wrong(x)); }), [final, toast]);
  /** what was done to a series and has its message up still: something newer is done to it, and the message goes. ⌘Z has them all, in their order */
  const told = useRef<{ key: string; of: (string | undefined)[] }[]>([]);
  const tellOf = useCallback((said: string, back: Back, ...some: ExternalEvent[]): One => { const key = `kcal-did-${++n}`; told.current = [...told.current, { key, of: some.map((e) => e.series) }].slice(-20); return done(said, back, { key }); }, [done]);
  const undo = useCallback((): boolean => { const list = last.current, one = [...list].reverse().find((x) => !x.on); if (one) take(one, false); return list.length > 0; }, [take]);

  /** deletions whose message is still up, by their series */
  const waiting = useRef(new Map<string, Set<string>>());
  /** Something for more than one of a series is next: a deletion of one of its days goes before it (lib/cal/book), so its Undo is over too. */
  const overtake = useCallback((e: ExternalEvent, how: SendHow) => {
    if (!e.series) return;
    for (const t of told.current) if (t.of.includes(e.series)) toast.dismiss(t.key);
    if (seriesOf(e, how)) for (const [key, of] of [...waiting.current]) if (of.has(e.series)) toast.dismiss(key);
  }, [toast]);

  /** the one that was made, as it is by now. (Of a series only at the same time: under the same id it may be another day by now, and lib/cal/book finds it) */
  const nowOf = useCallback((made: ExternalEvent): ExternalEvent => { const it = latest.current.now(made.id); return it && (!made.series || it.start === made.start) ? it : made; }, []);
  /** it may have another id from here on, and what was typed in it goes along */
  const goesOn = useCallback((from: string, made: ExternalEvent) => { if (made.id !== from) latest.current.moved?.(from, made.id); carry(from, made); }, []);
  /** Sends it, and once more if the server had to ask first and they said yes (`anyway`). null: they didn't */
  const sure = useCallback(async <H extends SendHow, T>(e: ExternalEvent, how: H, send: (how: H) => Promise<T>): Promise<{ got: T; anyway: boolean } | null> => {
    overtake(e, how);
    try { return { got: await send(how), anyway: false }; } catch (x) {
      if (!mustAsk(x)) throw x;
      if (await ask(e, "change", undefined, wrong(x))) return { got: await send({ ...how, anyway: true }), anyway: true };
      // (they've gone to another page: there was nobody to ask)
      if (!here.current) toast.error(`${called(e)} is as it was: some of its days were changed by themselves, and Kanbo has to ask you first. Try again in the calendar.`);
      return null;
    }
  }, [ask, overtake, toast]);

  /** Sends one change, and has its way back: what was there before, as the calendar had it. back null: there's none, and the server is the one that
   *  knows: "this one and those after it" are a series of their own now, or a whole series moved that had days of its own */
  const send = useCallback(async (e: ExternalEvent, patch: Partial<EventInput>, how: SendHow): Promise<{ made: ExternalEvent; back: Back | null } | null> => {
    const was = undoPatch(e, patch, zone), r = await sure(e, how, (h) => {
      const it = h.anyway && patch.when && latest.current.now(e.id); return it ? latest.current.data.change(it, { ...patch, when: asAsked(e, it, patch.when!, zone) }, h) : latest.current.data.change(e, patch, h);
    }); if (!r) return null;
    const { before, ...made } = r.got as Changed, then: SendHow = { ...how, ...(patch.repeat !== undefined && made.series ? { which: "all" as const } : {}), back: before }, o = {};
    goesOn(e.id, made);
    return { made, back: before ? () => { const it = nowOf(made); return taking(called(it), async () => { const back = await sure(it, then, (h) => latest.current.data.change(it, was, h)); if (!back) return null; const { before: _, ...as } = back.got as Changed; goesOn(it.id, as); }, o); } : null };
  }, [goesOn, nowOf, sure, zone]);

  const change = useCallback(async (e: ExternalEvent, patch: Partial<EventInput>, said?: string, what: "change" | "move" = "change"): Promise<boolean> => {
    const how = await ask(e, what, patch); if (!how) return false;
    try {
      const r = await send(e, patch, how); if (!r) return false;
      if (r.back) tellOf(said ?? `Saved ${called(e)}`, r.back, e, r.made); else final(said ?? `Saved ${called(e)}`);
      return true;
    } catch (x) { if (maybe(x)) lost(`${called(e)} was ${what === "move" ? "moved" : "changed"}`, x); else toast.error(here.current ? wrong(x) : `${called(e)} wasn't ${what === "move" ? "moved" : "saved"}: ${wrong(x)}${unsavedOf(e.id) ? " Kanbo keeps what you typed." : ""}`); return false; }
  }, [ask, final, lost, send, tellOf, toast]);

  /** Several moved at once: one question, one message, and one way back for all of them. `also`: what else goes with them (tasks), once it's been said
   *  yes to. What's said is what was done: of two where one was refused, the other one by its name */
  const changeAll = useCallback(async (list: { e: ExternalEvent; patch: Partial<EventInput> }[], also: () => { name: string; back: Back }[]): Promise<boolean> => {
    const hows = await Promise.all(list.map((x) => ask(x.e, "move", x.patch))); if (hows.some((h) => !h)) return false;
    const all = list.map((x, i) => ({ ...x, how: hows[i]! })), some = once(all), others = also(), got = await Promise.allSettled(some.map((x) => send(x.e, x.patch, x.how)));
    const went = got.flatMap((r, i) => (r.status === "fulfilled" && r.value ? [{ ...some[i], ...r.value }] : [])), no = got.flatMap((r, i) => (r.status === "rejected" ? [{ e: some[i].e, x: r.reason as unknown }] : []));
    // (the same words once, however many were refused with them)
    for (const words of new Set(no.map(({ x }) => wrong(x)))) toast.error(words);
    for (const { e, x } of no) if (maybe(x)) lost(`${called(e)} was moved`, x, true);
    // (several days of a series that went with one of them have gone too)
    const did = [...all.filter((a) => went.some((w) => w.e === a.e || (!!seriesOf(w.e, w.how) && seriesOf(w.e, w.how) === seriesOf(a.e, a.how)))).map((a) => called(a.e)), ...others.map((o) => `“${o.name}”`)], said = did.length === 1 ? `Moved ${did[0]}` : `Moved ${did.length} things`;
    // (said at once: some of them have no way back)
    const stay = [...new Set(went.filter((x) => !x.back).map((x) => `${called(x.e)}${x.how.which === "following" ? " and those after it" : ""}`))], words = stay.length ? `${said}. ${stay.join(", ")} can't be taken back from here` : said;
    if (others.length || went.some((x) => x.back)) tellOf(words, altogether([...others.map((o) => o.back), ...went.map((x): Back => x.back ?? (() => ({ words: `${called(x.e)} ${x.how.which === "following" ? "and those after it stay where they are" : "stays where it is"} now.`, next: "over" })))]), ...went.flatMap((x) => [x.e, x.made]));
    else if (went.length) final(said);
    return did.length > 0;
  }, [ask, final, lost, send, tellOf, toast]);

  const remove = useCallback(async (blocks: Block[]): Promise<boolean> => {
    const events = blocks.flatMap((b) => (b.kind === "event" && b.movable ? [b.event] : [])); if (!events.length) return false;
    const hows = await Promise.all(events.map((e) => ask(e, "remove"))); if (hows.some((h) => !h)) return false;
    const some = once(events.map((e, i) => ({ e, how: hows[i]! }))), key = `kcal-gone-${some[0].e.id}-${Date.now()}`;
    some.forEach((x) => overtake(x.e, x.how));
    // (what was typed in them and not saved is there again with them: taken back, or refused)
    const typed = events.map((e, i) => ({ with: some.find((x) => x.e === e) ?? some.find((x) => seriesOf(x.e, x.how) === seriesOf(e, hows[i]!)), again: takeUnsaved(e.id) })), again = (x: unknown) => typed.forEach((t) => { if (t.with === x) t.again(); });
    const gone = some.map((x) => latest.current.data.remove(x.e, x.how));
    // (out of sight they go at once, as when the page is closed: lib/cal/book)
    const away = () => { if (document.visibilityState === "hidden") toast.dismiss(key); }, over = () => { waiting.current.delete(key); document.removeEventListener("visibilitychange", away); };
    waiting.current.set(key, new Set(some.flatMap((x) => (x.e.series ? [x.e.series] : [])))); document.addEventListener("visibilitychange", away);
    // (they go when the message does: nobody gets a cancellation while there's still an Undo to press)
    const one = done(some.length === 1 ? `Deleted ${called(some[0].e)}` : `Deleted ${some.length} events`, () => {
      over();
      const back = gone.map((g) => g.undo() !== false); if (!back.includes(true)) return false;
      const late = some.filter((x, i) => { if (back[i]) again(x); return !back[i]; });
      return !late.length || { words: `${[...new Set(late.map((x) => called(x.e)))].join(", ")} had gone already, and can't be brought back. The others are back.`, next: "over" };
    }, { key, onExpire: () => { over(); gone.forEach((g) => g.now()); } });
    // (refused, it's there again and was never done; and where nobody can tell, that's the last thing in its place)
    let left = gone.length; gone.forEach((g, i) => { g.sent.catch((x) => { again(some[i]); if (!--left) off(one); if (maybe(x)) lost(`${called(some[i].e)} was deleted`, x); else toast.error(wrong(x)); }); });
    return true;
  }, [ask, done, lost, off, overtake, toast]);

  /** to another calendar: one of a series by itself, or all of it (Google and Outlook can't split one there) */
  const moveTo = useCallback(async (e: ExternalEvent, key: string): Promise<boolean> => {
    const all = latest.current.data.accounts.flatMap((a) => a.calendars), to = all.find((c) => c.key === key), from = all.find((c) => c.connectionId === e.connectionId && (c.calendarId === e.calendarId || (c.primary && !e.calendarId)));
    const how = await ask(e, "calendar", undefined, undefined, to?.provider); if (!how) return false;
    try {
      const r = await sure(e, how, (h) => latest.current.data.moveTo(e, key, h)); if (!r) return false;
      const { got: made } = r, said = `Moved ${called(e)} to another calendar`; goesOn(e.id, made);
      // (days that had something of their own have lost it, and going back wouldn't bring it again)
      if (r.anyway || !from) { final(said); return true; }
      const one = tellOf(said, () => { const it = nowOf(made); return taking(called(it), async () => { const back = await sure(it, how, (h) => latest.current.data.moveTo(it, from.key, h)); if (!back) return null; goesOn(it.id, back.got); }, { stays: `${called(it)} stays where it is now.`, once: true }); }, e, made);
      // (what comes back is a copy of that day: the series has left it out)
      if (e.series && how.which === "this") one.then = `Taken back: ${said}. That day is on its own now, no longer part of the series.`;
      return true;
    } catch (x) { if (maybe(x)) lost(`${called(e)} was moved to another calendar`, x); else toast.error(wrong(x)); return false; }
  }, [ask, final, goesOn, lost, nowOf, sure, tellOf, toast]);

  /** something just made, taken away again: there's nothing to wait for */
  const unmake = useCallback((made: ExternalEvent, tell: boolean): Promise<Came> => {
    const it = nowOf(made);
    return taking(called(it), async () => { const gone = latest.current.data.remove(it, { which: it.series ? "all" : "this", tell: tell && othersIn(it).length > 0 }); gone.now(); try { await gone.sent; } catch (x) { /* (gone already: that's what was wanted) */ if (reasonOf(x) !== "gone") throw x; } }, { stays: `${called(it)} is still there.` });
  }, [nowOf]);
  /** the ones nobody can tell about, by their forms: sent again from there, it's the same event */
  const unsure = useRef(new Map<string, One>());
  /** something new. Refused, it's thrown: whoever asked has the words still. `form`: its id (Draft.key) */
  const create = useCallback(async (key: string, e: EventInput, how?: SendHow, form?: string): Promise<ExternalEvent> => {
    const clear = () => { const was = form && unsure.current.get(form); if (was) { off(was); unsure.current.delete(form); } };
    try {
      const made = await latest.current.data.create(key, e, how, form); clear();
      tellOf(`Added “${e.title || "No title"}”`, () => unmake(made, !!how?.tell), made);
      return made;
    } catch (x) { if (maybe(x)) { clear(); const one = lost(`“${e.title || "No title"}” was added`, x, true); if (form) unsure.current.set(form, one); } throw x; }
  }, [lost, off, tellOf, unmake]);

  /** the same again at another time: its guests aren't asked, so nobody hears of it. Gives back the copies that were made */
  const copy = useCallback(async (list: { e: ExternalEvent; key: string; when: EventInput["when"] }[]): Promise<ExternalEvent[]> => {
    const { data: d } = latest.current, got = await Promise.allSettled(list.map(async ({ e: was, key, when }) => {
      const e = await d.details(was), outlook = d.accounts.some((a) => a.provider === "microsoft" && a.calendars.some((c) => c.key === key));
      return d.create(key, { title: e.title, when, location: e.location, description: e.description, ...(e.free ? { free: true } : {}), ...(e.ownColor && e.color ? { color: e.color } : {}),
        // (Outlook has one reminder, and nothing that's public)
        ...(e.privacy === "private" || (e.privacy === "public" && !outlook) ? { privacy: e.privacy } : {}), ...(e.reminders && (!outlook || e.reminders.length < 2) ? { reminders: e.reminders } : {}) }, { tell: false });
    }));
    const made = got.flatMap((r) => (r.status === "fulfilled" ? [r.value] : []));
    for (const no of new Set(got.flatMap((r) => (r.status === "rejected" ? [wrong(r.reason)] : [])))) toast.error(no);
    got.forEach((r, i) => { if (r.status === "rejected" && maybe(r.reason)) lost(`${called(list[i].e)} was copied`, r.reason, true); });
    if (made.length) done(made.length === 1 ? `Copied “${made[0].title || "No title"}”` : `Copied ${made.length} events`, altogether(made.map((e) => () => unmake(e, false))));
    return made;
  }, [done, lost, toast, unmake]);

  return { change, changeAll, create, copy, remove, moveTo, undo, remember, done, final, lost };
}
