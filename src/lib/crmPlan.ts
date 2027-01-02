/* ============================================================
   KANBO — which teams have the CRM (0069). It's the paid part of Kanbo:
   Kanbo's admin opens it for a team, for good or as a trial. The
   database decides what anyone may read or change, every time; this only
   says what to draw. Before 0069, with its switch off, in the demo and
   when nobody has ever answered, every team has it, as it always was;
   and so has a team that the last answer doesn't name.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { signedOutAt } from "./crmLocal";
import { notYet } from "./newPeople";
import { reportError } from "./monitoring";
import { isNative } from "./native";
import { supabase } from "./supabase";

export interface TeamPlan { open: boolean; /** the last day of a trial */ until: string | null; /** the day somebody of the team last asked for it */ asked: string | null }
export interface CrmPlan { /** the switch is on: only some teams have the CRM */ paid: boolean; teams: Readonly<Record<string, TeamPlan>> }
const ALL: CrmPlan = { paid: false, teams: {} };

/** (signing out forgets it: lib/crmLocal.ts) */
const KEPT = "kanbo-crm-plan", GOOD_FOR = 5 * 60_000, AGAIN_MS = [5000, 15_000, 30_000], REFUSED_MS = 10_000, OLD_MS = 60_000, SOON_AGAIN_MS = 1500;
/** Nobody waits for the answer any longer than this. */
export const WAIT_MS = 4000;
/** `at`: when the database last answered, in this session. `said`: it has answered, now or the last time on this device. */
interface Known { uid: string; plan: CrmPlan; at: number; said: boolean }
let now: Known | null = null;
let asking: { uid: string; answer: Promise<CrmPlan | null> } | null = null;
/** Questions are numbered: an answer counts however late it comes, but never over the answer to a later question. */
let asked = 0, answered = 0;
/** How often the database has answered (or another tab said it had): what came since is newer, whatever the clock does. */
let answers = 0;
const heard = new Set<() => void>();
/** Told of every answer, and of every question nobody answered. */
export const hear = (f: () => void) => { heard.add(f); return () => { heard.delete(f); }; };
const tell = () => heard.forEach((f) => f());
export function __forgetCrmPlan(): void { now = null; asking = null; answered = asked; refusedAt = 0; window.clearTimeout(later); later = 0; }

/** What was known last, by this page or (no connection, or Kanbo opened afresh) on this device. */
function lastKnown(uid: string): Known {
  if (now?.uid === uid) return now;
  let plan = ALL, said = false;
  try {
    const k = JSON.parse(localStorage.getItem(KEPT) ?? "null") as { uid: string; /** null: every team has it */ teams: CrmPlan["teams"] | null } | null;
    if (k?.uid === uid) { said = true; if (k.teams && typeof k.teams === "object") plan = { paid: true, teams: k.teams }; }
  } catch { /* storage blocked */ }
  return now = { uid, plan, at: 0, said };
}
function note(uid: string, plan: CrmPlan, at: number, keep = true): void {
  now = { uid, plan, at, said: true };
  // (the app keeps that every team has it, too: it waits to hear that before it draws a way in)
  try {
    if (plan.paid || (supabase && isNative())) { if (keep) localStorage.setItem(KEPT, JSON.stringify({ uid, teams: plan.paid ? plan.teams : null })); } else localStorage.removeItem(KEPT);
  } catch { /* storage blocked */ }
  tell();
}

/** What another tab has written down. (A question of this one's that's still on its way set out before.) */
function overheard(uid: string, said: string): void {
  try {
    const k = JSON.parse(said) as { uid: string; teams: CrmPlan["teams"] | null };
    if (k.uid !== uid || !(k.teams === null || typeof k.teams === "object")) return;
    answered = ++asked; answers++; now = { uid, plan: k.teams ? { paid: true, teams: k.teams } : ALL, at: Date.now(), said: true }; tell();
  } catch { /* not ours to read */ }
}

/** (a trial answers what was asked before it: a request can only be made once it's over) */
const waiting = ({ asked: day = null, until }: Partial<TeamPlan>): string | null => (day && (!until || day > until) ? day : null);
/** Null: no answer, or none that can be read. */
async function ask(): Promise<CrmPlan | null> {
  if (!supabase) return ALL;
  try {
    const out = await supabase.rpc("my_crm");
    if (out.error) return ["PGRST202", "42883"].includes(out.error.code) ? ALL : null;      // (before 0069 there's nothing to ask)
    const a = out.data as { paid?: unknown; teams?: unknown } | null;
    if (typeof a?.paid !== "boolean") return null;
    if (!a.paid) return ALL;
    const teams = (Array.isArray(a.teams) ? a.teams : []) as ({ id: string } & Partial<TeamPlan>)[];
    return { paid: true, teams: Object.fromEntries(teams.map((t) => [t.id, { open: t.open === true, until: t.until ?? null, asked: waiting(t) }])) };
  } catch { return null; }
}
/** Asks now. Never fails, and never takes long; null: no answer yet. One that comes after all still counts, the moment it's here.
 *  (One question at a time, however many want to know.) */
