/* ============================================================
   KANBO — Calendar: something new, between the grid and its form
   (pure). Where it is belongs to the grid as much as to the form:
   `spot` is the one truth for that, and the rest is in `more`.
   ============================================================ */
import type { ExternalEvent, Recurrence, Task } from "../../data/types";
import { addDays, clock, dayAt, instantOf, localZone, minuteAt, weekdayOf } from "./days";
import { formOf, spotOf, whenOfForm, type EventForm } from "./fields";
import { notesHtml } from "./html";
import { sameEmail } from "./people";
import { buildRepeat, followDay, parseRepeat, sayRepeat, type Repeat } from "./repeat";
import { taskRepeat, titleWhen } from "./titleWhen";
import type { Draft, DraftMore, EventInput, Spot } from "./types";
import { whenWords } from "./words";

export function formOfDraft(d: Draft, zone: string): EventForm {
  const more = d.more?.form ?? {}, at = more.zone ?? zone, { spot } = d, allDay = spot.minute == null;
  const start = instantOf(spot.day, spot.minute ?? 0, zone), end = start + spot.length * 60_000;
  const clockOf = allDay ? { day: spot.day, minute: 540, endDay: addDays(spot.day, Math.max(1, spot.days ?? 1) - 1), endMinute: 600 } : { day: dayAt(start, at), minute: minuteAt(start, at), endDay: dayAt(end, at), endMinute: minuteAt(end, at) };
  const f: EventForm = { repeat: null, people: [], meet: false, location: "", notes: "", free: false, privacy: "default", reminders: null, color: null, ...more, title: d.title, allDay, ...clockOf, zone: at, tz: more.tz ?? zone };
  return { ...f, repeat: followDay(f.repeat, d.more?.repeatFrom ?? f.day, f.day, f.zone, allDay) };
}
export const sameSpot = (a: Spot, b: Spot) => a.day === b.day && a.minute === b.minute && a.length === b.length && (a.days ?? 1) === (b.days ?? 1);
/** put at another time by hand. The words in its title that said the one before have done their part: they go, or they'd be wrong there */
export function withSpot(d: Draft, spot: Spot, today: string): Draft {
  if (sameSpot(spot, d.spot) || !readWords(d, today).length) return { ...d, spot };
  const { read: _, ...more } = d.more ?? {};
  return { ...d, title: madeTitle(d, today), spot, more };
}
export function withForm(d: Draft, f: EventForm, zone: string, today: string): Draft {
  const { title, allDay: _a, day, endDay: _e, minute: _m, endMinute: _n, ...rest } = f, at = withSpot({ ...d, title }, spotOf(f, zone), today), { read, ...more } = at.more ?? {};
  // (another repeat by hand is the same as another time: the words that said the one before go)
  if (read?.rule && rest.repeat !== read.rule) return { ...at, title: madeTitle(at, today), more: { ...more, form: rest, repeatFrom: day } };
  return { ...at, more: { ...at.more, form: rest, repeatFrom: day } };
}

/** the form of something new, with the title it will have */
export const madeForm = (d: Draft, zone: string, today: string): EventForm => ({ ...formOfDraft(d, zone), title: madeTitle(d, today) });
/** What was typed in an event that isn't there any more, as a new one. Without those who were in that one, and without the rest of its series:
 *  neither was typed here */
export function draftOf(e: ExternalEvent, f: EventForm, zone: string, cal: string | null): Draft {
  const was = formOf(e, f.zone), { title, allDay: _a, day, endDay: _e, minute: _m, endMinute: _n, ...rest } = f;
  return { makes: "event", title, cal, clock: zone, spot: spotOf(f, zone), more: { form: { ...rest, people: f.people.filter((g) => !was.people.some((x) => sameEmail(x.email, g.email))), repeat: f.repeat === was.repeat ? null : f.repeat }, repeatFrom: day } };
}

