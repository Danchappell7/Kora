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
import { useCrm } from "../../data/store";
import { calendarTrip, setCalendarTrip } from "./calendarTrip";
import { errorText } from "./lib";
import { Notice } from "./parts";

/** A mailbox in use that has no calendar with it. */
export const wantsCalendar = (m: Pick<CrmMailbox, "enabled" | "calendarId">): boolean => m.enabled && !m.calendarId;

/** Straight to Google, in its own tab, so this page and anything half written stay where they are. True once it's open. */
export function useConnectCalendar(m: CrmMailbox | undefined): { connect(): Promise<boolean>; busy: boolean; error: string | null } {
  const [busy, setBusy] = useState(false), [error, setError] = useState<string | null>(null);
  const connect = async () => {
    if (!m || busy) return false;
    const tab = window.open("", "_blank"); // opened on the click itself: a browser blocks one that comes later
    setBusy(true); setError(null);
    try {
      const { store } = await import("../../../data/store");
      const url = await store.getCalendarAuthUrl("google", { finishInApp: true, hint: m.address });
      noteConnectFrom(window.location.pathname + window.location.search, undefined, "calendar"); setCalendarTrip(m.id);
      if (tab && !tab.closed) { tab.opener = null; tab.location.href = url; } else window.location.assign(url);
      return true;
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
  const crm = useCrm(), toast = useToast(), busy = useRef(false);
  const { model } = crm.act, { mailboxes, me } = crm;
  const look = useCallback(async () => {
    const id = calendarTrip(), m = mailboxes.find((x) => x.id === id && x.userId === me.id);
    if (!m || busy.current || document.visibilityState === "hidden") return;
    if (m.calendarId) { setCalendarTrip(null); return; }
    busy.current = true;
    try {
      const { store } = await import("../../../data/store");
      const there = (await store.listCalendarConnections()).some((c) => c.provider === "google" && c.accountEmail.trim().toLowerCase() === m.address.toLowerCase());
      if (!there || !calendarTrip()) return; // not yet, or another tab has seen to it
      setCalendarTrip(null);
      toast.success(`${m.address}'s calendar is connected. Kanbo is reading your meetings.`);
      await model((b) => b.syncMailbox(m.id));
    } catch { /* it's looked for again when they next come back to the page, and each time the mailbox is read */ }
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
  const crm = useCrm();
  useCalendarBack();
  const m = crm.mailboxes.find((x) => x.id === offer && x.userId === crm.me.id);
  const { connect, busy, error } = useConnectCalendar(m);
  if (!m || !wantsCalendar(m)) return null;
  return (
    <Sheet open onClose={onClose} width={420} label="Add its calendar too?" title="Add its calendar too?" footer={<>
      <Button variant="ghost" onClick={onClose}>Not now</Button>
      <Button variant="primary" icon="calendarPlus" loading={busy} onClick={() => { void connect().then((ok) => { if (ok) onClose(); }); }}>Add calendar</Button>
    </>}>
      <p className="kce-about">Your meetings with contacts then show on their records and on Home, next to the emails. Google asks you once more, for <b>{m.address}</b>.</p>
      {error && <Notice tone="error">{error}</Notice>}
    </Sheet>
  );
}