export function askNow(uid: string): Promise<CrmPlan | null> {
  if (asking?.uid === uid) return asking.answer;
  lastKnown(uid);
  const n = ++asked, since = signedOutAt();
  let timer = 0;
  const answer = ask().then((plan) => {
    if (now?.uid !== uid) return null;      // (somebody else has signed in since)
    if (plan && n > answered) { answered = n; answers++; note(uid, plan, Date.now(), signedOutAt() === since); }
    return plan;
  });
  const late = new Promise<null>((ok) => { timer = window.setTimeout(() => ok(null), WAIT_MS); });
  const mine = { uid, answer: Promise.race([answer, late]).then((plan) => {
    window.clearTimeout(timer);
    if (asking === mine) asking = null;
    if (!plan) tell();      // (useAskAgain)
    return plan;
  }) };
  asking = mine;
  return mine.answer;
}
/** …and with no answer it's what was known. */
export const askCrmPlan = (uid: string): Promise<CrmPlan> => askNow(uid).then((plan) => (now?.uid === uid ? now.plan : plan ?? ALL));

/** Something was refused in a CRM that's open: has it closed? What's refused within ten seconds of that is asked about when they're over,
 *  and the page hears it then ("soon"; null: no answer). */
let refusedAt = 0, later = 0;
export function askAfterRefusal(uid: string): Promise<CrmPlan | "soon" | null> {
  if (asking?.uid === uid) return asking.answer;
  const left = refusedAt + REFUSED_MS - Date.now();
  if (left <= 0 || left > REFUSED_MS) { refusedAt = Date.now(); return askNow(uid); }
  later ||= window.setTimeout(() => { later = 0; refusedAt = Date.now(); void askNow(uid); }, left);
  return Promise.resolve(lastKnown(uid).at >= refusedAt ? "soon" : null);
}

/** What was last heard of this person's teams, and when (0: not in this session). */
export const planNow = (uid: string): { plan: CrmPlan; at: number } => lastKnown(uid);

/** What's known, kept up to date: asked once in a session, and again when Kanbo comes back to the front after a while. */
export function useCrmPlan(uid: string | null | undefined): CrmPlan {
  const plan = useSyncExternalStore(hear, useCallback(() => (uid ? lastKnown(uid).plan : ALL), [uid]));
  useEffect(() => {
    if (!uid) return;
    const look = () => { if (document.visibilityState !== "hidden" && Date.now() - lastKnown(uid).at > GOOD_FOR) void askCrmPlan(uid); };
    look();
    // (another tab of theirs has just been told: it's as good as told here)
    const other = (e: StorageEvent) => { if (e.key === KEPT && e.newValue) overheard(uid, e.newValue); };
    document.addEventListener("visibilitychange", look); window.addEventListener("online", look); window.addEventListener("storage", other);
    return () => { document.removeEventListener("visibilitychange", look); window.removeEventListener("online", look); window.removeEventListener("storage", other); };
  }, [uid]);
  return plan;
}

/** While somebody looks at a page that waits for the answer, and there's none: asked again by itself, sooner at first, and at once when the connection is back. Not while it's out of sight. */
export function useAskAgain(uid: string): /** there's no answer yet */ boolean {
  const silent = useSyncExternalStore(hear, () => answered < asked);
  useEffect(() => {
    if (!silent) return;
    let timer = 0, n = 0;
    const next = () => { timer = window.setTimeout(() => { if (document.visibilityState !== "hidden") void askNow(uid); next(); }, AGAIN_MS[Math.min(n++, AGAIN_MS.length - 1)]); };
    const back = () => { void askNow(uid); };
    next(); window.addEventListener("online", back);
    return () => { window.clearTimeout(timer); window.removeEventListener("online", back); };
  }, [uid, silent]);
  return silent;
}

