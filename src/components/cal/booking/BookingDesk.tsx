/* ============================================================
   KANBO — Calendar: where a booking link is made or changed. Beside
   the days on a computer, so times can be drawn while it's open; on a
   phone or a tablet held upright it comes over them, and steps aside
   while times are chosen. The page holds the times (`offers`) while
   it's there; they and the rest are kept in desk.ts until it's saved.
   ============================================================ */
import { useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { useBackCloses } from "../../../lib/backCloses";
import { bookUrl } from "../../../lib/booking";
import { ONE_PANE } from "../../../lib/breakpoints";
import { dayAt, instantOf, monthOf } from "../../../lib/cal/days";
import type { Spot } from "../../../lib/cal/types";
import { Button, IconButton, Sheet } from "../../primitives/kit";
import { copyText } from "../../rituals/shared";
import { useToast } from "../../Toast";
import type { PanelProps } from "../parts";
import { changed, leaveDesk, openDesk, putDesk, saveLink, useDesk, type Form } from "./desk";
import { LinkForm } from "./LinkForm";
import { asText, busyNow, calOf, offersOf, spotsOf, wrongWith, type Link } from "./links";
import { clashSays, hoursInSight, nextFree, takenBy } from "./offered";
import "./booking.css";

/** The calendars Kanbo may put bookings in. (The demo's can't be written to, and nothing there is real.) */
export const writableOf = (p: Pick<PanelProps, "data">) => p.data.accounts.flatMap((a) => a.calendars).filter((c) => c.canWrite);

/** how far ahead a time may be to be looked at, and gone on from */
const FAR = 400 * 86_400_000;

export function BookingDesk(p: PanelProps) {
  const { open } = useDesk(p.me);
  return open ? <Desk key={open.n} f={open} {...p} /> : null;
}

function Desk({ f, ...p }: PanelProps & { f: Form }) {
  const { zone, now, offers, onOffers, prefs, onPrefs } = p, toast = useToast(), over = useMediaQuery(ONE_PANE), finger = useMediaQuery("(pointer: coarse)");
  const { n, made, told, busy } = f, put = (x: Partial<Form>) => putDesk(n, x), leaving = f.next !== null, accounts = p.data.accounts;
  const { busy: counts, lost } = useMemo(() => busyNow(f.d.busy, accounts), [f.d.busy, accounts]), d = useMemo(() => ({ ...f.d, busy: counts }), [f.d, counts]);
  const [wrong, setWrong] = useState<ReturnType<typeof wrongWith>>(null), [aside_, setAside] = useState(false), aside = aside_ && !leaving, box = useRef<HTMLDivElement>(null), once = d.kind === "once";
  // while times are being chosen the page's grid adds to them; it has to show hours for that
  useEffect(() => { if (!once || made) return; onOffers(spotsOf(f.offers ?? f.first.offers, zone, now)); if (prefs.view !== "days") onPrefs({ view: "days" }); return () => onOffers(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  // (kept as moments: the days may be in another zone by then. The first time, that's how they began)
  useEffect(() => { if (!once || !offers || made) return; const all = offersOf(offers, zone); put({ offers: all, ...(f.began ? {} : { began: all }) }); }, [offers]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!over) box.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }); }, [over]);
  const esc = useRef(() => undefined as void), spanOf = (s: Spot) => { const start = s.at ?? instantOf(s.day, s.minute ?? 0, zone); return { start, end: start + s.length * 60_000 }; };
  // (Esc, wherever you are on the page: the page closes what's over this first, and says when there was nothing)
  useEffect(() => { if (over) return; const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[aria-modal='true'], [data-kpop], .kcal[data-open]")) { e.preventDefault(); esc.current(); } }; window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on); }, [over]);
  useBackCloses(aside, () => setAside(false));
  const spots = offers ?? [], stay = () => put({ next: null }), leave = () => (leaving || !changed(f) ? leaveDesk() : openDesk(null));
  // (what isn't connected any more is named in the form: saving is going on without it)
  const now_ = { ...d, busy: d.busy.filter((b) => !lost.some((x) => x.connection === b.connection && x.calendar === b.calendar)), offers: once ? offersOf(spots, zone) : [] };
  esc.current = leave;
  const save = async () => {
    // (its calendar was deleted, or is another account's that's gone)
    const gone = accounts.some((a) => a.id === d.connection_id && a.calendars.length > 0) && !!writableOf(p).length && !calOf(d, writableOf(p));
    const w = wrongWith(gone ? { ...now_, connection_id: null } : now_, Date.now()); setWrong(w); put({ told: null, next: null });
    if (w) { requestAnimationFrame(() => { const el = document.querySelector<HTMLElement>(`.kdesk-form [data-at="${w.at}"]`); (el?.matches("input, select") ? el : el?.querySelector<HTMLElement>("input, button"))?.focus(); el?.scrollIntoView?.({ block: "center" }); }); return; }
    put({ busy: true });
    try {
      const l = await saveLink(now_); put({ busy: false, made: l });
      if (d.id) { toast.success("Saved"); leaveDesk(n); return; }
      if (once) onOffers(null);
    } catch (e) { put({ busy: false, told: (e as Error).message }); }
  };
  // (the next hour after the last one offered that's free, where there are hours to see; and late enough to be booked at all)
  const taken = useMemo(() => takenBy(p.data.events ?? []), [p.data.events]), given = spots.filter((s) => s.minute != null).map(spanOf), after = (t: number) => Math.max(t + d.notice * 60_000, ...given.map((x) => x.end).filter((z) => z < t + FAR)), from = after(now);
  // (days that aren't in view are read too, while this is open: the ones times are offered on, and where the next would be. By month, by the clock the calendar is read by)
  const home = p.zones?.home ?? zone, { also, looked } = p.data, near = dayAt(now, home), days = (a: number, z: number) => [dayAt(a, home), dayAt(Math.max(a, z - 1), home)], known = (a: number, z: number) => !looked || days(a, z).every((x) => looked(monthOf(x)));
  // (a date that's being typed goes through years nobody means)
  const ahead = !once || made ? "" : [...new Set([...given.flatMap((x) => days(x.start, x.end)), ...days(from, from + 14 * 86_400_000)].filter((x) => x >= near && x <= dayAt(now + FAR, home)).map(monthOf))].slice(0, 12).join();
  useEffect(() => { if (!ahead) return; const t = setTimeout(() => also?.(ahead.split(",")), 250); return () => clearTimeout(t); }, [also, ahead]);
  useEffect(() => () => also?.([]), [also]);
  const clash = (s: Spot) => { const { start, end } = spanOf(s); return clashSays(start, end, taken) || (known(start, end) ? "" : "Kanbo hasn't looked at that day"); };
  const next = (): Spot | null => {
    const s = nextFree([...taken, ...given], { zone, looked: known, from: after(Date.now()), hours: hoursInSight(), weekends: prefs.weekends, length: Math.max(60, ...d.lengths.slice(0, 1)) });
    if (!s) toast.toast("Kanbo hasn't looked at your next days yet. Choose a time on the calendar, or try again in a moment.");
    return s;
  };
  const title = made ? "Ready to send" : d.id ? "Change this link" : once ? "Share times" : "Booking link";
  const inside = made ? <Ready l={made} {...p} /> : (
    <LinkForm d={d} onChange={(x) => { put({ d: x, next: null }); setWrong(null); }} accounts={accounts} lost={lost} writable={writableOf(p)} spots={spots} onSpots={(s: Spot[]) => { onOffers(s); setWrong(null); }} zone={zone} now={now} wrong={wrong} clash={clash} next={next}
      onDraw={over ? () => setAside(true) : undefined} />
  );
  const foot = made ? <Button variant="primary" size={over ? "lg" : "md"} onClick={() => leaveDesk()}>Done</Button> : leaving ? (
    <><p className="kdesk-told" role="alert">Leave without saving?</p><Button size={over ? "lg" : "md"} onClick={stay}>Stay</Button><Button variant="danger" size={over ? "lg" : "md"} onClick={() => leaveDesk()}>Leave</Button></>
  ) : (
    <>{told && <p className="kdesk-told" role="alert">{told}</p>}<Button size={over ? "lg" : "md"} onClick={leave} disabled={busy}>Cancel</Button><Button variant="primary" size={over ? "lg" : "md"} loading={busy} onClick={() => void save()}>{d.id ? "Save" : "Make the link"}</Button></>
  );
  if (aside) return (
    <div className="kdesk-bar" role="status"><span>{spots.length ? `${spots.length} time${spots.length === 1 ? "" : "s"}` : finger ? "Hold a finger on the days to add a time" : "Press or drag on the days to add times"}</span><Button variant="primary" size="lg" onClick={() => setAside(false)}>Done</Button></div>
  );
  if (over) return <Sheet open onClose={leave} side="right" width={420} label={title} title={title} footer={<div className="kdesk-foot">{foot}</div>}>{inside}</Sheet>;
  return (
    <aside className="kdesk" ref={box} aria-label={title}>
      <header className="kdesk-head"><h2>{title}</h2><IconButton icon="x" label="Close" onClick={leave} /></header>
      <div className="kdesk-body">{inside}</div>
      <div className="kdesk-foot">{foot}</div>
    </aside>
  );
}

/** It's made: here it is, to send. */
function Ready({ l, prefs, now }: PanelProps & { l: Link }) {
  const toast = useToast(), url = bookUrl(l.code), copy = async (what: string, said: string) => { if (await copyText(what)) toast.success(said); else toast.error("Couldn’t copy. Select it and copy it yourself."); }, text = asText(l, prefs.twelve, now);
  return (
    <div className="kdesk-form kdesk-ready">
      <p>{l.one_use ? "Whoever has this link can choose one of these times. It closes once somebody has." : "Whoever has this link can choose a time that’s free in your calendar."}</p>
      <input className="kfield" data-size="lg" readOnly value={url} aria-label="The link" onFocus={(e) => e.target.select()} />
      <div className="kdesk-adds"><Button variant="primary" icon="copy" onClick={() => void copy(url, "Link copied")}>Copy the link</Button><Button icon="arrowUpRight" onClick={() => window.open(url, "_blank", "noopener")}>See the page</Button></div>
      <section className="kdesk-part" aria-label="In a message"><h3>In a message</h3><pre className="kdesk-text">{text}</pre><div><Button icon="copy" onClick={() => void copy(text, "Copied")}>Copy as text</Button></div></section>
    </div>
  );
}
