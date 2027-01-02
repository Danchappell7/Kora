/* ============================================================
   KANBO — Calendar: something new, between the grid and its form
   (pure). Where it is belongs to the grid as much as to the form:
   `spot` is the one truth for that, and the rest is in `more`.
   ============================================================ */
import type { Task } from "../../data/types";
import { addDays, clock, dayAt, instantOf, minuteAt } from "./days";
import { spotOf, whenOfForm, type EventForm } from "./fields";
import { notesHtml } from "./html";
import { followDay } from "./repeat";
import type { Draft, EventInput, Spot } from "./types";
import { quickWhen } from "./words";

export function formOfDraft(d: Draft, zone: string): EventForm {
  const more = d.more?.form ?? {}, at = more.zone ?? zone, { spot } = d, allDay = spot.minute == null;
  const start = instantOf(spot.day, spot.minute ?? 0, zone), end = start + spot.length * 60_000;
  const clockOf = allDay ? { day: spot.day, minute: 540, endDay: addDays(spot.day, Math.max(1, spot.days ?? 1) - 1), endMinute: 600 } : { day: dayAt(start, at), minute: minuteAt(start, at), endDay: dayAt(end, at), endMinute: minuteAt(end, at) };
  const f: EventForm = { repeat: null, people: [], meet: false, location: "", notes: "", free: false, privacy: "default", reminders: null, color: null, ...more, title: d.title, allDay, ...clockOf, zone: at, tz: more.tz ?? zone };
  return { ...f, repeat: followDay(f.repeat, d.more?.repeatFrom ?? f.day, f.day, f.zone, allDay) };
}
const same = (a: Spot, b: Spot) => a.day === b.day && a.minute === b.minute && a.length === b.length && (a.days ?? 1) === (b.days ?? 1);
/** put at another time by hand. The words in its title that said the one before have done their part: they go, or they'd be wrong there */
export function withSpot(d: Draft, spot: Spot, today: string): Draft {
  if (same(spot, d.spot) || !readWords(d, today).length) return { ...d, spot };
  const { read: _, ...more } = d.more ?? {};
  return { ...d, title: madeTitle(d, today), spot, more };
}
export function withForm(d: Draft, f: EventForm, zone: string, today: string): Draft {
  const { title, allDay: _a, day, endDay: _e, minute: _m, endMinute: _n, ...rest } = f, at = withSpot({ ...d, title }, spotOf(f, zone), today);
  return { ...at, more: { ...at.more, form: rest, repeatFrom: day } };
}

/** the title as it's typed: "1pm" in it puts the block at one. Taken out again, it goes back */
export function withTitle(d: Draft, title: string, today: string): Draft {
  const read = d.more?.read, held = read && same(read.to, d.spot), base = held ? read.from : d.spot, q = quickWhen(title, today), { read: _, ...more } = d.more ?? {};
  const no = read && !held ? read.said : d.more?.refused;   // (dragged since: the words have had their turn)
  if (!q || (no !== undefined && q.said.join("|") === no)) return { ...d, title, spot: base, more: no !== undefined ? { ...more, refused: no } : more };
  const spot: Spot = { ...base, ...(q.day ? { day: q.day } : {}), ...(q.minute !== undefined ? { minute: q.minute } : {}), ...(q.length ? { length: q.length } : {}) };
  if (spot.minute != null) delete spot.days;
  return { ...d, title, spot, more: { ...more, read: { from: base, to: spot, said: q.said.join("|") } } };
}
/** what in the title is being read as its time */
export const readWords = (d: Draft, today: string): string[] => (d.more?.read && same(d.more.read.to, d.spot) ? quickWhen(d.title, today)?.said ?? [] : []);
export function refuseWords(d: Draft, _today: string): Draft {
  const { read, ...more } = d.more ?? {};
  return read ? { ...d, spot: read.from, more: { ...more, refused: read.said } } : d;
}
export const madeTitle = (d: Draft, today: string): string => (readWords(d, today).length ? quickWhen(d.title, today)!.title : d.title).trim();

export function inputOf(d: Draft, zone: string, today = d.spot.day): EventInput {
  const f = formOfDraft(d, zone);
  return {
    title: madeTitle(d, today), when: whenOfForm(f), ...(f.location.trim() ? { location: f.location.trim() } : {}), ...(f.notes.trim() ? { description: notesHtml(f.notes) } : {}), ...(f.people.length ? { people: f.people } : {}), ...(f.meet ? { meet: true } : {}),
    ...(f.repeat ? { repeat: f.repeat } : {}), ...(f.free ? { free: true } : {}), ...(f.privacy !== "default" ? { privacy: f.privacy } : {}), ...(f.reminders ? { reminders: f.reminders } : {}), ...(f.color ? { color: f.color } : {}),
  };
}
/** an event after all, or a task: its notes go with it */
export function withMakes(d: Draft, makes: Draft["makes"]): Draft {
  if (makes === d.makes) return d;
  const { notes, form, ...more } = d.more ?? {};
  return makes === "task" ? { ...d, makes, more: { ...more, form, notes: form?.notes || notes } } : { ...d, makes, more: { ...more, notes, ...(form || notes ? { form: { ...form, notes: notes ?? "" } } : {}) } };
}
/** one that was put aside, where it's taken up again: without what isn't here, and only what can be made here */
export function draftHere(d: Draft, here: { projects: { id: string }[]; people: { id: string }[]; tasks: boolean; events: boolean }): Draft {
  const { projectId, assigneeId, ...more } = d.more ?? {};
  const at: Draft = { ...d, more: { ...more, ...(here.projects.some((x) => x.id === projectId) ? { projectId } : {}), ...(here.people.some((x) => x.id === assigneeId) ? { assigneeId } : {}) } };
  return !here.events ? withMakes(at, "task") : !here.tasks ? withMakes(at, "event") : at;
}
export function taskOf(d: Draft, today: string): Partial<Task> & { title: string } {
  // (a task has no field for a place: it's said under the notes)
  const { spot, more } = d, place = more?.form?.location?.trim(), notes = [more?.notes?.trim(), place && `Place: ${place}`].filter(Boolean).join("\n\n");
  return { title: madeTitle(d, today), dueDate: spot.day, ...(spot.minute == null ? {} : { dueTime: clock(spot.minute), focusMin: spot.length }), ...(more?.projectId ? { projectId: more.projectId } : {}), ...(more?.assigneeId ? { assigneeId: more.assigneeId } : {}), ...(notes ? { description: notes } : {}) };
}
/** somebody has filled something in: it isn't thrown away by a click elsewhere */
export function draftSays(d: Draft): boolean {
  const f = d.more?.form;
  return !!(d.title.trim() || d.more?.notes?.trim() || f?.location?.trim() || f?.notes?.trim() || f?.people?.length);
}
