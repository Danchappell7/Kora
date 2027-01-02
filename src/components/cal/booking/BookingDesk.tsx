/* ============================================================
   KANBO — Calendar: where a booking link is made or changed. Beside
   the days on a computer, so times can be drawn while it's open; on a
   phone or a tablet held upright it comes over them, and steps aside
   while times are chosen. The page holds the times (`offers`), this
   holds the rest until it's saved.
   ============================================================ */
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMediaQuery } from "../../../hooks/useMediaQuery";
import { useBackCloses } from "../../../lib/backCloses";
import { bookUrl } from "../../../lib/booking";
import { ONE_PANE } from "../../../lib/breakpoints";
import type { Spot } from "../../../lib/cal/types";
import { Button, IconButton, Sheet } from "../../primitives/kit";
import { copyText } from "../../rituals/shared";
import { useToast } from "../../Toast";
import type { PanelProps } from "../parts";
import { openDesk, saveLink, useDesk } from "./desk";
import { LinkForm } from "./LinkForm";
import { asText, offersOf, spotsOf, wrongWith, type Link, type LinkDraft } from "./links";
import "./booking.css";

/** The calendars Kanbo may put bookings in. (The demo's can't be written to, and nothing there is real.) */
export const writableOf = (p: Pick<PanelProps, "data">) => p.data.accounts.flatMap((a) => a.calendars).filter((c) => c.canWrite);

export function BookingDesk(p: PanelProps) {
  const { open } = useDesk(p.me);
  return open ? <Desk key={open.id ?? open.kind} first={open} {...p} /> : null;
}

function Desk({ first, ...p }: PanelProps & { first: LinkDraft }) {
  const { zone, now, offers, onOffers, prefs, onPrefs } = p, toast = useToast(), over = useMediaQuery(ONE_PANE), finger = useMediaQuery("(pointer: coarse)");
  const [d, setD] = useState(first), [wrong, setWrong] = useState<ReturnType<typeof wrongWith>>(null), [busy, setBusy] = useState(false), [told, setTold] = useState<string | null>(null);
  const [aside, setAside] = useState(false), [leaving, setLeaving] = useState(false), [made, setMade] = useState<Link | null>(null), box = useRef<HTMLDivElement>(null);
  const once = d.kind === "once", began = useMemo(() => spotsOf(first.offers, zone, now), []); // eslint-disable-line react-hooks/exhaustive-deps
  // while times are being chosen the page's grid adds to them; it has to show hours for that
  useEffect(() => { if (!once) return; onOffers(began); if (prefs.view !== "days") onPrefs({ view: "days" }); return () => onOffers(null); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => { if (!over) box.current?.querySelector<HTMLInputElement>("input")?.focus({ preventScroll: true }); }, [over]);
  const esc = useRef(() => undefined as void);
  // (Esc, wherever you are on the page: the page closes what's over this first, and says when there was nothing)
  useEffect(() => { if (over) return; const on = (e: KeyboardEvent) => { if (e.key === "Escape" && !e.defaultPrevented && !document.querySelector("[aria-modal='true'], [data-kpop], .kcal[data-open]")) { e.preventDefault(); esc.current(); } }; window.addEventListener("keydown", on); return () => window.removeEventListener("keydown", on); }, [over]);
  useBackCloses(aside, () => setAside(false));
  const spots = offers ?? [], now_ = { ...d, offers: once ? offersOf(spots, zone) : [] }, changed = !made && (d !== first || (once && offers !== null && JSON.stringify(spots) !== JSON.stringify(began)));
  const close = useCallback(() => openDesk(null), []), leave = () => (changed && !leaving ? setLeaving(true) : close());
  esc.current = leave;
  const save = async () => {
    const w = wrongWith(now_, Date.now()); setWrong(w); setTold(null); setLeaving(false);
    if (w) { requestAnimationFrame(() => { const el = document.querySelector<HTMLElement>(`.kdesk-form [data-at="${w.at}"]`); (el?.matches("input, select") ? el : el?.querySelector<HTMLElement>("input, button"))?.focus(); el?.scrollIntoView?.({ block: "center" }); }); return; }
    setBusy(true);
    try {
      const l = await saveLink(now_);
      if (d.id) { toast.success("Saved"); close(); return; }
      if (once) onOffers(null);
      setMade(l);
    } catch (e) { setTold((e as Error).message); } finally { setBusy(false); }
  };
  const title = made ? "Ready to send" : d.id ? "Change this link" : once ? "Share times" : "Booking link";
  const inside = made ? <Ready l={made} {...p} /> : (
    <LinkForm d={d} onChange={(x) => { setD(x); setWrong(null); setLeaving(false); }} accounts={p.data.accounts} writable={writableOf(p)} spots={spots} onSpots={(s: Spot[]) => { onOffers(s); setWrong(null); }} zone={zone} now={now} wrong={wrong}
      onDraw={over ? () => setAside(true) : undefined} />
  );
  const foot = made ? <Button variant="primary" size={over ? "lg" : "md"} onClick={close}>Done</Button> : leaving ? (
    <><p className="kdesk-told" role="alert">Leave without saving?</p><Button size={over ? "lg" : "md"} onClick={() => setLeaving(false)}>Stay</Button><Button variant="danger" size={over ? "lg" : "md"} onClick={close}>Leave</Button></>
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
