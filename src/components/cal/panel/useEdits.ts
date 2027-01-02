/* ============================================================
   KANBO — Calendar: changes to events, from the grid and from the
   panels: what has to be asked is asked, it's sent, and there's a way
   back. The last twenty can be taken back with ⌘Z, one by one, also
   after their message has gone.
   ============================================================ */
import { useCallback, useRef } from "react";
import type { ExternalEvent } from "../../../data/types";
import { undoPatch } from "../../../lib/cal/fields";
import type { Block, CalendarData, EventInput, SendHow } from "../../../lib/cal/types";
import type { useToast } from "../../Toast";
import { othersIn } from "../../../lib/cal/people";
import type { AskHow } from "../parts";
import { carry, takeUnsaved } from "./unsaved";

/** words for somebody: what was wrong, or that it didn't save */
export const wrong = (e: unknown) => (e instanceof Error && e.message ? e.message : "Couldn't save that. Please try again.");
/** false: it was too late to take it back */
type Back = () => void | boolean;
const LATE = "It has gone already, so it can't be taken back.";

export function useEdits({ data, ask, toast, zone, now, moved }: { data: CalendarData; ask: AskHow; toast: ReturnType<typeof useToast>; zone: string; /** the event as it is by now: others may have changed it since */ now(id: string): ExternalEvent | undefined; /** it has another id from here on (moved to another calendar, or a series of its own) */ moved?(from: string, to: string): void }) {
  const last = useRef<{ said: string; back: Back }[]>([]), latest = useRef({ data, now, moved }); latest.current = { data, now, moved };
  /** the way back from something just done. It works once, from its message or from ⌘Z */
  const remember = useCallback((said: string, back: Back) => {
    const one = { said, back };
    last.current = [...last.current, one].slice(-20);
    return (): void | false => {
      if (!last.current.includes(one)) return;
      last.current = last.current.filter((x) => x !== one);
      if (back() === false) { toast.error(LATE); return false; }   // (said: the app's ⌘Z needn't say it was taken back)
    };
  }, [toast]);
  const done = useCallback((said: string, back: Back, ms = 10000) => toast.action(said, "Undo", remember(said, back), { ms }), [remember, toast]);
  const undo = useCallback((): boolean => {
    const one = last.current.pop(); if (!one) return false;
    if (one.back() === false) toast.error(LATE); else toast.success(`Taken back: ${one.said}`);
    return true;
  }, [toast]);

  const change = useCallback(async (e: ExternalEvent, patch: Partial<EventInput>, said?: string, what: "change" | "move" = "change"): Promise<boolean> => {
    const how = await ask(e, what, patch); if (!how) return false;
    const was = undoPatch(e, patch, zone);
    try {
      const made = await latest.current.data.change(e, patch, how); carry(e.id, made); if (made.id !== e.id) latest.current.moved?.(e.id, made.id);
      // (this one and those after it became a series of its own: the old one can't be put together again from here)
      if (how.which !== "following") done(said ?? `Saved “${e.title || "No title"}”`, () => { const { data: d, now: at } = latest.current; void d.change(at(made.id) ?? made, was, patch.repeat !== undefined && made.series ? { ...how, which: "all" } : how).catch((x) => toast.error(wrong(x))); });
      else toast.success(said ?? "Saved");
      return true;
    } catch (x) { toast.error(wrong(x)); return false; }
  }, [ask, done, toast, zone]);

  /** several at once: one question, one message, and one way back for all of them. `also`: what else goes with them (tasks), once it's been said yes to */
  const changeAll = useCallback(async (list: { e: ExternalEvent; patch: Partial<EventInput> }[], said: string, also: () => Back[]): Promise<boolean> => {
    const hows = await Promise.all(list.map((x) => ask(x.e, "move", x.patch))); if (hows.some((h) => !h)) return false;
    const backs = also(), got = await Promise.allSettled(list.map((x, i) => latest.current.data.change(x.e, x.patch, hows[i]!)));
    got.forEach((r, i) => {
      if (r.status === "rejected") return;
      const { e, patch } = list[i], made = r.value; if (made.id !== e.id) latest.current.moved?.(e.id, made.id);
      if (hows[i]!.which !== "following") backs.push(() => { const { data: d, now: at } = latest.current; void d.change(at(made.id) ?? made, undoPatch(e, patch, zone), hows[i]!).catch((x) => toast.error(wrong(x))); });
    });
    // (the same words once, however many were refused with them)
    for (const no of new Set(got.flatMap((r) => (r.status === "rejected" ? [wrong(r.reason)] : [])))) toast.error(no);
    if (backs.length) done(said, () => backs.forEach((b) => b()));
    return backs.length > 0;
  }, [ask, done, toast, zone]);

  const remove = useCallback(async (blocks: Block[]): Promise<boolean> => {
    const events = blocks.flatMap((b) => (b.kind === "event" && b.movable ? [b.event] : [])); if (!events.length) return false;
    const hows = await Promise.all(events.map((e) => ask(e, "remove"))); if (hows.some((h) => !h)) return false;
    const typed = events.map((e) => takeUnsaved(e.id)), gone = events.map((e, i) => latest.current.data.remove(e, hows[i]!));
    done(events.length === 1 ? `Deleted “${events[0].title || "No title"}”` : `Deleted ${events.length} events`, () => { const back = gone.map((g) => g.undo()); back.forEach((x, i) => { if (x !== false) typed[i](); }); return back.some((x) => x !== false); }, 6000);
    gone.forEach((g) => { g.sent.catch((x) => toast.error(wrong(x))); });
    return true;
  }, [ask, done, toast]);

  const answer = useCallback(async (e: ExternalEvent, a: "yes" | "maybe" | "no", note?: string): Promise<boolean> => {
    const how = await ask(e, "answer"); if (!how) return false;
    try { await latest.current.data.answer(e, a, { ...how, tell: true, ...(note ? { note } : {}) }); return true; } catch (x) { toast.error(wrong(x)); return false; }
  }, [ask, toast]);

  /** to another calendar: one of a series by itself, or all of it (Google and Outlook can't split one there) */
  const moveTo = useCallback(async (e: ExternalEvent, key: string): Promise<boolean> => {
    const how = await ask(e, "calendar"); if (!how) return false;
    const from = latest.current.data.accounts.flatMap((a) => a.calendars).find((c) => c.connectionId === e.connectionId && (c.calendarId === e.calendarId || (c.primary && !e.calendarId)));
    try {
      const made = await latest.current.data.moveTo(e, key, how); carry(e.id, made); if (made.id !== e.id) latest.current.moved?.(e.id, made.id);
      if (from) done(`Moved “${e.title || "No title"}” to another calendar`, () => { void latest.current.data.moveTo(latest.current.now(made.id) ?? made, from.key, how).then((back) => { if (back.id !== made.id) latest.current.moved?.(made.id, back.id); }).catch((x) => toast.error(wrong(x))); });
      return true;
    } catch (x) { toast.error(wrong(x)); return false; }
  }, [ask, done, toast]);

  /** something new, or a copy. Refused, it's thrown: whoever asked has the words still */
  const create = useCallback(async (key: string, e: EventInput, how?: SendHow, said = `Added “${e.title || "No title"}”`): Promise<ExternalEvent> => {
    const made = await latest.current.data.create(key, e, how);
    done(said, () => { const { data: d, now: at } = latest.current, it = at(made.id) ?? made, gone = d.remove(it, { which: it.series ? "all" : "this", tell: !!how?.tell && othersIn(it).length > 0 }); gone.sent.catch((x) => toast.error(wrong(x))); });
    return made;
  }, [done, toast]);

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
    if (made.length) done(made.length === 1 ? `Copied “${made[0].title || "No title"}”` : `Copied ${made.length} events`, () => made.forEach((e) => { latest.current.data.remove(latest.current.now(e.id) ?? e).sent.catch((x) => toast.error(wrong(x))); }));
    return made;
  }, [done, toast]);

  return { change, changeAll, create, copy, remove, answer, moveTo, undo, remember, done };
}