/* ---- what its title says ---- */
/** its own words, as they're read for what it makes; a repeat begins no earlier than where it was put */
const readingOf = (d: Draft, today: string) => (d.more?.read && sameSpot(d.more.read.to, d.spot) ? titleWhen(d.title, today, { from: d.more.read.from.day, task: d.makes === "task" }) : null);
/** the repeat the words gave it, taken off again: what was there before is back, unless it was changed by hand since */
function unrepeated(more: DraftMore, read: DraftMore["read"]): DraftMore {
  if (!read?.rule || more.form?.repeat !== read.rule) return more;
  return { ...more, form: { ...more.form, repeat: read.had ?? null, ...read.hadZone }, repeatFrom: read.hadFrom };
}

/** the title as it's typed: "1pm" in it puts the block at one. Taken out again, it goes back */
export function withTitle(d: Draft, title: string, today: string, zone = localZone()): Draft {
  const read = d.more?.read, held = read && sameSpot(read.to, d.spot), base = held ? read.from : d.spot, q = titleWhen(title, today, { from: base.day, task: d.makes === "task" }), { read: _, ...left } = d.more ?? {}, more = held ? unrepeated(left, read) : left;
  const no = read && !held ? read.said : d.more?.refused;   // (dragged since: the words have had their turn)
  if (!q || (no !== undefined && q.said.join("|") === no)) return { ...d, title, spot: base, more: no !== undefined ? { ...more, refused: no } : more };
  const spot: Spot = { ...base, ...(q.day ? { day: q.day } : {}), ...(q.minute !== undefined ? { minute: q.minute } : {}), ...(q.length ? { length: q.length } : {}), ...(q.days ? { days: q.days } : {}) };
  if (spot.minute != null) delete spot.days;
  const was = { from: base, to: spot, said: q.said.join("|") }, rule = q.repeat && buildRepeat(q.repeat, zone, spot.minute == null);
  if (!rule) return { ...d, title, spot, more: { ...more, read: was } };
  // (it repeats by the clock it was said by: a form that was begun by another one goes over to it, or "every Tuesday" is a Monday there)
  const { zone: own, tz } = more.form ?? {}, over = own && own !== zone && spot.minute != null;
  return { ...d, title, spot, more: { ...more, form: { ...more.form, repeat: rule, ...(over ? { zone, tz: zone } : {}) }, repeatFrom: spot.day, read: { ...was, rule, had: more.form?.repeat ?? null, hadFrom: more.repeatFrom, ...(over ? { hadZone: { zone: own, tz } } : {}) } } };
}
/** what in the title is being read as its time */
export const readWords = (d: Draft, today: string): string[] => readingOf(d, today)?.said ?? [];
/** and where that puts it: "Mon 4 Jan, 09:00 to 09:30. Every week on Monday". Nothing when nothing was read */
export function readSays(d: Draft, zone: string, o: { today: string; twelve?: boolean }): string {
  const q = readingOf(d, o.today), { spot } = d, start = instantOf(spot.day, spot.minute ?? 0, zone), allDay = spot.minute == null; if (!q) return "";
  return whenWords({ start, end: allDay ? instantOf(addDays(spot.day, Math.max(1, spot.days ?? 1)), 0, zone) : start + spot.length * 60_000, allDay }, zone, o) + (q.repeat ? `. ${sayRepeat(q.repeat, spot.day)}` : "");
}
export function refuseWords(d: Draft, _today: string): Draft {
  const { read, ...more } = d.more ?? {};
  return read ? { ...d, spot: read.from, more: { ...unrepeated(more, read), refused: read.said } } : d;
}
export const madeTitle = (d: Draft, today: string): string => (readingOf(d, today)?.title ?? d.title).trim();

