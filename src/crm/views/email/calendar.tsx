/* ============================================================
   KANBO CRM — a mailbox's calendar. It's connected the way Kanbo
   connects any calendar (Google, in a tab of its own, straight to the
   mailbox's address), and the mailbox finds it there by that address.
   Asked for once as a mailbox joins; offered on Home and in Settings
   until it's there.
   ============================================================ */
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { Button, Sheet } from "../../../components/primitives";
import { useToast } from "../../../components/Toast";
import type { CrmMailbox, Id } from "../../../../supabase/functions/_shared/crm/types";
import { noteConnectFrom } from "../../../lib/mail/connectFrom";
import { leaveFor } from "../../../lib/native";
import { useCrm } from "../../data/store";
import { calendarTrip, setCalendarTrip } from "./calendarTrip";
import { errorText } from "./lib";
import { calendarCame, calendarIn, calendarWaits, howItWent, Notice, useLooks, wayBack } from "./parts";

/** A mailbox in use that has no calendar with it, and none on its way. */
export const wantsCalendar = (m: CrmMailbox): boolean => m.enabled && !m.calendarId && !calendarWaits(m);

/** Straight to Google, in its own tab, so this page and anything half written stay where they are. True once it's open there. */
export function useConnectCalendar(m: CrmMailbox | undefined): { connect(): Promise<boolean>; busy: boolean; error: string | null } {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const connect = async () => {
    if (!m || busy) return false;
    const tab = window.open("", "_blank"); // opened on the click itself: a browser blocks one that comes later
    setBusy(true); setError(null);
    try {
      const { store } = await import("../../../data/store");
      const url = await store.getCalendarAuthUrl("google", { finishInApp: true, hint: m.address });
      noteConnectFrom(wayBack(m.workspaceId), undefined, "calendar"); setCalendarTrip(m.id);
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url; return true; }
      void leaveFor(url); return false; // (no tab: this page goes, and nothing over it may close meanwhile. On a phone that's a step back, which would stop it)
    } catch (e) { tab?.close(); setError(errorText(e, "Google didn't open. Try again.")); return false; }
    finally { setBusy(false); }
  };
  return { connect, busy, error };
}

/** "Connect it", wherever a page misses the calendar. */
export function ConnectCalendar({ mailbox, className, children = "Connect it" }: { mailbox: CrmMailbox; className: string; children?: ReactNode }) {
  const { connect, busy, error } = useConnectCalendar(mailbox);
  return <><button type="button" className={className} disabled={busy} onClick={() => { void connect(); }}>{children}</button>{error && <span role="alert"> {error}</span>}</>;
}

/** Back from Google: once the calendar's in Kanbo, the mailbox takes it on and reads its meetings, without waiting its turn. */
function useCalendarBack(): void {
  const crm = useCrm(), toast = useToast(), busy = useRef(false), asked = useRef<Id | null>(null);
  const { model } = crm.act, { mailboxes, me } = crm;
  const look = useCallback(async () => {
    mailboxes.filter((x) => x.userId === me.id).forEach(calendarCame);
    const id = calendarTrip(), m = mailboxes.find((x) => x.id === id && x.userId === me.id);
    if (!m || busy.current || document.visibilityState === "hidden") return;
    const went = howItWent("calendar", m.id)?.said, back = went === "", itsOn = `${m.address}'s calendar is connected. Kanbo is reading your meetings.`;
    if (went) return; // it didn't work out: the guide says why
    if (m.calendarId) { calendarIn(m.id); if (back) toast.success(itsOn); return; }
    if (!back && asked.current === m.id) return; // they may still be at Google, and the one that's in Kanbo be from before, which it can't read any more
    busy.current = true;
    try {
      const { store } = await import("../../../data/store");
      const there = (await store.listCalendarConnections()).some((c) => c.provider === "google" && c.accountEmail.trim().toLowerCase() === m.address.toLowerCase());
      if (!calendarTrip()) return; // another tab has seen to it
      if (!there) { if (back) setCalendarTrip(m.id); return; } // not yet, or it was another account's
      // said now, once, and in words that are true whenever the mailbox takes it on: that may not be before its first read is over, and asking again won't hurry it
      if (back) { setCalendarTrip(m.id, 0); toast.success(`Kanbo has ${m.address}'s calendar now. Your meetings come in by themselves.`); }
      asked.current = m.id;
      const has = (await model((b) => b.syncMailbox(m.id))).calendarId, trip = calendarTrip();
      if (!has || (trip && trip !== m.id)) return;
      calendarIn(m.id);
      if (trip) toast.success(itsOn);
    } catch { /* Home and Settings look for it until it's there (calendarWaits) */ }
    finally { busy.current = false; }
  }, [mailboxes, me.id, model, toast]);
  useEffect(() => {
    const on = () => { void look(); };
    on();
    window.addEventListener("focus", on); document.addEventListener("visibilitychange", on);
    return () => { window.removeEventListener("focus", on); document.removeEventListener("visibilitychange", on); };
  }, [look]);
}

/** In the shell, over any page: the question as a mailbox joins, and the look for its calendar when they're back. */
export function CalendarGuide({ offer, onClose }: { /** a mailbox that has just joined */ offer: Id | null; onClose(): void }): JSX.Element | null {
  const crm = useCrm(), [, look] = useLooks();
  useCalendarBack();
  // they went to Google for it and it didn't work out: it's asked again, with why, until they've answered
  const trip = offer ? null : calendarTrip(), wrong = trip ? howItWent("calendar", trip)?.said : undefined;
  const m = crm.mailboxes.find((x) => x.id === (wrong ? trip : offer) && x.userId === crm.me.id);
  const { connect, busy, error } = useConnectCalendar(m);
  if (!m || !wantsCalendar(m)) return null;
  const done = () => { onClose(); look(); }, notNow = () => { if (wrong) setCalendarTrip(null); done(); };
  return (
    <Sheet open onClose={notNow} width={420} label="Add its calendar too?" title="Add its calendar too?" footer={<>
      <Button variant="ghost" onClick={notNow}>Not now</Button>
      <Button variant="primary" icon="calendarPlus" loading={busy} onClick={() => { void connect().then((ok) => { if (ok) done(); }); }}>Add calendar</Button>
    </>}>
      <p className="kce-about">Your meetings with contacts then show on their records and on Home, next to the emails. Google asks you once more, for <b>{m.address}</b>.</p>
      {(error || wrong) && <Notice tone="error">{error || wrong}</Notice>}
    </Sheet>
  );
}
