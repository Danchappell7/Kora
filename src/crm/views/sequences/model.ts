/* ============================================================
   KANBO CRM — sequences: results, what changed since publishing,
   and the starters. Plain logic, no React.
   ============================================================ */
import type { Enrollment, Id, Sequence, SequenceSettings, SequenceStep } from "../../../../supabase/functions/_shared/crm/types";
import { DEFAULT_SEQUENCE_SETTINGS, isTimeZone } from "../../../../supabase/functions/_shared/crm/sequence";
import { plural } from "../email/lib";
import { alike, meet, type Side } from "../email/together";
export { STARTERS, type Starter } from "./templates";

export const stepId = (): string => (typeof crypto !== "undefined" && "randomUUID" in crypto ? crypto.randomUUID() : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`);
export function defaultSettings(): SequenceSettings {
  let tz = ""; try { tz = Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { /* old browser */ }
  return { ...DEFAULT_SEQUENCE_SETTINGS, ...(isTimeZone(tz) ? { timezone: tz } : {}) };
}

/* ---------- results ---------- */
export interface Results { enrolled: number; active: number; paused: number; reached: number; replied: number; meetings: number; finished: number; bounced: number; unsubscribed: number; stopped: number; replyRate: number | null }
/** Reply rate is of the people who've had at least one email, so new additions don't drag it down. */
export function resultsOf(list: Pick<Enrollment, "status" | "step">[]): Results {
  const n = (s: Enrollment["status"]) => list.filter((e) => e.status === s).length;
  const reached = list.filter((e) => e.step > 0 || e.status === "replied" || e.status === "meeting").length;
  const replied = n("replied");
  return { enrolled: list.length, active: n("active"), paused: n("paused"), reached, replied, meetings: n("meeting"), finished: n("finished"), bounced: n("bounced"), unsubscribed: n("unsubscribed"), stopped: n("unsubscribed") + n("bounced") + n("exited") + n("failed"), replyRate: reached ? replied / reached : null };
}
/** What ended after each email went: a meeting, a bounce, an unsubscribe. The last one they got is the one it counts for. */
export interface StepEnds { meetings: number; bounced: number; unsubscribed: number }
export const endsAt = (list: Pick<Enrollment, "status" | "step">[], i: number): StepEnds => {
  const n = (s: Enrollment["status"]) => list.filter((e) => e.status === s && Math.max(0, e.step - 1) === i).length;
  return { meetings: n("meeting"), bounced: n("bounced"), unsubscribed: n("unsubscribed") };
};
export const percent = (x: number | null): string => (x === null ? "–" : `${Math.round(x * 100)}%`);
export const ENROLLMENT_LABEL: Record<Enrollment["status"], { label: string; tone: "neutral" | "accent" | "ok" | "warn" | "signal" }> = {
  active: { label: "Active", tone: "accent" }, paused: { label: "Paused", tone: "warn" }, finished: { label: "Finished", tone: "neutral" }, replied: { label: "Replied", tone: "ok" },
  meeting: { label: "Meeting booked", tone: "ok" }, unsubscribed: { label: "Unsubscribed", tone: "neutral" }, bounced: { label: "Bounced", tone: "signal" }, exited: { label: "Taken out", tone: "neutral" }, failed: { label: "Stopped", tone: "signal" },
};
export type SeqState = "draft" | "live" | "paused";
export const stateOf = (s: Pick<Sequence, "published" | "enabled">): SeqState => (!s.published ? "draft" : s.enabled ? "live" : "paused");
export const STATE_LABEL: Record<SeqState, { label: string; tone: "neutral" | "ok" | "warn" }> = { draft: { label: "Draft", tone: "neutral" }, live: { label: "Live", tone: "ok" }, paused: { label: "Paused", tone: "warn" } };

/** On unless it's been turned off: sequences made before there was a choice wait too. */
export const waitsWhenAway = (s: Pick<SequenceSettings, "pauseWhenAway">): boolean => s.pauseWhenAway !== false;
/** The day they're back, while that's still to come ("5 Jan"); null when nobody's waiting for them. */
export function awayTill(e: Pick<Enrollment, "status" | "awayUntil">, now = new Date()): string | null {
  const day = e.awayUntil?.slice(0, 10);
  if (e.status !== "active" || !day) return null;
  const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
  if (day < today) return null;
  return new Date(`${day}T12:00:00`).toLocaleDateString("en-GB", { day: "numeric", month: "short", ...(day.slice(0, 4) !== today.slice(0, 4) && Date.parse(day) - now.getTime() > 200 * 86_400_000 ? { year: "numeric" as const } : {}) });
}

/* ---------- two people in one sequence ---------- */
export interface Work { name: string; steps: SequenceStep[]; settings: SequenceSettings }
/** What one email is made of, each part changed on its own. The words and their formatting are one. */
const PARTS: (keyof SequenceStep)[][] = [["delayDays"], ["reply"], ["subject"], ["body", "html"]];
const sameStep = (a: SequenceStep, b: SequenceStep) => a.id === b.id && PARTS.every((p) => alike(a, b, p));
export const sameSteps = (a: SequenceStep[], b: SequenceStep[]): boolean => a.length === b.length && a.every((s, i) => sameStep(s, b[i]));
const keysOf = (a: SequenceSettings, b: SequenceSettings) => [...new Set([...Object.keys(a), ...Object.keys(b)])] as (keyof SequenceSettings)[];
export const sameSettings = (a: SequenceSettings, b: SequenceSettings): boolean => alike(a, b, keysOf(a, b));
export const sameWork = (a: Work, b: Work): boolean => a.name.trim() === b.name.trim() && sameSteps(a.steps, b.steps) && sameSettings(a.settings, b.settings);

/** Two people's emails as one, from what they both started with. An email one of them deleted stays if the other changed it. */
export function mergeSteps(was: SequenceStep[], mine: SequenceStep[], theirs: SequenceStep[], prefer: Side = "mine", both: (id: string) => void = () => {}): SequenceStep[] {
  const by = (l: SequenceStep[]) => new Map(l.map((s) => [s.id, s]));
  const w = by(was), m = by(mine), t = by(theirs), out = new Map<string, SequenceStep>();
  for (const id of new Set([...m.keys(), ...t.keys()])) {
    const old = w.get(id), a = m.get(id), b = t.get(id), only = a ?? b!;
    if (a && b) out.set(id, meet(old, a, b, PARTS, prefer, () => both(id)));
    else if (!old || !sameStep(old, only)) out.set(id, only);
  }
  // in the order of whoever moved them; a new one stays behind the email it was put after
  const shared = (l: SequenceStep[]) => l.filter((s) => w.has(s.id) && m.has(s.id) && t.has(s.id)).map((s) => s.id).join();
  const [first, then] = shared(mine) !== shared(was) ? [mine, theirs] : [theirs, mine];
  const order = first.map((s) => s.id).filter((id) => out.has(id));
  then.forEach((s, i) => {
    if (!out.has(s.id) || order.includes(s.id)) return;
    let at = i - 1;
    while (at >= 0 && !order.includes(then[at].id)) at--;
    order.splice(at < 0 ? 0 : order.indexOf(then[at].id) + 1, 0, s.id);
  });
  return order.map((id, i) => { const s = out.get(id)!; return i === 0 && s.reply ? { ...s, reply: false } : s; });
}
/** A teammate's work and mine as one. `clash` says in words what both of us changed ("email 2"), or null. */
export function mergeWork(was: Work, mine: Work, theirs: Work, prefer: Side = "mine"): { work: Work; clash: string | null } {
  const hit = new Set<string>();
  // (a space at the end of a name isn't a change)
  const tidy = (w: Work) => ({ name: w.name.trim() === was.name.trim() ? was.name : w.name });
  const { name } = meet(tidy(was), tidy(mine), tidy(theirs), [["name"]], prefer, () => hit.add("the name"));
  const steps = mergeSteps(was.steps, mine.steps, theirs.steps, prefer, (id) => hit.add(`email ${mine.steps.findIndex((s) => s.id === id) + 1}`));
  const settings = meet(was.settings, mine.settings, theirs.settings, keysOf(mine.settings, theirs.settings).map((k) => [k]), prefer, () => hit.add("the settings"));
  const all = [...hit];
  return { work: { name: name === was.name ? mine.name : name, steps, settings }, clash: all.length ? all.length > 1 ? `${all.slice(0, -1).join(", ")} and ${all[all.length - 1]}` : all[0] : null };
}

/* ---------- what publishing would change ---------- */
const days = (n: number, business: boolean) => (n === 0 ? "no wait" : `${plural(n, business ? "working day" : "day")}`);
/** In words, one line per change. [] when the draft is what's live. */
export function changesSince(s: Pick<Sequence, "steps" | "settings" | "published">): string[] {
  const live = s.published;
  if (!live) return [];
  const out: string[] = [];
  const was = new Map(live.steps.map((x, i) => [x.id, { ...x, i }]));
  const kept = s.steps.filter((x) => was.has(x.id)), order = live.steps.filter((x) => kept.some((k) => k.id === x.id)).map((x) => x.id);
  s.steps.forEach((x, i) => {
    const old = was.get(x.id), name = `Email ${i + 1}`;
    if (!old) { out.push(`${name} is new`); return; }
    const bits: string[] = [];
    if (order[kept.indexOf(x)] !== x.id) bits.push(`was email ${old.i + 1}`);
    if (old.reply !== x.reply && i > 0) bits.push(x.reply ? "now replies in the same conversation" : "now starts its own conversation");
    if (old.subject !== x.subject && !(x.reply && i > 0)) bits.push("new subject");
    if (old.body !== x.body) bits.push("new wording");
    else if ((old.html ?? "") !== (x.html ?? "")) bits.push("new formatting");
    if (old.delayDays !== x.delayDays) bits.push(`${days(x.delayDays, s.settings.businessDays)} instead of ${days(old.delayDays, live.settings.businessDays)}`);
    if (bits.length) out.push(`${name}: ${bits.join(", ")}`);
  });
  live.steps.forEach((x, i) => { if (!s.steps.some((y) => y.id === x.id)) out.push(`Email ${i + 1} as it is now is removed`); });
  const a = s.settings, b = live.settings;
  if (a.from !== b.from || a.to !== b.to) out.push(`Sends between ${a.from} and ${a.to} instead of ${b.from} and ${b.to}`);
  if (a.timezone !== b.timezone) out.push(`Uses ${zoneName(a.timezone)} time instead of ${zoneName(b.timezone)}`);
  if (a.businessDays !== b.businessDays) out.push(a.businessDays ? "Sends on working days only" : "Sends at weekends too");
  if (a.exitOnMeeting !== b.exitOnMeeting) out.push(a.exitOnMeeting ? "Stops when a meeting is booked" : "Carries on after a meeting is booked");
  if (waitsWhenAway(a) !== waitsWhenAway(b)) out.push(waitsWhenAway(a) ? "Waits while someone's away" : "Carries on while someone's away");
  return out;
}
export const zoneName = (tz: string): string => (tz.split("/").pop() ?? tz).replace(/_/g, " ");
/** The subject a step goes out with: a reply keeps the first subject above it. */
export function subjectOf(steps: SequenceStep[], i: number): string {
  if (!steps[i]) return "";
  if (i === 0 || !steps[i].reply) return steps[i].subject;
  let n = i - 1;
  while (n > 0 && steps[n].reply) n--;
  const base = steps[n].subject.replace(/^\s*re\s*:\s*/i, "");
  return base ? `Re: ${base}` : "";
}
export const waitLine = (s: SequenceStep, i: number, settings: SequenceSettings): string =>
  s.delayDays === 0 ? (i === 0 ? "Goes as soon as they're added" : "Goes straight after") : `${i === 0 ? "Goes" : "Waits"} ${plural(s.delayDays, settings.businessDays ? "working day" : "day")}${i === 0 ? " after they're added" : ""}`;

/** An address or its domain is on a list ("acme.com", "ann@acme.com"). */
export function onList(email: string, list: string[]): boolean {
  const e = email.toLowerCase(), domain = e.split("@")[1] ?? "";
  return list.some((x) => { const v = x.trim().toLowerCase().replace(/^@/, ""); return !!v && (v === e || v === domain || (!v.includes("@") && domain.endsWith(`.${v}`))); });
}

/** Square brackets left in a starter are for the writer to fill: publishing with them still there is worth a warning. */
export const blanksIn = (steps: SequenceStep[]): { step: number; text: string }[] =>
  steps.flatMap((s, i) => [...`${s.reply && i > 0 ? "" : s.subject}\n${s.body}`.matchAll(/\[([^[\]\n]{3,80})\]/g)].map((m) => ({ step: i, text: m[0] })));
export const withIds = (steps: Omit<SequenceStep, "id">[]): SequenceStep[] => steps.map((s) => ({ ...s, id: stepId() }));
export type { Id };
