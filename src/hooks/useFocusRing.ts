import { useCallback, useEffect, useRef, useState } from "react";
import { isNative } from "../lib/native";
import { PHONE_KEPT } from "../lib/phoneNotices";
import { BREAK_OVER, firstSilence, FOCUS_OVER, switchRingOn, tellRing, type Rung } from "../lib/ring";
import { alertFor, STALE_ALERT_MS, type FocusTimer } from "./useFocusTimer";

/** For the focus page: one quiet line, once, when the phone won't say that the time is up. */
export interface FocusRing { silent: boolean; switchOn(): void }

/**
 * In the phone app: keeps the phone told of when the block that runs ends, and sees to it that its end is said once. By the page when
 * Kanbo was in front at that moment; otherwise by the phone, and by the page only if the phone hasn't (its notices are off, or Android is
 * still late with it). Out of sight nothing is changed on the phone, which may be about to say it: only what somebody chose just before
 * they left (no names, no notices) still gets there. On the website this does nothing.
 */
export function useFocusRing(focus: FocusTimer, on: { uid: string | undefined; /** the task's, for the notice */ title: string; /** is the focus page open */ open: boolean;
  /** anything that may have changed what the phone should say (Settings closed) */ again?: unknown; /** the page's own words, when the focus page isn't there to show it */ say(words: string): void }): FocusRing {
  const { endsAt = null, phase, pomodoro, notice, running, seconds, targetMin } = focus, { uid, title, open, again } = on;
  const say = useRef(on.say), openNow = useRef(open); say.current = on.say; openNow.current = open;
  const [rung, setRung] = useState<Rung | null>(null), [line, setLine] = useState(false), [look, setLook] = useState(0);
  const since = useRef(Date.now()), dealt = useRef(0), chosen = useRef(false);   // in front since when; the last end that has been dealt with; what they want has just been kept

  useEffect(() => {
    if (!isNative()) return;
    const seen = () => { if (document.visibilityState === "hidden") return; since.current = Date.now(); setLook((n) => n + 1); };
    const kept = () => { chosen.current = true; setLook((n) => n + 1); };
    document.addEventListener("visibilitychange", seen);
    window.addEventListener(PHONE_KEPT, kept);
    return () => { document.removeEventListener("visibilitychange", seen); window.removeEventListener(PHONE_KEPT, kept); };
  }, []);

  const spent = running ? 0 : seconds;   // (while it runs the clock does it: the phone isn't told every second)

  useEffect(() => {
    if (!isNative()) return;
    const length = targetMin * 60_000, held = endsAt === null && spent > 0 ? { left: Math.max(0, length - spent * 1000), length, phase, title } : null;
    const run = endsAt === null ? null : { endsAt, length, phase, pomodoro, title }, now = chosen.current;
    chosen.current = false;
    if (document.visibilityState === "hidden") { if (now && (run ? run.endsAt > Date.now() : held)) void tellRing(run, uid, held); return; }
    let gone = false;
    const ended = notice?.ended ?? 0, here = () => {
      dealt.current = ended;
      if (!notice || Date.now() - ended > STALE_ALERT_MS) return;
      alertFor(notice.kind, notice.min);
      navigator.vibrate?.([12, 60, 12]);
      if (!openNow.current) say.current(notice.kind === "breakOver" ? BREAK_OVER : FOCUS_OVER);
    };
    if (ended && ended !== dealt.current && since.current <= ended) here();
    void tellRing(run, uid, held).then((r) => {
      if (gone || !r) return;
      setRung(r);
      if (!ended || ended === dealt.current) return;
      if (r.said >= ended - 1000) dealt.current = ended; else here();
    });
    return () => { gone = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [endsAt, spent, targetMin, phase, pomodoro, title, notice?.ended, uid, again, look]);

  useEffect(() => {
    if (!open) setLine(false);
    else if (rung?.can && !rung.on && firstSilence(uid)) setLine(true);
  }, [open, rung, uid]);

  const switchOn = useCallback(() => { void switchRingOn(uid).then(() => setLook((n) => n + 1)); }, [uid]);
  return { silent: line && !rung?.on, switchOn };
}
