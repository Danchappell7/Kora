/* KANBO — Calendar: what hasn't been saved yet: changes to events, by event, a word with an answer, and something new that's half written. Kept
   beside the page, not in it: choosing another event, closing the panel or going to another page of Kanbo loses nothing that was typed. And in
   this tab's sessionStorage under the person's own id, as Kanbo's other drafts are (lib/taskDrafts), so neither does a reload, or a phone that
   closes the app (lib/whileAway). Signing out takes all of it away: what an event says is private. */
import { useSyncExternalStore } from "react";
import type { ExternalEvent } from "../../../data/types";
import { reasonOf } from "../../../lib/cal/api";
import { draftSays } from "../../../lib/cal/draft";
import { bothChanged, formOf, patchOf, rebase, type EventForm } from "../../../lib/cal/fields";
import { notesHtml } from "../../../lib/cal/html";
import type { CalendarData, Draft, EventInput } from "../../../lib/cal/types";
import { comesBack } from "../../../lib/pageGoing";
import { calendarDrafts, clearOthersCalendar, onForgetDrafts } from "../../../lib/taskDrafts";
import { passOn } from "./useDetails";

export interface Unsaved {
  e: ExternalEvent; form: EventForm; zone: string;
  /** the form as it was sent, while there's no answer yet. What's typed meanwhile is in `form` */
  sent?: EventForm;
  /** the form as it went out, until there's an answer: it may have been saved. This is kept over a reload */
  out?: EventForm;
  /** …and there'll be none any more. due: the calendar has still to be asked; unknown: that didn't tell either */
  lost?: "due" | "unknown";
  /** changed in the calendar too since somebody began typing: saving puts theirs in its place, so it's said first */
  both?: (keyof EventInput)[];
  /** what else of its name was in its account when it was typed in (panel/itsDay: sign): none of those is what it has become since */
  beside?: string[];
}
let all: ReadonlyMap<string, Unsaved> = new Map(), notes: ReadonlyMap<string, string> = new Map(), aside: readonly Draft[] = [], whose = "";
/** the one that's being written in the form; the ones on their way to the calendar, in the words they have by now, by their ids; and the ones
 *  from before the page was loaded again that nothing has been said about yet */
let writing: Draft | null = null, before: readonly Draft[] = [];
const going = new Map<string, Draft>();
/** signed out: until the calendar is opened again nothing is kept, and nobody is asked about it */
let over = false;
/** the page that's open goes on with one of those put aside; and the one that the next page does that with */
let goesOn: ((d: Draft) => void) | null = null, wanted: Draft | null = null;
const told = new Set<() => void>(), hear = (f: () => void) => { told.add(f); return () => { told.delete(f); }; };
const tell = () => { keep(); told.forEach((f) => f()); };
/** there's something in it to save */
export const changed = (u: Unsaved): boolean => Object.keys(patchOf(u.e, u.form, u.zone)).length > 0;
const put = (id: string, u: Unsaved | null) => { const next = new Map(all); if (u) next.set(id, u); else next.delete(id); all = next; tell(); };