export function inputOf(d: Draft, zone: string, today = d.spot.day): EventInput {
  const f = formOfDraft(d, zone);
  return {
    title: madeTitle(d, today), when: whenOfForm(f), ...(f.location.trim() ? { location: f.location.trim() } : {}), ...(f.notes.trim() ? { description: notesHtml(f.notes) } : {}), ...(f.people.length ? { people: f.people } : {}), ...(f.meet ? { meet: true } : {}),
    ...(f.repeat ? { repeat: f.repeat } : {}), ...(f.free ? { free: true } : {}), ...(f.privacy !== "default" ? { privacy: f.privacy } : {}), ...(f.reminders ? { reminders: f.reminders } : {}), ...(f.color ? { color: f.color } : {}),
  };
}
/** an event after all, or a task: its notes go with it. today: its title is read again, since a task repeats in fewer ways */
export function withMakes(d: Draft, makes: Draft["makes"], today?: string, zone?: string): Draft {
  if (makes === d.makes) return d;
  const { notes, form, ...more } = d.more ?? {};
  const as: Draft = makes === "task" ? { ...d, makes, more: { ...more, form, notes: form?.notes || notes } } : { ...d, makes, more: { ...more, notes, ...(form || notes ? { form: { ...form, notes: notes ?? "" } } : {}) } };
  return today && d.title ? withTitle(as, d.title, today, zone) : as;
}
/** one that was put aside, where it's taken up again: without what isn't here. (An event stays one where there's no calendar for it: whether it's a task is theirs to say) */
export function draftHere(d: Draft, here: { projects: { id: string }[]; people: { id: string }[]; tasks: boolean }): Draft {
  const { projectId, assigneeId, ...more } = d.more ?? {};
  const at: Draft = { ...d, more: { ...more, ...(here.projects.some((x) => x.id === projectId) ? { projectId } : {}), ...(here.people.some((x) => x.id === assigneeId) ? { assigneeId } : {}) } };
  return !here.tasks ? withMakes(at, "event") : at;
}
/** How a task repeats, and that in words. The words that said it may be gone from its title (it was dragged, or the days went by another clock),
 *  or it was chosen while this was an event: the repeat itself is in the form */
export function oftenOf(d: Draft, zone: string): { recurrence?: Recurrence; says: string } | null {
  const rule = d.more?.form?.repeat, { day } = d.spot, r = parseRepeat(rule, d.more?.repeatFrom ?? day, d.more?.form?.zone ?? zone), recurrence = (r && taskRepeat(r)) ?? undefined; if (!rule) return null;
  const as: Partial<Record<Recurrence, Repeat>> = { daily: { every: "day", n: 1 }, weekdays: { every: "week", n: 1, on: [1, 2, 3, 4, 5] }, weekly: { every: "week", n: 1, on: [weekdayOf(day)] }, biweekly: { every: "week", n: 2, on: [weekdayOf(day)] }, monthly: { every: "month", n: 1 } };
  return recurrence ? { recurrence, says: sayRepeat(as[recurrence]!, day) } : { says: "A task can't repeat like this, so it's made once" };
}
export function taskOf(d: Draft, today: string): Partial<Task> & { title: string } {
  // (a task has no field for a place: it's said under the notes)
  const { spot, more } = d, recurrence = oftenOf(d, localZone())?.recurrence, place = more?.form?.location?.trim(), notes = [more?.notes?.trim(), place && `Place: ${place}`].filter(Boolean).join("\n\n");
  return { title: madeTitle(d, today), dueDate: spot.day, ...(spot.minute == null ? {} : { dueTime: clock(spot.minute), focusMin: spot.length }), ...(recurrence ? { recurrence } : {}), ...(more?.projectId ? { projectId: more.projectId } : {}), ...(more?.assigneeId ? { assigneeId: more.assigneeId } : {}), ...(notes ? { description: notes } : {}) };
}
/** somebody has filled something in: it isn't thrown away by a click elsewhere */
export function draftSays(d: Draft): boolean {
  const f = d.more?.form;
  return !!(d.title.trim() || d.more?.notes?.trim() || f?.location?.trim() || f?.notes?.trim() || f?.people?.length);
}
