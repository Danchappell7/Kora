/* ============================================================
   KANBO — Calendar: changes to events, from the grid and from the
   panels: what has to be asked is asked, it's sent, and there's a way
   back. The last twenty can be taken back with ⌘Z, one by one, also
   after their message has gone.
   ============================================================ */
import { useCallback, useEffect, useRef } from "react";
import type { ExternalEvent } from "../../../data/types";
import { reasonOf } from "../../../lib/cal/api";
import { undoPatch } from "../../../lib/cal/fields";
import type { Block, CalendarData, Changed, EventInput, SendHow } from "../../../lib/cal/types";
import { pushUndo, undoPlace } from "../../../lib/undoStack";
import type { useToast } from "../../Toast";
import { othersIn } from "../../../lib/cal/people";
import type { AskHow } from "../parts";
import { carry, takeUnsaved } from "./unsaved";

/** words for somebody: what was wrong, or that it didn't save */
export const wrong = (e: unknown) => (e instanceof Error && e.message ? e.message : "Couldn't save that. Please try again.");
/** false: it was too late to take it back. Words: what stays, and why */
type Said = boolean | string;
type Back = () => void | Said | Promise<Said>;
/** some days of a series were changed by themselves, and would go back to its own time: nothing is done before that's been said yes to */
const mustAsk = (x: unknown) => reasonOf(x) === "changed_days";
const LATE = "It has gone already, so it can't be taken back.";
const called = (e: ExternalEvent) => `“${e.title || "No title"}”`;
const seriesOf = (e: ExternalEvent, how: SendHow) => (e.series && how.which && how.which !== "this" ? `${e.connectionId}|${e.calendarId}|${e.series}` : null);
/** Several days of one series, answered with more than "only this one": that goes out once, from the earliest of them. */
function once<T extends { e: ExternalEvent; how: SendHow }>(list: T[]): T[] {
  const first = new Map<string, T>();
  for (const x of list) { const k = seriesOf(x.e, x.how), was = k && first.get(k); if (k && (!was || Date.parse(x.e.start) < Date.parse(was.e.start))) first.set(k, x); }
  return list.filter((x) => { const k = seriesOf(x.e, x.how); return !k || first.get(k) === x; });
}
/** a message's own name */
let n = 0;
/** what came of all of them: true, when every one is as it was */
const altogether = async (all: (void | Said | Promise<Said>)[]): Promise<Said> => { const no = (await Promise.all(all)).flatMap((x) => (x === false ? [LATE] : typeof x === "string" ? [x] : [])); return no.length ? [...new Set(no)].join(" ") : true; };