/* ---- over a reload ---- */
interface Kept { all: Unsaved[]; notes: [string, string][]; aside: Draft[]; writing: Draft[] }
/** (one that was put aside is kept too, but doesn't ask: they've closed it, and may never want it back) */
const waits = (): boolean => !over && ([...all.values()].some(changed) || [...notes.values()].some((n) => n.trim()) || !!writing || going.size > 0);
/** (to the CRM this page stays, and to Google's own page and back the tab does: it's all there still) */
let stored = false;
const asks = (e: BeforeUnloadEvent) => { if (!waits() || (e as { within?: true }).within || (stored && comesBack())) return; e.preventDefault(); e.returnValue = ""; };
function keep(): void {
  if (typeof window === "undefined") return;
  if (waits()) window.addEventListener("beforeunload", asks); else window.removeEventListener("beforeunload", asks);
  if (!whose || over) return;
  try {
    const unsaid = [...before, ...going.values(), ...(writing && !going.has(writing.key ?? "") ? [writing] : [])];
    if (!all.size && !notes.size && !aside.length && !unsaid.length) { sessionStorage.removeItem(calendarDrafts(whose)); return; }
    sessionStorage.setItem(calendarDrafts(whose), JSON.stringify({ all: [...all.values()].map(({ sent: _, lost: __, ...u }) => u), notes: [...notes], aside: [...aside], writing: unsaid } satisfies Kept)); stored = true;
  } catch { stored = false; /* blocked, or full: it's here for as long as the page is */ }
}
function fetchKept(): void {
  try {
    const k = JSON.parse(sessionStorage.getItem(calendarDrafts(whose)) ?? "null") as Kept | null; if (!k) return;
    const good = k.all.filter((u) => { try { return changed(u) || !!(u.out && patchOf(u.e, u.out, u.zone)); } catch { return false; } }).map((u): Unsaved => (u.out ? { ...u, lost: "due" } : u));
    all = new Map([...good.map((u) => [u.e.id, u] as const), ...all]); notes = new Map([...k.notes, ...notes]); aside = [...k.aside.filter((d) => !d.sent), ...aside].slice(-5);
    // (one that may be there is looked up again, wherever it was)
    before = [...k.aside.filter((d) => d.sent), ...k.writing];
  } catch { /* blocked, or from another version of Kanbo */ }
}
const empty = () => { all = new Map(); notes = new Map(); aside = []; before = []; writing = null; wanted = null; going.clear(); };
onForgetDrafts(() => { empty(); over = true; whose = ""; tell(); });

/** the calendar of this person is open: what somebody else left unsaved in this tab isn't theirs to see */
export function keptFor(me: string): void {
  over = false; clearOthersCalendar(me); if (whose === me) return;
  if (whose) empty();
  whose = me; fetchKept(); keep();
}
/** what was being written, or on its way, when the page was loaded again: each once. An event waits until the calendars are known */
export function writtenBefore(known: boolean): Draft[] { const now = before.filter((d) => known || d.makes === "task"); before = before.filter((d) => !now.includes(d)); return now; }
/** what the form of something new has in it by now. null: it's closed */
export function writes(d: Draft | null): void { const next = d && draftSays(d) ? d : null, newer = !!d?.key && going.has(d.key) && going.get(d.key) !== d; if (newer) going.set(d!.key!, d!); if (next === writing && !newer) return; writing = next; keep(); }
/** it's sent now, and what's typed from here on is kept with it, whether its form is open or not; until there's an answer */
export function goes(d: Draft & { key: string }): void { going.set(d.key, d); keep(); }
export const goingNow = (key: string): Draft | undefined => going.get(key);
export function wrote(key: string): void { if (going.delete(key)) keep(); }

/* ---- changes ---- */
export function edit(e: ExternalEvent, form: EventForm, zone: string): void {
  const was = formOf(e, zone), u: Unsaved = { ...all.get(e.id), e, form, zone };
  // (a space at the end changes nothing yet, but a word may follow it: what's typed stays as it was typed)
  put(e.id, u.sent || changed(u) || form.title !== was.title || form.location !== was.location || form.notes !== was.notes ? u : null);
}
/** a newer copy of it has come: what was typed goes on top of that */
export function renew(e: ExternalEvent): void {
  const had = all.get(e.id); if (!had || had.e === e || had.sent || had.lost === "due" || (had.lost && had.e.etag === e.etag)) return;
  const { out: _, lost: __, ...u } = had; if (had.out) put(e.id, u);
  const was = formOf(u.e, u.zone), now = formOf(e, u.zone), both = [...new Set([...(u.both ?? []), ...bothChanged(u.form, was, now)])];
  put(e.id, both.length ? { ...u, both } : u); edit(e, rebase(u.form, was, now), u.zone);
}
export const unsavedOf = (id: string): Unsaved | undefined => all.get(id);
export function besides(id: string, others: string[]): void { const u = all.get(id); if (u) put(id, { ...u, beside: others }); }
export function forget(id: string): void { if (all.has(id)) put(id, null); }
/** thrown away, with the word for an answer */
export function discard(id: string): void { keepNote(id, null); forget(id); }
/** on its way: from here on, what's typed is typed on top of this */
export function sending(id: string): void { const u = all.get(id); if (u) put(id, { ...u, sent: u.form }); }
/** It goes out at this moment (nothing more is asked first). Gives back what to do when there's no good answer. lost: nobody can tell whether it was
 *  saved, and it has another id if it was */
