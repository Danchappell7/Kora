/* KANBO — Calendar: changes to events that haven't been saved yet, by event. Kept beside the page, not in it: choosing another event, closing
   the panel or going to another page of Kanbo loses nothing that was typed. */
import { useSyncExternalStore } from "react";
import type { ExternalEvent } from "../../../data/types";
import { bothChanged, formOf, patchOf, rebase, type EventForm } from "../../../lib/cal/fields";
import type { Draft, EventInput } from "../../../lib/cal/types";

export interface Unsaved {
  e: ExternalEvent; form: EventForm; zone: string;
  /** the form as it was sent, while there's no answer yet. What's typed meanwhile is in `form` */
  sent?: EventForm;
  /** changed in the calendar too since somebody began typing: saving puts theirs in its place, so it's said first */
  both?: (keyof EventInput)[];
}
let all: ReadonlyMap<string, Unsaved> = new Map(), notes: ReadonlyMap<string, string> = new Map(), aside: readonly Draft[] = [], whose = "";
const told = new Set<() => void>(), tell = () => told.forEach((f) => f()), hear = (f: () => void) => { told.add(f); return () => { told.delete(f); }; };
/** there's something in it to save */
export const changed = (u: Unsaved): boolean => Object.keys(patchOf(u.e, u.form, u.zone)).length > 0;
const put = (id: string, u: Unsaved | null) => { const next = new Map(all); if (u) next.set(id, u); else next.delete(id); all = next; tell(); };

export function edit(e: ExternalEvent, form: EventForm, zone: string): void {
  const was = formOf(e, zone), u: Unsaved = { ...all.get(e.id), e, form, zone };
  // (a space at the end changes nothing yet, but a word may follow it: what's typed stays as it was typed)
  put(e.id, u.sent || changed(u) || form.title !== was.title || form.location !== was.location || form.notes !== was.notes ? u : null);
}
/** a newer copy of it has come: what was typed goes on top of that */
export function renew(e: ExternalEvent): void {
  const u = all.get(e.id); if (!u || u.e === e || u.sent) return;
  const was = formOf(u.e, u.zone), now = formOf(e, u.zone), both = [...new Set([...(u.both ?? []), ...bothChanged(u.form, was, now)])];
  put(e.id, both.length ? { ...u, both } : u); edit(e, rebase(u.form, was, now), u.zone);
}
export function forget(id: string): void { if (all.has(id)) put(id, null); }
/** on its way: from here on, what's typed is typed on top of this */
export function sending(id: string): void { const u = all.get(id); if (u) put(id, { ...u, sent: u.form }); }
/** refused: everything that was typed is there still, the newest of it too */
export function refused(id: string): void { const u = all.get(id); if (u?.sent) put(id, { ...u, sent: undefined }); }
/** saved, or gone to another calendar: only what the calendar hasn't got yet is left of it */
export function carry(from: string, made: ExternalEvent): void {
  const u = all.get(from); if (!u || (from === made.id && !u.sent)) return;
  forget(from); edit(made, rebase(u.form, u.sent ?? formOf(u.e, u.zone), formOf(made, u.zone)), u.zone);
}
export const useUnsaved = (): ReadonlyMap<string, Unsaved> => useSyncExternalStore(hear, () => all);
/** the event went away: nothing of it is left to save. What was there, for when it's brought back */
export function takeUnsaved(id: string): () => void { const u = all.get(id); forget(id); return () => { if (u && !all.has(id)) put(id, u); }; }

/** a word with an answer, until the answer is given. null: there's none */
export function keepNote(id: string, text: string | null): void { const next = new Map(notes); if (text === null) next.delete(id); else next.set(id, text); notes = next; tell(); }
export const useNote = (id: string): string | null => useSyncExternalStore(hear, () => notes.get(id) ?? null);

/** something new that was put aside with words in it: the next new one offers to go on with the latest. null: forget them */
export const putAside = (d: Draft | null): void => { aside = d ? [...aside, d].slice(-5) : []; tell(); };
/** taken up again: this one, or the latest */
export function takeAside(d = aside[aside.length - 1]): Draft | null { if (!d || !aside.includes(d)) return null; aside = aside.filter((x) => x !== d); tell(); return d; }
export const useAside = (): Draft | null => useSyncExternalStore(hear, () => aside[aside.length - 1] ?? null);

/** the calendar of this person is open: what somebody else left unsaved in this tab isn't theirs to see */
export function keptFor(me: string): void { if (whose && whose !== me) { all = new Map(); notes = new Map(); aside = []; } whose = me; }