export function useEdits({ data, ask, toast, zone, now, moved }: { data: CalendarData; ask: AskHow; toast: ReturnType<typeof useToast>; zone: string; /** the event as it is by now: others may have changed it since */ now(id: string): ExternalEvent | undefined; /** it has another id from here on (moved to another calendar, or a series of its own) */ moved?(from: string, to: string): void }) {
  /** back null: it can't be taken back, and nothing from before it either until that's been said */
  const last = useRef<{ said: string; back: Back | null }[]>([]), latest = useRef({ data, now, moved }); latest.current = { data, now, moved };
  const here = useRef(true); useEffect(() => { here.current = true; return () => { here.current = false; }; }, []);
  const take = useCallback((one: { said: string; back: Back | null }, quiet: boolean): void | false => {
    const r = one.back!(), say = (x: void | Said, soft: boolean) => { if (x === false) toast.error(LATE); else if (typeof x === "string") toast.error(x); else if (!soft) toast.success(`Taken back: ${one.said}`); return x === false || typeof x === "string"; };
    // (sent off: that it's as it was is said when it is)
    if (r instanceof Promise) { r.then((x) => say(x, false), (x) => toast.error(wrong(x))); return false; }
    return say(r, quiet) ? false : undefined;
  }, [toast]);
  /** the way back from something just done. It works once, from its message or from ⌘Z */
  const remember = useCallback((said: string, back: Back) => {
    const one = { said, back };
    last.current = [...last.current, one].slice(-20);
    return (): void | false => {
      if (!last.current.includes(one)) return;
      last.current = last.current.filter((x) => x !== one);
      return take(one, true);   // (false: it's been said here, so the app's ⌘Z needn't)
    };
  }, [take]);
  const done = useCallback((said: string, back: Back, o: { onExpire?: () => void; key?: string } = {}) => toast.action(said, "Undo", remember(said, back), { ms: 10000, ...o }), [remember, toast]);
  /** …and where there's none. ⌘Z says so too, while the app still has older messages to go through and afterwards. tell: what's said now, if it's something else */
  const final = useCallback((said: string, tell?: () => void) => {
    const words = `${said}. That can't be taken back from here.`, place = undoPlace(), again = () => { pushUndo(words, () => { toast.toast(words); again(); return false; }, undefined, place); };
    last.current = [...last.current, { said: words, back: null }].slice(-20); if (tell) tell(); else toast.success(words); again();
  }, [toast]);
  /** what was done to a series and has its message up still: something newer is done to it, and the message goes. ⌘Z has them all, in their order */
  const told = useRef<{ key: string; of: (string | undefined)[] }[]>([]);
  const tellOf = useCallback((said: string, back: Back, ...some: ExternalEvent[]) => { const key = `kcal-did-${++n}`; told.current = [...told.current, { key, of: some.map((e) => e.series) }].slice(-20); done(said, back, { key }); }, [done]);
  const undo = useCallback((): boolean => {
    const one = last.current[last.current.length - 1]; if (!one) return false;
    if (!one.back) { toast.toast(one.said); return true; }
    last.current = last.current.slice(0, -1); take(one, false);
    return true;
  }, [take, toast]);

  /** deletions whose message is still up, by their series */
  const waiting = useRef(new Map<string, Set<string>>());
  /** Something for more than one of a series is next: a deletion of one of its days goes before it (lib/cal/book), so its Undo is over too. */
  const overtake = useCallback((e: ExternalEvent, how: SendHow) => {
    if (!e.series) return;
    for (const t of told.current) if (t.of.includes(e.series)) toast.dismiss(t.key);
    if (seriesOf(e, how)) for (const [key, of] of [...waiting.current]) if (of.has(e.series)) toast.dismiss(key);
  }, [toast]);

  /** Sends it, and once more if the server had to ask first and they said yes. null: they didn't */
  const sure = useCallback(async <H extends SendHow, T>(e: ExternalEvent, how: H, send: (how: H) => Promise<T>): Promise<T | null> => {
    overtake(e, how);
    try { return await send(how); } catch (x) {
      if (!mustAsk(x)) throw x;
      if (await ask(e, "change", undefined, wrong(x))) return send({ ...how, anyway: true });
      // (they've gone to another page: there was nobody to ask)
      if (!here.current) toast.error(`${called(e)} is as it was: some of its days were changed by themselves, and Kanbo has to ask you first. Try again in the calendar.`);
      return null;
    }
  }, [ask, overtake, toast]);

  /** Sends one change, and has its way back: what was there before, as the calendar had it. back null: there's none, and the server is the one that
   *  knows: "this one and those after it" are a series of their own now, or a whole series moved that had days of its own */
  const send = useCallback(async (e: ExternalEvent, patch: Partial<EventInput>, how: SendHow): Promise<{ made: ExternalEvent; back: Back | null } | null> => {
    const was = undoPatch(e, patch, zone), got = await sure(e, how, (h) => latest.current.data.change(e, patch, h)); if (!got) return null;
    const { before, ...made } = got as Changed, then: SendHow = { ...how, ...(patch.repeat !== undefined && made.series ? { which: "all" as const } : {}), back: before };
    if (made.id !== e.id) latest.current.moved?.(e.id, made.id);
    return { made, back: before ? async () => {
      const it = latest.current.now(made.id) ?? made;
      try { return (await sure(it, then, (h) => latest.current.data.change(it, was, h))) ? true : `${called(it)} stays as it is now.`; } catch (x) {
        const why = reasonOf(x); return why === "changed" ? `${called(it)} has been changed since, so Kanbo left it as it is.` : why === "gone" ? `${called(it)} isn't where it was any more, so there's nothing to take back.` : `${called(it)} stays as it is now. ${wrong(x)}`;
      }
    } : null };
  }, [sure, zone]);

  const change = useCallback(async (e: ExternalEvent, patch: Partial<EventInput>, said?: string, what: "change" | "move" = "change"): Promise<boolean> => {
    const how = await ask(e, what, patch); if (!how) return false;
    try {
      const r = await send(e, patch, how); if (!r) return false;
      carry(e.id, r.made);
      if (r.back) tellOf(said ?? `Saved ${called(e)}`, r.back, e, r.made); else final(said ?? `Saved ${called(e)}`);
      return true;
    } catch (x) { toast.error(wrong(x)); return false; }
  }, [ask, final, send, tellOf, toast]);

  /** several at once: one question, one message, and one way back for all of them. `also`: what else goes with them (tasks), once it's been said yes to */
  const changeAll = useCallback(async (list: { e: ExternalEvent; patch: Partial<EventInput> }[], said: string, also: () => Back[]): Promise<boolean> => {
    const hows = await Promise.all(list.map((x) => ask(x.e, "move", x.patch))); if (hows.some((h) => !h)) return false;
    const some = once(list.map((x, i) => ({ ...x, how: hows[i]! }))), backs = also(), got = await Promise.allSettled(some.map((x) => send(x.e, x.patch, x.how)));
    const went = got.flatMap((r, i) => (r.status === "fulfilled" && r.value ? [{ ...some[i], ...r.value }] : []));
    // (the same words once, however many were refused with them)
    for (const no of new Set(got.flatMap((r) => (r.status === "rejected" ? [wrong(r.reason)] : [])))) toast.error(no);
    // (said at once: some of them have no way back)
    const stay = [...new Set(went.filter((x) => !x.back).map((x) => `${called(x.e)}${x.how.which === "following" ? " and those after it" : ""}`))], words = stay.length ? `${said}. ${stay.join(", ")} can't be taken back from here` : said;
    if (backs.length || went.some((x) => x.back)) tellOf(words, () => altogether([...backs.map((b) => b()), ...went.map((x) => x.back?.() ?? `${called(x.e)} ${x.how.which === "following" ? "and those after it stay where they are" : "stays where it is"} now.`)]), ...went.flatMap((x) => [x.e, x.made]));
    else if (went.length) final(said);
    return backs.length + went.length > 0;
  }, [ask, final, send, tellOf, toast]);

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
    done(some.length === 1 ? `Deleted ${called(some[0].e)}` : `Deleted ${some.length} events`, () => {
      over();
      const back = gone.map((g) => g.undo() !== false); if (!back.includes(true)) return false;
      const late = some.filter((x, i) => { if (back[i]) again(x); return !back[i]; });
      return late.length ? `${[...new Set(late.map((x) => called(x.e)))].join(", ")} had gone already, and can't be brought back. The others are back.` : true;
    }, { key, onExpire: () => { over(); gone.forEach((g) => g.now()); } });
    gone.forEach((g, i) => { g.sent.catch((x) => { again(some[i]); toast.error(wrong(x)); }); });
    return true;
  }, [ask, done, overtake, toast]);

  /** to another calendar: one of a series by itself, or all of it (Google and Outlook can't split one there) */
  const moveTo = useCallback(async (e: ExternalEvent, key: string): Promise<boolean> => {
    const how = await ask(e, "calendar"); if (!how) return false;
    const from = latest.current.data.accounts.flatMap((a) => a.calendars).find((c) => c.connectionId === e.connectionId && (c.calendarId === e.calendarId || (c.primary && !e.calendarId)));
    try {
      const made = await sure(e, how, (h) => latest.current.data.moveTo(e, key, h)); if (!made) return false;
      carry(e.id, made); if (made.id !== e.id) latest.current.moved?.(e.id, made.id);
      if (from) tellOf(`Moved ${called(e)} to another calendar`, async () => {
        const it = latest.current.now(made.id) ?? made, back = await sure(it, how, (h) => latest.current.data.moveTo(it, from.key, h)); if (!back) return `${called(it)} stays where it is now.`;
        if (back.id !== made.id) latest.current.moved?.(made.id, back.id); return true;
      }, e, made);
      return true;
    } catch (x) { toast.error(wrong(x)); return false; }
  }, [ask, sure, tellOf, toast]);

  /** something just made, taken away again: there's nothing to wait for */
  const unmake = useCallback(async (made: ExternalEvent, tell: boolean): Promise<Said> => {
    const it = latest.current.now(made.id) ?? made, gone = latest.current.data.remove(it, { which: it.series ? "all" : "this", tell: tell && othersIn(it).length > 0 }); gone.now();
    try { await gone.sent; return true; } catch (x) { return `${called(it)} is still there. ${wrong(x)}`; }
  }, []);
  /** something new. Refused, it's thrown: whoever asked has the words still. `form`: its id (Draft.key) */
  const create = useCallback(async (key: string, e: EventInput, how?: SendHow, form?: string): Promise<ExternalEvent> => {
    const made = await latest.current.data.create(key, e, how, form);
    tellOf(`Added “${e.title || "No title"}”`, () => unmake(made, !!how?.tell), made);
    return made;
  }, [tellOf, unmake]);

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
    if (made.length) done(made.length === 1 ? `Copied “${made[0].title || "No title"}”` : `Copied ${made.length} events`, () => altogether(made.map((e) => unmake(e, false))));
    return made;
  }, [done, toast, unmake]);

  return { change, changeAll, create, copy, remove, moveTo, undo, remember, done, final };
}