function went(id: string): (lost: boolean) => void {
  const u = all.get(id); if (!u?.sent) return () => undefined;
  put(id, { ...u, out: u.sent, lost: undefined });
  return (lost) => { const now = all.get(id); if (now) put(id, lost ? { ...now, lost: "unknown" } : { ...now, out: u.out, lost: u.lost }); };
}
/** refused: everything that was typed is there still, the newest of it too */
export function refused(id: string): void { const u = all.get(id); if (u?.sent) put(id, { ...u, sent: undefined }); }
/** saved, or gone to another calendar: only what the calendar hasn't got yet is left of it */
export function carry(from: string, made: ExternalEvent): void {
  // (there are other words in that one already: these stay where they are, and the line goes on asking about them)
  if (from !== made.id && !all.get(from)?.sent && all.has(made.id)) { passOn(from, made); return; }
  const note = notes.get(from); if (note !== undefined && from !== made.id) { keepNote(from, null); keepNote(made.id, note); }
  const u = all.get(from); if (!u || (from === made.id && !u.sent)) { passOn(from, made); return; }
  // (an answer leaves out very long notes, and how it repeats: those are as they were sent)
  const was = formOf(u.e, u.zone), sent = u.sent ?? was, full = passOn(from, made, { description: sent.notes === was.notes ? u.e.description : notesHtml(sent.notes), repeat: sent.repeat ?? undefined });
  // (A series that went on by its own step: this day has the id now that the next one had. What's waiting to be saved in that one stays there, and only what
  // has been typed here since this was sent goes on top of it)
  forget(from); if (from !== made.id) renew(full); const waits = all.get(made.id);
  edit(full, rebase(u.form, sent, waits?.form ?? formOf(full, u.zone)), waits?.zone ?? u.zone);
}
/** nobody could tell what became of it */
export function unknown(id: string): void { const u = all.get(id); if (u?.out) put(id, { ...u, lost: "unknown" }); }
/** What became of a change that had no answer, now that the calendar's own copy of the event is here. true: it was made; false: it wasn't; null:
 *  something else has been changed there too, or this may not be the same one */
export function cameOf(u: Unsaved, got: ExternalEvent): boolean | null {
  const out = u.out ?? u.form, was = formOf(u.e, u.zone), now = formOf(got, u.zone), left = Object.keys(patchOf(got, rebase(out, was, now), u.zone)).length;
  return !left ? true : got.id === u.e.id && left === Object.keys(patchOf(u.e, out, u.zone)).length && !bothChanged(out, was, now).length ? false : null;
}
/** …it was: only what was typed since is left */
export function cameOut(id: string, got: ExternalEvent): void { const u = all.get(id); if (!u?.out) return; put(id, { ...u, sent: u.out, out: undefined, lost: undefined }); carry(id, got); }
/** …or it has to be looked at: all that was typed, on top of what the calendar has */
export function stillOpen(id: string, got: ExternalEvent): void { const u = all.get(id); if (!u) return; const { out: _, lost: __, ...rest } = u; forget(id); put(got.id, rest); renew(got); }
/** It has another id by now (its series was moved somewhere): what was typed goes over to it, on top of what the calendar has, and so does the word for
 *  an answer. false: something else is typed in that one already, and neither is written over */