/** On whatever says a team is closed: whoever comes back to it is asked for again (the yes comes by email). Null: nothing says so. */
export function useAskOnReturn(uid: string | null): void {
  useEffect(() => {
    if (!uid) return;
    const look = () => { if (document.visibilityState !== "hidden") void askCrmPlan(uid); };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [uid]);
}

const online = (): boolean => navigator.onLine !== false;
const onLine = (f: () => void) => { window.addEventListener("online", f); window.addEventListener("offline", f); return () => { window.removeEventListener("online", f); window.removeEventListener("offline", f); }; };
/** yes: the database has said so since they came here. soon: it's being asked. silent: it is, and nobody has answered for four seconds. offline: nobody can be asked. */
export type Heard = "yes" | "soon" | "silent" | "offline";
/**
 * "Closed" is only said on an answer of now: one that's kept, or that was given a while ago, is what somebody whose CRM has just been
 * opened would read. So while the last answer calls the team they're looking at `closed`, this asks, and says how far that is. An open
 * team never waits. `busy`: they're writing on the page that says it, which stays.
 */
export function useHeard(uid: string, closed: boolean, busy: () => boolean): { heard: Heard; /** from the start */ again(): void } {
  const count = useSyncExternalStore(hear, () => answers), there = useSyncExternalStore(onLine, online);
  const [since, setSince] = useState(() => ({ count: answers, turn: 0 })), again = useCallback(() => setSince((s) => ({ count: answers, turn: s.turn + 1 })), []), [gaveUp, setGaveUp] = useState<string | null>(null);
  const isBusy = useRef(busy); isBusy.current = busy;
  const how: Heard = !closed || count > since.count ? "yes" : there ? "soon" : "offline", turn = `${since.turn}|${there}`;
  // (back at this page after a while: the yes comes by email)
  useEffect(() => {
    if (!closed) return;
    const look = () => { if (document.visibilityState !== "hidden" && Date.now() - lastKnown(uid).at > OLD_MS && !isBusy.current()) again(); };
    document.addEventListener("visibilitychange", look);
    return () => document.removeEventListener("visibilitychange", look);
  }, [uid, closed, again]);
  useEffect(() => {
    if (how !== "soon") return;
    let next = 0;
    const ask = () => { void askNow(uid).then((plan) => { if (!plan && next >= 0) next = window.setTimeout(ask, SOON_AGAIN_MS); }); };
    ask();
    const stop = () => { window.clearTimeout(next); next = -1; }, over = window.setTimeout(() => { stop(); setGaveUp(turn); }, WAIT_MS);   // (from then on: useAskAgain)
    return () => { stop(); window.clearTimeout(over); };
  }, [uid, how, turn]);
  return { heard: how === "soon" && gaveUp === turn ? "silent" : how, again };
}

/** One open team is enough to know how `theirs` stand, or else each of them has to be named. */
const names = (plan: CrmPlan, theirs: string): boolean => { const ids = theirs.split(",").filter(Boolean); return !plan.paid || ids.some((w) => plan.teams[w]?.open) || ids.every((w) => plan.teams[w]); };
/** Has the database itself said, since Kanbo was opened, how these teams stand? */
export const useCrmAnswered = (uid: string | null | undefined, theirs: string): boolean =>
  useSyncExternalStore(hear, () => { if (!supabase || !uid) return true; const { plan, at } = lastKnown(uid); return at > 0 && names(plan, theirs); });
/** Is it known how these teams stand? For the phone app, which draws no way into the CRM before it is: an answer, or the one kept
 *  from the last time. After four seconds without a word it's as it always was. */
export function useCrmSaid(uid: string | null | undefined, theirs: string): boolean {
  const said = useSyncExternalStore(hear, () => {
    if (!supabase || !uid) return true;
    const { plan, said: has } = lastKnown(uid);
    return has && names(plan, theirs);
  });
  const [gaveUp, setGaveUp] = useState<string | null>(null), about = `${uid}|${theirs}`;
  useEffect(() => {
    if (said) return;
    const timer = window.setTimeout(() => setGaveUp(about), WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [said, about]);
  return said || gaveUp === about;
}

/** (a team it doesn't name isn't closed: nobody has said so yet, and the database decides anyway) */
export const crmOpenIn = (plan: CrmPlan, ws: string | null | undefined): boolean => !plan.paid || (!!ws && plan.teams[ws]?.open !== false);
/** Of these, the one whose CRM opens: the one they used last, or else the first that has it. Null: none does. */
export function firstOpen(plan: CrmPlan, theirs: readonly string[], last: string | null): string | null {
  const open = theirs.filter((w) => crmOpenIn(plan, w));
  return open.find((w) => w === last) ?? open.find((w) => plan.teams[w]) ?? open[0] ?? null;
}

const UNSENT = "Couldn’t send that. Check your connection and try again.";
/** An owner or admin asks for their team. What went wrong, in words; null: it's asked. */
export async function askForCrm(uid: string, ws: string, words: string): Promise<string | null> {
  if (!supabase) return null;
  try {
    const { data, error } = await supabase.rpc("crm_ask", { p_ws: ws, p_words: words.trim().slice(0, 500) });
    if (error) {
      if (!error.code) return UNSENT;      // (that's how it says there was no connection)
      const closed = notYet(error);
      if (!closed) reportError(error, { op: "crmAsk" });
      void askCrmPlan(uid);      // (it may have been opened meanwhile, or they aren't an admin any more)
      return closed ?? "That didn’t work. Try again in a moment.";
    }
    answered = ++asked;      // (an answer that set out before this one knows nothing of it)
    const { plan, at } = lastKnown(uid), day = (data as { asked?: string } | null)?.asked ?? new Date().toISOString().slice(0, 10);
    note(uid, { ...plan, teams: { ...plan.teams, [ws]: { ...(plan.teams[ws] ?? { open: false, until: null }), asked: day } } }, at);
    return null;
  } catch { return UNSENT; }
}

/** "14 January", with the year when it isn't this one. The database's days are days, not moments: the same wherever you are. */
export function dayWords(day: string | null): string {
  const d = new Date(`${day}T00:00:00Z`);
  if (Number.isNaN(d.getTime())) return "";
  return d.toLocaleDateString("en-GB", { day: "numeric", month: "long", timeZone: "UTC", ...(d.getUTCFullYear() === new Date().getUTCFullYear() ? {} : { year: "numeric" }) });
}
