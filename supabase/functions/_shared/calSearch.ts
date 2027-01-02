// ============================================================
// KANBO — finding an event by its words, in the calendars somebody has chosen
// (the `calendar` function's action "find"). What's asked, which stretches of
// time are read for it, which events say the words, and which are sent: the
// nearest ones, and of a repeating event the last that has been and the next
// two. Reading itself is the function's (`read`).
//
// Google looks for the words itself (events.list, q). Microsoft promises no
// such thing for a calendar: calendarView's page names no $filter, $search is
// for messages and people, and its search service (/search/query) knows only
// the main calendar and no personal account. So an Outlook calendar is read,
// the nearest stretches first and within a limit, and the words are looked
// for here.
//
// Pure (no Deno, nothing from elsewhere), so vitest runs it: calSearch.test.ts.
// ============================================================
import { fewRepeats, nearest, type Found } from "./calFew.ts";
import { GRAPH_SELECT, type Raw } from "./calRead.ts";

/** the fewest and the most letters that are looked for */
const SHORTEST = 2, LONGEST = 80;
/** how far back and ahead it looks, in months */
const MONTHS = 13;
/** sent at most: from one calendar, and in all */
export const EACH = 25, ALL = 60;
/** one person's searches a minute (limits.ts) */
export const A_MINUTE = 60;
/** What's asked of Outlook while the words are looked for here: the first lines of the notes, not all of them (an invitation's are a page of
 *  HTML, and this is a year of them). The Calendar asks for the whole when the event is opened. */
export const GRAPH_FIND = GRAPH_SELECT.replace(/(^|,)body(?=,|$)/, "$1bodyPreview");
/** …which are smaller, so more of them come at once */
export const GRAPH_PAGE = 500;

export interface Ask { q: string; from: number; to: number; now: number; /** the date where they are */ today?: string }
const monthsFrom = (now: number, n: number) => { const d = new Date(now); d.setUTCMonth(d.getUTCMonth() + n); return d.getTime(); };
/** What's asked, tidied. Null: too few letters, or too many. */
export function askOf(body: { q?: unknown; from?: unknown; to?: unknown; today?: unknown }, now = Date.now()): Ask | null {
  // deno-lint-ignore no-control-regex
  const q = typeof body.q === "string" ? body.q.replace(/[\s\u0000-\u001f]+/g, " ").trim() : "";
  if (q.length < SHORTEST || q.length > LONGEST) return null;
  const first = monthsFrom(now, -MONTHS), last = monthsFrom(now, MONTHS);
  const at = (v: unknown, other: number) => { const t = typeof v === "string" ? Date.parse(v) : NaN; return Number.isFinite(t) ? Math.min(Math.max(t, first), last) : other; };
  const from = at(body.from, first), to = at(body.to, last);
  // (any date there can be somewhere just now: fourteen hours ahead of Greenwich to twelve behind)
  const day = typeof body.today === "string" && /^\d{4}-\d{2}-\d{2}$/.test(body.today) ? Date.parse(body.today) : NaN, today = day <= now + 14 * 3_600_000 && day > now - 36 * 3_600_000 ? { today: body.today as string } : {};
  return { q, now, ...today, ...(from < to ? { from, to } : { from: first, to: last }) };
}

/** small letters, without their accents; a phone's apostrophe is the same one */
const fold = (s: string) => s.normalize("NFD").replace(/[\u0300-\u036f]/g, "").replace(/[\u2018\u2019]/g, "'").toLowerCase();
/** Does one of Outlook's events say every word: in its title, its place, its first lines, or the names and addresses of who's in it? */
export function saysIt(e: Raw, q: string): boolean {
  const who = [e.organizer, ...(Array.isArray(e.attendees) ? e.attendees : [])].flatMap((a: Raw) => [a?.emailAddress?.name, a?.emailAddress?.address]);
  const all = fold([e.subject, e.location?.displayName, e.bodyPreview, ...who].filter((v) => typeof v === "string").join("\n"));
  return fold(q).replace(/["\u201c\u201d]/g, "").split(" ").every((w) => all.includes(w));
}

/** The stretches of time read for it, the most wanted first: what doesn't fit any more is what's furthest away. (Both services send a stretch
 *  from its oldest day on, so the past year as one would lose the last months of it.) */
export function stretches({ from, to, now }: Ask): [number, number][] {
  const near = monthsFrom(now, -3);
  return ([[Math.max(from, near), Math.min(to, now)], [Math.max(from, now), to], [from, Math.min(to, near)]] as [number, number][]).filter(([a, b]) => a < b);
}
/** One calendar's part of the answer. `read`: its events that say the words, within these two times. What was read stays when a later stretch
 *  can't be had, and `cut` says so; without the first there's nothing to show. `more`: there were more than are sent. */
export async function findIn<T extends Found>(ask: Ask, read: (start: string, end: string, later: boolean) => Promise<{ events: T[]; cut: boolean }>): Promise<{ events: T[]; cut: boolean; more: boolean }> {
  const all = new Map<string, T>(); let cut = false, first = true;
  for (const [a, b] of stretches(ask)) {
    try {
      const got = await read(new Date(a).toISOString(), new Date(b).toISOString(), !first);
      for (const e of got.events) all.set(e.id, e);   // (what's on just now is in two of them)
      cut ||= got.cut;
    } catch (e) { if (first) throw e; cut = true; }
    first = false;
  }
  const few = nearest(fewRepeats([...all.values()], ask.now, ask.today), EACH, ask.now);
  return { events: few.list, cut, more: cut || few.more };
}