export function follow(from: string, got: ExternalEvent): boolean {
  if (from === got.id) { renew(got); return true; }
  const note = notes.get(from); if (all.has(got.id) || (note !== undefined && notes.has(got.id))) return false;
  if (note !== undefined) { keepNote(from, null); keepNote(got.id, note); }
  stillOpen(from, got); return true;
}
/** something new was made, and there was more typed in its form meanwhile: that's a change to the event now */
export function carryOn(made: ExternalEvent, form: EventForm, sent: EventForm, zone: string): boolean {
  const full = passOn(null, made, { description: sent.notes.trim() ? notesHtml(sent.notes) : undefined, repeat: sent.repeat ?? undefined });
  edit(full, rebase(form, sent, formOf(full, zone)), zone);
  return all.has(made.id);
}
export const useUnsaved = (): ReadonlyMap<string, Unsaved> => useSyncExternalStore(hear, () => all);
/** the event went away: nothing of it is left to save. What was there, for when it's brought back */
export function takeUnsaved(id: string): () => void { const u = all.get(id); forget(id); return () => { if (u && !over && !all.has(id)) put(id, u); }; }
/** what's typed goes along with what's done: a change that's on its way is kept as it was sent, and one that's taken back just after it was made
 *  leaves no line about words in an event that isn't there */
export const withWords = (data: CalendarData): CalendarData => ({ ...data, change: async (e, patch, how) => {
  const back = went(e.id);
  // (only what's changed for more than one of a series gets other ids: any other is there to look at, under the one it had)
  try { return await data.change(e, patch, how); } catch (x) { back(reasonOf(x) === "unavailable" && !!e.series && !!how?.which && how.which !== "this"); throw x; }
}, remove: (e, how) => {
  const back = takeUnsaved(e.id), gone = data.remove(e, how); gone.sent.catch(back);
  return { ...gone, undo: () => { const r = gone.undo(); if (r !== false) back(); return r; } };
} });

/* ---- one event under two ids ---- */
const first = new Map<string, string>(); let others = 0;
/** it has another id from here on (moved to another calendar, or a series of its own): still the same one, and its panel stays as it is. What has the id
 *  that it had, now or later, is another one (the days of a series go by the ids of those beside them when it's moved by its own step) */
export function sameOne(from: string, to: string): void { if (first.size > 300) first.clear(); first.set(to, oneOf(from)); first.set(from, `${from} ${++others}`); }
export const oneOf = (id: string): string => first.get(id) ?? id;

/** a word with an answer, until the answer is given. null: there's none */
export function keepNote(id: string, text: string | null): void { const next = new Map(notes); if (text === null) next.delete(id); else next.set(id, text); notes = next; tell(); }
export const noteOf = (id: string): string | null => notes.get(id) ?? null;
export const useNote = (id: string): string | null => useSyncExternalStore(hear, () => noteOf(id));

/** something new that was put aside with words in it: the next new one offers to go on with the latest. null: forget them */
export const putAside = (d: Draft | null): void => { aside = d && !over ? [...aside, d].slice(-5) : []; tell(); };
/** taken up again: this one, or the latest */
export function takeAside(d = aside[aside.length - 1]): Draft | null { if (!d || !aside.includes(d)) return null; aside = aside.filter((x) => x !== d); tell(); return d; }
/** "Go on" in a message, which stays when its page goes: the page that's open by now does it, or the one that `open` opens */
export function goOnWith(d: Draft, open?: () => void): void { if (!aside.includes(d)) return; if (goesOn) goesOn(d); else if (open) { wanted = d; open(); } }
/** this page is open, and does that. Gives back how it stops */
export function onGoOn(f: (d: Draft) => void): () => void { goesOn = f; const d = wanted; wanted = null; if (d) f(d); return () => { if (goesOn === f) goesOn = null; }; }
export const useAside = (): Draft | null => useSyncExternalStore(hear, () => aside[aside.length - 1] ?? null);
/** they've signed out, and the page is only on its way off the screen */
export const isOver = (): boolean => over;
