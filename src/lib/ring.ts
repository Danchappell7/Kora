/* ============================================================
   KANBO — the end of a focus block as the phone's own notice. Only in
   the phone app, and only in one that has it (RingPlugin.swift,
   RingPlugin.java); the website has its own way (useFocusTimer.ts).

   While a block runs the phone is told when it ends and what to say, as
   the page itself sleeps as soon as Kanbo is out of sight. In front the
   phone says nothing: the page does (hooks/useFocusRing.ts).

   Nobody is asked for permission here unless they press for it. It's on
   when the phone allows Kanbo's notices and the person has them on in
   Kanbo, or has switched on just this one, on the focus page.
   ============================================================ */
import { BREAK_MIN } from "../hooks/useFocusTimer";
import { phone } from "./native";
import { chooseRing, isLeaving, phoneHere, phonePush, RING_SEEN, ringChosen } from "./phoneNotices";

/** One end: when it is, what the phone says then, and (Android) what stands over the countdown until then. */
export interface RingStep { at: number; title: string; body: string; live: string }
/** What runs: when this part ends, how long all of it is (ms), and whether a break follows by itself. */
export interface Run { endsAt: number; length: number; phase: "work" | "break"; pomodoro: boolean; title: string }
/** …or what's paused, and how much of it is left. */
export interface Held { left: number; length: number; phase: "work" | "break"; title: string }
/** The same as an iPhone shows it while it lasts: on its Lock Screen and in its Dynamic Island (FocusCard.swift). Android's countdown is made from the steps. */
export interface Card { title: string; onBreak: boolean; length: number; until?: number; then?: number; left?: number }
/** `can`: this app has it. `on`: the phone will say it. `said`: the end it told of last, or 0. */
export interface Rung { can: boolean; on: boolean; said: number }

export const FOCUS_OVER = "Focus time is over", BREAK_OVER = "Your break is over";

/** Every end there is without anybody touching anything: a Pomodoro goes into its break by itself, while the page is asleep. */
export function stepsOf(run: Run, names: boolean): RingStep[] {
  const task = names ? run.title.trim() : "";
  const over = (at: number): RingStep => ({ at, title: BREAK_OVER, body: task, live: "Break" });
  if (run.phase === "break") return [over(run.endsAt)];
  const end: RingStep = { at: run.endsAt, title: FOCUS_OVER, body: task, live: task ? `Focus: ${task}` : "Focus" };
  return run.pomodoro ? [end, over(run.endsAt + BREAK_MIN * 60_000)] : [end];
}

export function cardOf(it: Run | Held, names: boolean): Card {
  const card = { title: names ? it.title.trim() : "", onBreak: it.phase === "break", length: it.length };
  if ("left" in it) return { ...card, left: it.left };
  return { ...card, until: it.endsAt, ...(it.pomodoro && it.phase === "work" ? { then: it.endsAt + BREAK_MIN * 60_000 } : {}) };
}

let last = 0, line: Promise<unknown> = Promise.resolve();
/** Tells the phone what runs now, or (null) that nothing does (`held`: it's only paused), and hears what it has said meanwhile. One after the other, and
 *  only the newest counts. Null: a newer one has taken its place, or they're signing out, and then nothing is set any more. */
export function tellRing(run: Run | null, uid: string | undefined, held: Held | null = null): Promise<Rung | null> {
  const mine = ++last;
  const next = line.then(async (): Promise<Rung | null> => {
    if (mine !== last) return null;
    const here = await phoneHere(uid), want = here.allowed === "on" && (here.on || ringChosen(uid));
    if (mine !== last) return null;
    const leaving = isLeaving();
    try {
      const may = want && !leaving, a = run && may ? await phone("Ring", "set", { steps: stepsOf(run, here.details), card: cardOf(run, here.details) })
        : await phone("Ring", "clear", held && may ? { card: cardOf(held, here.details) } : {});
      return leaving ? null : { can: true, on: want && a.on === true, said: Number(a.said) || 0 };
    } catch { return { can: false, on: false, said: 0 }; }
  });
  line = next.catch(() => {});
  return next;
}

/** Pressed on the focus page: this one notice, whatever they've chosen for the rest. The phone asks if it never has; after a no only its
 *  own settings can change that, so they open. */
export async function switchRingOn(uid: string | undefined): Promise<void> {
  const before = ringChosen(uid), { allowed } = await phoneHere(uid);
  if (isLeaving()) return;
  chooseRing(uid, true);
  if (allowed === "ask") await phone("Kanbo", "notices", { ask: true }).catch(() => {});
  else if (allowed === "off" || before) phonePush.openSettings();   // (allowed, chosen, and still silent: Android's own switch for this kind)
}

/** The line about a silent phone is shown to each person once. True: not yet, and now it has been. */
export function firstSilence(uid: string | undefined): boolean {
  try {
    const key = RING_SEEN + (uid ?? "local");
    if (localStorage.getItem(key)) return false;
    localStorage.setItem(key, "1");
    return true;
  } catch { return false; }   // (better never than every time)
}

export function __resetRingForTests(): void { last = 0; line = Promise.resolve(); }
